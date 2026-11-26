# ローカルファースト化: 現状調査（2026-11-27, @30 時点）

## フロント: 操作ごとの GAS 呼び出し

| 操作 | 呼ぶ action（回数） | 画面ブロック | 遅さの原因 |
|---|---|---|---|
| 起動（トークンあり・キャッシュあり） | listDelta×1 + bootstrap×1（どちらも silent） | なし（IndexedDB の一覧で即描画） | 変更があると listDelta が「差分」ではなく全件（約4,000件）を返す。上部カード・タグ・イベント名は bootstrap 完了まで空 |
| 起動（初回・キャッシュなし） | listLite×1 + bootstrap×1 | 全画面オーバーレイ「一覧を取得中…」 | 全件取得を待つ間ブロック |
| ホームへ戻る（毎回） | stats×1 | 全画面オーバーレイ「読み込み中…」 | 3シートを読む集計を戻るたびに実行 |
| 一覧スクロール | getThumbs×(30件ごと) silent | なし | 呼び出しごとに名刺DB画像列＋drafts を全読みして許可リスト作成＋Drive 読み込み |
| 一覧の検索（検索バー） | なし（端末内、150ms debounce） | なし | - |
| メモ・履歴も検索 | searchText×1 | 全画面 | 接触履歴・人物管理・名刺DB を全読み |
| 詳細検索 | search×1 | 全画面「検索中…」 | 名刺DB全列を全読み（条件により人物管理・接触履歴も） |
| 詳細を開く | person×1 → cardImage(thumb)×1 | person は全画面「読み込み中…」 | 1人分のために 名刺DB全列＋人物管理＋接触履歴を全読み。画像は 320px サムネ（拡大時に full） |
| 新着名刺 | newCards×1（bootstrap のシードが合えば0） | 全画面 | 3シート読み |
| 整理モード | 1人ごとに person×1 + cardImage×1（+次の人の先読み） | 全画面 | 同上 |
| SNS確認 | person + snsDetectFromSite + snsSearchLinks（計3） | 全画面（重複表示） | 名刺DB全読み×3、外部サイト取得 |
| CRM保存（詳細/整理） | savePerson×1 → tags×1 | 全画面「保存中…」×2 | 書き込み完了まで操作不能 |
| 整理済み切替 | markOrganized×1 → person×1 | 全画面×2 | 保存後に詳細を取り直す |
| ニックネーム | updateNickname×1 | 全画面。オフライン不可 | - |
| 接触履歴追加 | addContact×1 → person×1 | 全画面×2 | - |
| SNS確定/解除/確認済み | snsSave(snsRemove/snsMarkChecked)×1 → person×1（確定は +snsDetectFromSite） | 全画面×2〜3 | - |
| 交換情報の一括設定 | bulkContactPreview×1 → bulkContactApply×1 → newCards×1 + eventNames×1 | 全画面×4 | 対象確認もサーバー往復 |
| 削除 / 元に戻す | deleteCards×1 / restoreCards×1 | 全画面。オフライン不可 | - |
| ゴミ箱 | listTrash、restoreCards→listLite(全件)、purgeCards(30件ずつ) | 全画面 | - |
| 撮影登録 | scanCard（IndexedDB の送信キュー・自動再送あり）、listDrafts、draftImage、confirmDraft→listLite(全件) | 一部全画面 | - |

## GAS: action ごとの読み書き

