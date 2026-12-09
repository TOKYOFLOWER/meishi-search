# 名刺のQRコード・SNS自動振り分け 作業メモ

ブランチ feature/qr-sns（開始タグ before-qr-sns-20261209）。実データ（氏名・連絡先・URL）はここにもログにも書かない。

## 1. 現状調査（行番号は 2026-12-09 時点）

### 既存のSNS列・機能
- 「人物管理」シート: `src/Code.js` PERSON_HEADER（L34）に facebookUrl / instagramUrl / linkedinUrl / xUrl / youtubeUrl / otherSnsUrl / snsCheckedAt / memo（CRMメモ）。
- 手動SNS機能: snsSaveToSheet_（L2813）/ snsRemoveFromSheet_（L2858）。platform→列は SNS_PLATFORM_COL（L46）、ドメイン検証は SNS_DOMAIN_RULES（L50）。
- 同期: SYNC_SNS_KEYS_（L2385）/ syncSns_（L2398）。詳細取得: getPerson_（L1389）の sns。
- フロント: `lf-core.js` SNS_KEYS（L23）/ expandRec（L94）、`index.html` PLATFORM_ORDER（L759）/ renderSnsCurrent（L1993）。

### 「名刺DB」シート
- HEADER（Code.js L22）の URL（=HP）、メール、会社TEL、携帯、備考（`scan:<元ファイル名> / memo / かな:…`）。
- 画像列 IMAGE_COLS（L31）・thumbFileId（THUMB_COL, L59）、同期列 updatedAt / syncRev。

