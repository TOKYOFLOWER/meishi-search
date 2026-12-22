# 年賀状 宛名CSV 機能のロールバック手順

2026-12-22 に本番反映した「年賀状 宛名CSV」（main の `7eb6e07`）を取り消すための手順。
手順は 2026-12-22 に架空データ＋ヘッドレス Chrome で動作確認したもの（`tests/e2e/rollback_db_v2.spec.js`）。

## 0. 先に読むこと（結論）

- **開始タグ `before-atena-csv-20261222` のコードをそのまま戻してはいけない。**
  年賀状機能を開いた端末の端末内DB（IndexedDB `meishi2`）は **版2** になっている。開始タグのコードは版1で開こうとするため `VersionError` で開けず、次の症状が出る（検証で再現済み）。
  - 未送信キュー（outbox）が画面側に復元されず、DBに残ったまま詰まる
  - 端末内の名刺データを保存・読み込みできず、毎回サーバーから取り直す（オフライン起動もできない）
  - ※ DB の中身は壊れない。名刺画面自体は開く。
- そのため **「画面とGASは旧版、端末内DBの版2と `atena` ストアの定義だけ残す」** 版に戻す。差分は3か所だけ（`docs/rollback-atena-csv-db-v2.patch`）。
  - `LF_DB_VERSION` を 2 のままにする（**下げない**）
  - `onupgradeneeded` に `atena` ストア作成を残す
  - `lf2ClearData_`（ログアウト時の消去）で `atena` も消す（出力用の修正データに個人情報が含まれるため）
- 軽微な不具合なら、ロールバックせず修正して前に進む（forward fix）方が安全。

## 1. 控え

| 項目 | 値 |
|---|---|
| 開始タグ | `before-atena-csv-20261222`（`188dcf0`） |
| 機能のマージコミット（main） | `7eb6e07` |
| 既存デプロイID | `AKfycbypcs3Kz4DYFcQtLwRxY4bSPM0ZO_6bjpNwCC1cEPWs8hNer1qWKtRVxTWB9j3aQOHz-g` |
| 旧GASバージョン | **34**（年賀状機能前） |
| 現GASバージョン | 35（`bulkTags` 追加） |
| ローカルのロールバック用ブランチ | `rollback/atena-csv`（`de3f7f0`、未push。無くても `docs/rollback-atena-csv-db-v2.patch` から再現できる） |

## 2. 事前: 年賀状タグを解除するか決める（推奨）

ロールバック後の画面には「年賀状タグを一括解除」が**無い**（個別の名刺のタグ編集でしか外せない）。
スプレッドシートの「年賀状YYYY」タグを外したい場合は、**ロールバックの前に**現行アプリで一覧の選択 →「年賀状タグ解除」を行う。
タグを残してよいなら不要（タグは通常のタグとして残るだけで、動作に影響しない）。

## 3. 手順

### 3-1. GAS を旧版（@34）に戻す（既存IDの更新。新規デプロイは作らない）

```
clasp -u tokyoflower deploy -i AKfycbypcs3Kz4DYFcQtLwRxY4bSPM0ZO_6bjpNwCC1cEPWs8hNer1qWKtRVxTWB9j3aQOHz-g -V 34
clasp -u tokyoflower deployments
```
`deployments` が 2 件のままで、既存IDが `@34` になっていること。`/exec` が HTTP 200 を返すこと。
（GAS のコードを `clasp push` し直す必要はない。デプロイは版を指すため。）

### 3-2. 作業ツリーでロールバックの変更を作る

main（年賀状ありのまま）は触らず、別の作業ツリー（`<WT>` = 空のフォルダ）で作る。以降、年賀状ありの main のフォルダを `<MAIN>` と書く。

```
cd <MAIN>
git checkout main
git pull
git worktree add -b hotfix/rollback-atena-csv <WT> main
cd <WT>
git revert -m 1 7eb6e07 --no-edit    # 年賀状機能を取り消す
git apply docs/rollback-atena-csv-db-v2.patch
git add -A
git commit -m "rollback: 年賀状機能を取り消し（端末内DB版2は維持）"
```