| action | シート全体の読み込み | 書き込み | 備考 |
|---|---|---|---|
| listLite / listDelta | 名刺DB(列ブロック読み) + 人物管理 + 接触履歴 | - | version(プロパティ)が同じなら即返す。違えば全件。CacheService 不使用（100KB超のため） |
| bootstrap / stats / newCards | 名刺DB(12列) + 人物管理 + 接触履歴 | - | bootstrap は CacheService 120秒（書き込みのたびに破棄） |
| person | 名刺DB全列 + 人物管理 + 接触履歴 | - | 1人のために3シート全読み |
| search | 名刺DB全列（+人物管理+接触履歴） | - | |
| getThumbs | 名刺DB画像列 + drafts | - | 呼び出しごとに許可リストを再構築 |
| savePerson / updateNickname / markOrganized / snsSave / snsRemove / snsMarkChecked | setupSnsBulkColumns_（3シートのヘッダ） + 人物管理全体 | 1行: setNumberFormat×4 + setValues×1 | LockService あり |
| addContact | ヘッダ3 + 接触履歴全体 | 同上 | |
| bulkContactApply | 名刺DB全列 + 接触履歴 + 人物管理 | 交換日はラン単位 setValues、履歴はまとめて追記。整理済み化は対象1件ごとに writeSheetRow_（1件あたりAPI5回）のループ | 今回まとめ書きに修正 |
| deleteCards / restoreCards | id列 + deletedAt列 | deletedAt 列を1回で書き戻し | |
| addCard | 名刺DB全列（+人物管理） | 行追加 setValues×1、画像は列ごと setValue | |
| confirmDraft | addCard(dryRun)+addCard+setCardCells_(セルごと setValue)+addContact+updateDraft_ | | CacheService で連打防止(60秒) |
| 認証(auth_) | devices | last_seen を10分に1回 | CacheService 600秒 |

## その他

- 行の更新日時: 名刺DB には無い。人物管理に updatedAt、接触履歴は createdAt のみ。一覧の変更検知は Script Properties の LIST_VERSION（APIでの書き込み時のみ更新）。
- Service Worker: なし。
- 再送キュー: 撮影登録のみ（IndexedDB `meishi` v3 の scanQueue。5秒→最大300秒のバックオフ、online / visibilitychange / 起動時に再送、clientId で冪等）。
- docs は .claspignore で push 対象外。

## 今回の対処（操作ごと: 以前 → 今回）

| 操作 | 以前 | 今回 |
|---|---|---|
| 起動（キャッシュあり） | listDelta + bootstrap。変更があると全件を再取得 | 端末内データで即描画。裏で sync（変更なしなら読み込みゼロで即応答、あれば差分だけ） |
| 起動（初回） | listLite を待つ全画面オーバーレイ | 全件を1回取得（以後は差分） |
| ホームへ戻る | stats（3シート読み・全画面） | 端末内で集計（通信なし） |
| 一覧の検索 | 端末内（150ms debounce） | 端末内（検索用の正規化文字列を同期時に1回だけ作って保存。1回 数ms） |
| メモ・履歴も検索 | searchText（3シート読み・全画面） | 端末内（オフライン可） |
| 詳細検索 | search（名刺DB全読み・全画面） | 端末内（通信なし） |
| 詳細を開く | person（3シート読み・全画面）→ 画像サムネ | 端末内データで即表示。画像はサムネ → 軽量版（900px）。原寸は拡大時のみ |
| 新着名刺・整理モード | newCards / person を毎回呼ぶ | 端末内（通信なし） |
| 保存・整理済み切替・ニックネーム・接触履歴・SNS | 全画面オーバーレイ×2（保存→取り直し）。オフライン不可 | 端末内へ即時反映（100ms未満）→ 送信待ち行列で自動再送。オフラインでも可 |
| 交換情報の一括設定 | preview → apply → 取り直しで4往復 | 端末内で対象確認 → 1リクエスト（scope:ids）。サーバー側の整理済み化もまとめ書き |
| 削除 / 元に戻す | 全画面。オフライン不可 | 端末内へ即時反映。オフラインでも可 |
| 行の更新日時・変更検知 | 名刺DBに無し。LIST_VERSION のみ | 名刺DBに updatedAt / syncRev。書き込みごとに rev を進め、差分 sync で検知 |
| 二重実行 | なし | 書き込みに opId（再送しても二重に実行されない） |
| 端末の失効 | AUTH でログアウト | REVOKED を返し、端末内データ・キャッシュを全消去 |
| 名刺画像 | サムネ or 原寸（端末キャッシュ可） | 端末に保存しない（メモリに最大10枚）。軽量版を優先 |
| Service Worker | なし | あり（アプリ本体のみキャッシュ。オフライン起動） |
| 計測 | なし | 設定の「速度計測」 |
