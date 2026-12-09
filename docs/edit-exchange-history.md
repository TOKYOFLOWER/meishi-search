# 詳細画面で「交換」「履歴」をその場で編集する

ブランチ: feature/edit-exchange-history（開始タグ before-edit-exchange-history-20261209）

## 1. 調査結果（コードで確認済み）

### 表示
- 詳細画面は index.html の `renderPerson`。
  - 交換ブロック `personExchangeBlock`: histories のうち contactType==='名刺交換' を label で表示。
  - 履歴ブロック `personHistBlock`: `histItemHtml(h)` で全件表示。
  - personInfo の「交換日」行は card.exchanged（名刺DB.名刺交換日）。

### データの置き場所
- 交換日: 名刺DB.`名刺交換日`（card.exchanged）。一覧の交換日順・月グループはこれに依存する（Code.js listLite の d、lf-core の exchangedAt）。
- イベント名・メモ: 接触履歴シートの contactType=名刺交換 の行（eventName, memo）。
- 「場所」「紹介者」に当たる列はどのシートにも無い → 対象外。クイックタグの「紹介者」は canIntroduce/wantIntroduce とは別物。
- 接触履歴 HISTORY_HEADER = contactId, contactDate, eventName, contactType, memo, followUp, followDate, createdAt。一意キーなし。
  - addContact は contactId|contactDate|eventName|contactType で重複を除くだけで、一意の保証はない。

### 履歴の書き込み箇所
- `addContactToSheet_`（confirmDraft_ からも呼ばれる）
- `bulkContactApply_`（appendRows）
- テスト用の合成データ（testLocalFirst）
- それ以外に履歴を追記する箇所は無い（grep 確認）。削除は purgeCards_ / deleteTestRows_ が contactId 単位。

### 既存 API
- OP_ACTIONS: savePerson, updateNickname, markOrganized, addContact, snsMarkChecked, snsSave, snsRemove, bulkContactApply, deleteCards, restoreCards。
- 名刺DBの任意列を更新する API は無い。bulkContactApply は履歴を作る副作用があり単独編集には使えない。

### 同期まわり
- `touchRows_` / `cardGuard_`、`syncHistories_` と `getPerson_` が histories を組み立てる。
- lf-core.js が histories を正規化。validateOp / applyOp にクライアント側の適用ロジック。
- index.html の `lfWrite` は「IndexedDB 即時更新 → outbox → 裏送信・再送」。
- eventNames は getEventNames_、bootstrap のキャッシュは invalidateBootstrapCache_ で破棄。datalist は `eventNamesList`。
- 列追加＋バックアップの前例: ensureQrCols_ / qrBackupSheets_ / QR_BAK_SHEETS。`setupSnsBulkColumns_` は HISTORY_HEADER の不足列をバックアップなしで追加する。

## 2. 方針

### 履歴キー
- 接触履歴に `id` 列を追加する。**HISTORY_HEADER には入れない**（setupSnsBulkColumns_ による無バックアップ追加を避ける）。
- `HIST_ID_COL='id'` / `ensureHistoryIds_()`:
  - 列が無い、または空欄行がある → 先に `接触履歴_bak_yyyyMMddHHmm` を複製し（名前はスクリプトプロパティ HIST_BAK_SHEETS に追記）、列を末尾に追加（書式 '@'）、空欄行へ一括採番（setValues 1回）。
  - 列があり空欄も無い → 何も書かない。
- 公開関数 `migrateHistoryIds()`（ScriptLock → ensureHistoryIds_。変更があれば forceFullSync_ で全端末に全件を取り直させる。Logger は件数とバックアップ名のみ）。
- `updateHistory` でも ensureHistoryIds_ を遅延実行するので、手動の事前実行は不要。
- id 形式は 'h' + UUID 短縮。addContact / bulkContactApply など全ての履歴追加で record.id を入れる（シートに id 列が無ければヘッダーに無いので無視される）。
- syncHistories_ / getPerson_ は id を返す。

### action
- `updateHistory`（OP_ACTIONS）: `{contactId, hid?, match:{contactDate,eventName,contactType,createdAt}, fields:{contactDate?,eventName?,contactType?,memo?,followUp?,followDate?}, alsoExchanged?}`。
  - ホワイトリスト・値検証（isoDate_、eventName 100字、memo 2000字、safeCell_）。
  - ロック内で cardGuard_ → ensureHistoryIds_ → 対象行特定（hid、無ければ match）→ 無ければ history_not_found → 指定列だけ更新。
  - alsoExchanged かつ元が名刺交換で 名刺DB.名刺交換日 == 元 contactDate なら交換日も更新。
  - touchRows_ + invalidateBootstrapCache_。戻り値 `{hid, exchangedUpdated}`。
- `updateExchange`（OP_ACTIONS）: `{id, exchanged}`。名刺DB.名刺交換日のみ。

### クライアント
- lf-core.js: h.id 保持、validateOp/applyOp に両 action（サーバーと同じ特定ルール・label 再生成・並び替え・検索インデックス更新）、見つからなければ history_not_found。
- 詳細画面: 交換ブロック先頭に「交換日 yyyy/mm/dd ✎」、名刺交換エントリと履歴 histitem はタップでインライン編集（✓ で保存、× か欄外タップで取消、同時に開ける編集は1つ）。追加・削除ボタンは出さない。
- 保存は lfWrite。保存後は LF.recs から再描画し、一覧（月グループ・交換日順）も即時更新。新イベント名は eventNamesList に即追加。
- LF_ERR_MSG に history_not_found。MOCK ハンドラにも両 action。sw.js のキャッシュ名を v3 に上げる。

### 検証
- 実データ（名刺DB・人物管理・接触履歴）は読まない／出さない。node の GAS ハーネス（メモリ上スタブ）、lf-core テスト、MOCK モードの E2E のみ。
- 名刺DBへの列追加はしない。meishi_service は触らない。