- `git apply` の対象は `index.html` のみ。revert 後の `index.html` に行番号がずれず当たることを確認済み（失敗したら `git apply --ignore-whitespace docs/rollback-atena-csv-db-v2.patch` を試す。CRLF 化したパッチでも当たることは確認済み。それでも駄目なら、パッチ内の3か所を手で当てる）。
- 確認済み: この手順の結果、アプリ本体（`index.html` `atena-core.js` `lf-core.js` `sw.js` `src\`）は `rollback/atena-csv` と**完全に一致**する。
- `tests/e2e/atena_*.spec.js` などの年賀状用テストは revert で消える。`rollback_db_v2.spec.js` と `docs/rollback-atena-csv*` は残る。

### 3-3. push 前の確認

作業ツリーには `tests/node_modules`（git 管理外）が無いので、`<MAIN>` のものを `NODE_PATH` で借りる。

**(a) 作業ツリー側のテスト**（PowerShell は `$env:NODE_PATH="<MAIN>\tests\node_modules"`、Git Bash は `NODE_PATH=<MAIN>/tests/node_modules`）:
```
cd <WT>/tests
node syntax_check.js
node lf_core_test.js
node e2e/outbox.spec.js
```

**(b) ロールバック検証**は、**年賀状ありのコード（`<MAIN>`）側で**実行し、引数に作業ツリーを渡す。
`<WT>` 側で実行してはいけない（新コード側の画面が無く、最初の確認で失敗する）。
```
cd <MAIN>/tests
node e2e/rollback_db_v2.spec.js <WT>      # ALL PASS になること
```
これは「年賀状ありのコードで版2のDB・未送信キュー・atena を作る → 配信を `<WT>` に切り替えて開き直す」検証。

すべて合格したら main に取り込んで push し、作業ツリーを片付ける。
```
cd <MAIN>
git merge --no-ff hotfix/rollback-atena-csv
git push origin main
git worktree remove <WT>
```

### 3-4. 反映の確認

- `https://tokyoflower.github.io/meishi-search/` が HTTP 200 で、`entryAtena` の文字列を**含まない**。
- `https://tokyoflower.github.io/meishi-search/atena-core.js` は 404 になる（正常）。
- 端末では、アプリを**2回**起動し直す（下記「端末への反映」）。

## 4. 端末への反映（Service Worker）

`sw.js` は「キャッシュを即返し＋裏で更新」方式のため、端末は **1回目の起動で古い（年賀状あり）画面、2回目の起動で旧画面** になる。
旧 `sw.js`（キャッシュ名 `meishi-shell-v3`）が有効になると、有効化時に `meishi-shell-v4` は削除される。
※ この切り替え自体は自動テストでは確認していない（テストは Service Worker を無効化して実施）。実機でアプリを2回起動し、年賀状の入口が消えることを目で確認すること。

## 5. ロールバック後に起きること（検証で確認した挙動）

| 項目 | 結果 |
|---|---|
| 端末内の名刺データ（cards） | 保持される。そのまま使える |
| 未送信キューが空の端末 | 影響なし |
| 未送信の「年賀状タグ付け/解除」が残っていた端末 | キューは復元される。旧GAS(@34)は `bulkTags` を知らず `unknown_action` を返すため、旧アプリはその操作を**取り消し**、端末内のタグも元に戻し、「反映できなかったため元に戻しました」と表示する。キューは詰まらない |
| 年賀状画面で直した宛名・除外（`atena` ストア） | DB に残る（画面は無いので見えない）。ログアウトで消える。再度年賀状機能を出せば復元される |
| 既にスプレッドシートに付いた「年賀状YYYY」タグ | 残る（2章を参照） |
| 端末内DBの版 | 2 のまま（戻さない） |

## 6. 再度出し直す（ロールフォワード）

- GAS: `clasp -u tokyoflower deploy -i <既存ID> -V 35`
- Web: ロールバックのマージコミットを `git revert -m 1 <そのコミット>` して push（DB版2・atena の定義は元から同じなので衝突しない）。

## 7. 取り消せないもの

- 運用で付けたタグ・変更は、旧版に戻してもシートから自動では消えない（2章）。
- スプレッドシートの名刺DBの列・住所・氏名は、年賀状機能では一切変更していない（書き込みはタグの追加・解除のみ）。
- CSV は端末にダウンロードしたファイルのみ。サーバー・リポジトリには残らない。