### 取込経路
- addCard（addCardToSheet, L935）: card の company, name, kana, department, title, email, tel, mobile, fax, postal, address, url, memo, source_file, scanned_at, listThumb, images, batch_id, dryRun, force を名刺DB列へ。memo は備考へ。重複候補時は addDupTagToPerson_（L888）で人物管理行を作る。
- スマホ撮影: index.html #scan で撮影（scanCropCanvas L3704 で長辺1600pxに切出し）→ IndexedDB「meishi」DB の scanQueue（L3795。clientId で冪等）→ action scanCard（front/back/thumb base64）→ GAS が Drive 保存＋Claude 読取（SCAN_CARD_KEYS L3456 / SCAN_SYSTEM_PROMPT L3461）→ drafts シート（extractedJson）→ 確認トレイ #tray → #draft/<id> の SCAN_FIELDS（index.html L3518）フォームで修正 → confirmDraft_（L3766）→ addCardToSheet ＋画像列紐付け＋接触履歴。
- IndexedDB: 「meishi2」（LF_DB_VERSION 1 / LF_SCHEMA 1, index.html L3079）の cards(keyPath id) / meta / outbox。レコードは sync レコード（card / crm / sns / histories / th / img）を lf-core の expandRec で既定値補完したもの。旧「meishi」(v3) は thumbs / scanQueue。
- ingest --backfill（ingest/ingest.py L1052）: GAS cardsWithoutImage_（Code.js L1867）が {contactId, sourceFile}（備考の scan:<file>）を返し、_find_source_file（ingest.py L1011）が WATCH_DIR/done/**・error/ から元ファイルを探して attachImages。画像取得用の cardImage action は INGEST_ACTIONS（Code.js L19）に無い（INGEST_KEY では使えない）。よってスマホ登録（sourceFile=mobile-…）などローカルに元ファイルが無いカードは QR バックフィル対象外とし、件数のみ報告する。

## 2. 設計（決定事項）

### 保存先
| 種別 | 保存先 |
|---|---|
| LINE | 人物管理.lineUrl（新列。追加前に名刺DB・人物管理を複製） |
| Instagram | 人物管理.instagramUrl |
| X | 人物管理.xUrl |
| Facebook | 人物管理.facebookUrl |
| HP | 名刺DB.URL |
| YouTube | 人物管理.youtubeUrl（既存列） |
| LinkedIn | 人物管理.linkedinUrl（既存列） |
| その他URL（TikTok・Threads・note 等） | 人物管理.otherSnsUrl（既存列を流用。複数は改行区切り） |
| メール | 名刺DB.メール |
| 電話 | 数字のみで 070/080/090 始まり→名刺DB.携帯、それ以外→名刺DB.会社TEL |
| [QR候補] | 人物管理.memo の末尾 |

- 【改訂】YouTube / LinkedIn は専用列（youtubeUrl / linkedinUrl）へ振り分ける。tiktok 等は従来どおり「その他URL」。判定は classifyUrl が 'youtube' / 'linkedin' を返す（youtube.com・youtu.be / linkedin.com とそのサブドメイン）。空なら専用列、同じ値なら無視、違えば memo に `[QR候補] YouTube: …` / `[QR候補] LinkedIn: …`（otherSnsUrl には回さない）。
- 新規取込（mergeQrIntoCard）は card に専用キーが無いため、youtube / linkedin の値を card.otherUrls に入れる。addCard 側で再分類され youtubeUrl / linkedinUrl に入る。
- 手動SNS機能（snsSave の platform 一覧）は変更しない。

### 共通ロジック（STEP2。同一仕様を3か所に実装）
| 実装 | 場所 |
|---|---|
| JS（フロント） | lf-core.js の `LF.qr` = { normalizeUrl, classifyUrl, parseQrPayload, mergeContactLinks, mergeQrIntoCard } |
| GAS | src/Code.js 末尾の qrNormalizeUrl_ / qrClassifyUrl_ / qrParsePayload_ / qrMergeContactLinks_ / qrMergeQrIntoCard_（GAS は import 不可のため lf-core の複製。ES5） |
| Python | ingest/qr_links.py（normalize_url, classify_url, parse_qr_payload, merge_contact_links, merge_qr_into_card） |

- 共通テストケース: tests/qr_links_cases.json（合成データのみ）。tests/qr_links_test.js が LF.qr と Code.js の両方、ingest/tests/test_qr_links.py が Python を検証する。
- 仕様の要点
  - 分類: line / instagram / x / facebook / other（youtube, tiktok, linkedin, threads, pinterest, note, ameblo, lit.link, linktr.ee）/ web（その他の http(s)）/ ''（URLでない）。
  - mergeContactLinks: 空欄だけ埋める。同一値（URLは www・末尾/・大小無視、メールは小文字、電話は数字のみ）は無視。異なる値は `[QR候補] 種別: 値` をメモ末尾へ（同じ行が既にあれば追記しない）。
  - mergeQrIntoCard: 新規取込用で QR 優先。AI の旧値は `[AI候補] 種別: 旧値` に退避。

## 3. フロント（STEP5）の判断
- IndexedDB「meishi2」のスキーマ（LF_DB_VERSION 1 / LF_SCHEMA 1）は上げない。lineUrl が無い旧レコードは lf-core の expandRec が SNS_KEYS（lineUrl 追加済み）を '' で補完するため互換。差分同期で lineUrl を持つレコードが来れば、そのまま保存される。
- scanQueue（旧DB「meishi」）の項目に qr を追加。qr が無い旧データも送信できる（送信時は item.qr が無ければ空配列を送る）。
- QR読取は撮影した表・裏の切出し canvas に対し、BarcodeDetector（qr_code 対応時）→ 無ければ vendor/jsQR.js（初回だけ動的に読込。sw.js のシェルにも含め、オフラインでも読める）。2秒でタイムアウトし、失敗は [] 扱い。表裏の和・重複除去・最大10件・各2000文字までを scanCard の qr として送る。
- 詳細画面のSNS欄は先頭に LINE 行を追加。その他URL（otherSnsUrl）は改行区切りを複数リンクで表示。手動SNS機能（PLATFORM_ORDER / snsSave の platform 一覧）は変更しない。
- 確認画面（SCAN_FIELDS）は URL を「HP」に改名し、LINE / Instagram / X / Facebook / その他URL を追加（修正可能）。

## 4. 今後の STEP
- STEP6: clasp push・本番での --qr-backfill --dry-run（メインが実施）。
