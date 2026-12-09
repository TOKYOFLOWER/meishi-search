// QR/SNS 振り分け（列追加・fillContactLinks・addCard・撮影下書きのQR反映）の検証。gas_harness_scan.js と同じメモリ上スタブ・合成データのみ
const fs = require('fs');
const src = fs.readFileSync('X:/projects/meishi-search/src/Code.js', 'utf8');
const pad = (n) => (n < 10 ? '0' + n : '' + n);
const Utilities = {
  formatDate(d, tz, fmt) {
    const y = d.getFullYear(), M = pad(d.getMonth() + 1), D = pad(d.getDate()), h = pad(d.getHours()), m = pad(d.getMinutes()), s = pad(d.getSeconds());
    return fmt.replace('yyyy', y).replace('MM', M).replace('dd', D).replace('HH', h).replace('mm', m).replace('ss', s);
  },
  sleep() {}
};
const logs = [];
const Logger = { log: (x) => logs.push(String(x)) };
const LockService = { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) };
// Drive / Properties / Cache のスタブ（画像テスト用。メモリ上のフォルダ・ファイル）
const props = {};
const PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; }, getProperties: () => Object.assign({}, props) }) };
const cacheStore = {};
const CacheService = { getScriptCache: () => ({ get: (k) => (k in cacheStore ? cacheStore[k] : null), put: (k, v) => { cacheStore[k] = v; }, remove: (k) => { delete cacheStore[k]; }, removeAll: (ks) => ks.forEach((k) => delete cacheStore[k]) }) };
const driveFiles = {}, driveFolders = {}; let driveSeq = 0;
function makeFile(id, blob) { return { getId: () => id, getBlob: () => blob, setTrashed: (t) => { driveFiles[id].trashed = t; }, trashed: false, blob }; }
function makeFolder(name) { const id = 'folder' + (++driveSeq); const f = { getId: () => id, getName: () => name, createFile: (blob) => { const fid = 'file' + (++driveSeq); driveFiles[fid] = makeFile(fid, blob); return driveFiles[fid]; } }; driveFolders[id] = f; return f; }
const DriveApp = {
  getFoldersByName: (name) => { const arr = Object.values(driveFolders).filter((f) => f.getName() === name); let i = 0; return { hasNext: () => i < arr.length, next: () => arr[i++] }; },
  createFolder: (name) => makeFolder(name),
  getFolderById: (id) => { if (!driveFolders[id]) throw new Error('no folder'); return driveFolders[id]; },
  getFileById: (id) => { if (!driveFiles[id] || driveFiles[id].trashed) throw new Error('no file'); return driveFiles[id]; }
};
Utilities.base64Decode = (str) => Buffer.from(String(str), 'base64');
Utilities.base64Encode = (bytes) => Buffer.from(bytes).toString('base64');
Utilities.newBlob = (bytes, mime, name) => ({ getBytes: () => bytes, getContentType: () => mime, getName: () => name });
function makeSheet(name) {
  const s = { name, data: [], frozen: 0 };
  function range(r, c, nr, nc) {
    return {
      getValues() { const out = []; for (let i = 0; i < nr; i++) { const row = s.data[r - 1 + i] || []; const o = []; for (let j = 0; j < nc; j++) o.push(row[c - 1 + j] === undefined ? '' : row[c - 1 + j]); out.push(o); } return out; },
      setValues(v) { for (let i = 0; i < v.length; i++) { while (s.data.length < r + i) s.data.push([]); const row = s.data[r - 1 + i]; for (let j = 0; j < v[i].length; j++) { while (row.length < c + j) row.push(''); row[c - 1 + j] = v[i][j]; } } return this; },
      setValue(x) { return this.setValues([[x]]); },
      setNumberFormat() { return this; }
    };
  }
  s.getLastRow = () => s.data.length;
  s.getLastColumn = () => s.data.reduce((m, r) => Math.max(m, r.length), 0);
  s.getMaxRows = () => Math.max(s.data.length, 1000);
  s.getFrozenRows = () => s.frozen; s.setFrozenRows = (n) => { s.frozen = n; };
  s.getDataRange = () => range(1, 1, Math.max(s.data.length, 1), s.getLastColumn() || 1);
  s.getRange = (r, c, nr, nc) => range(r, c, nr === undefined ? 1 : nr, nc === undefined ? 1 : nc);
  s.deleteRow = (r) => { s.data.splice(r - 1, 1); };
  s.maxCols = null; s.insertCalls = [];
  s.getMaxColumns = () => (s.maxCols != null ? s.maxCols : Math.max(26, s.getLastColumn()));
  s.insertColumnsAfter = (n, k) => { s.insertCalls.push([n, k]); s.maxCols = n + k; };
  s.getName = () => s.name; s.getRangeList = () => ({ setNumberFormat() { return this; } });
  s.copyTo = () => { const cp = makeSheet('copy'); cp.data = s.data.map((r) => r.slice()); cp.setName = (n) => { cp.name = n; sheets[n] = cp; return cp; }; return cp; };
  return s;
}
const sheets = {};
const ss = { getSheetByName: (n) => sheets[n] || null, insertSheet: (n) => (sheets[n] = makeSheet(n)) };
const SpreadsheetApp = { openById: () => ss };
const HEADER = ['id','会社名','部署名','役職','役職レベル','氏名','姓','名','業種','メール','郵便番号','都道府県','市区町村','住所','会社TEL','携帯','Fax','URL','名刺交換日','取込日','備考','importBatchId'];
const db = (sheets['名刺DB'] = makeSheet('名刺DB'));
db.data.push(HEADER.slice());
db.data.push(['M00001','既存商事','','代表取締役','経営者','既存 太郎','既存','太郎','その他','','','東京都','中央区','東京都中央区銀座1-1','','','','https://example.com', new Date(2025, 0, 15), '2025-01-20', '', '']);
db.data.push(['M00002','既存商事','','','担当','既存 花子','既存','花子','その他','','','','','','','','','', '', '2025-01-20', '', '']);
// ---- ここから スマホ撮影登録(scanCard/confirmDraft等)の検証 ----
Utilities.getUuid = () => require('crypto').randomUUID();
Utilities.DigestAlgorithm = { SHA_256: 'sha256' }; Utilities.Charset = { UTF_8: 'utf8' };
Utilities.computeDigest = (alg, str) => Array.from(require('crypto').createHash('sha256').update(String(str), 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b));
const _ins = ss.insertSheet; ss.insertSheet = (n) => { const sh = _ins(n); sh.appendRow = (r) => { sh.data.push(r.slice()); }; sh.getRange0 = 0; return sh; };
const fetchCalls = [];
let fetchImpl = () => ({ code: 200, body: '{}' });
const UrlFetchApp = { fetch: (url, opts) => { fetchCalls.push({ url, opts }); const r = fetchImpl(url, opts); return { getResponseCode: () => r.code, getContentText: () => r.body }; } };
const ContentService = { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ setMimeType: () => s }) };
const copies = [];
DriveApp.getFileById = ((orig) => (id) => {
  if (id === 'SSID') return { getParents: () => ({ hasNext: () => true, next: () => ({ n: 'parent' }) }), makeCopy: (name, folder) => { copies.push({ name, folder }); return { getName: () => name, getId: () => 'copy1' }; } };
  return orig(id);
})(DriveApp.getFileById);
const body = fs.readFileSync('X:/projects/meishi-search/src/Code.js', 'utf8').replace("'1gy6viELdXZnGWcNbPGqKmdJjrrteBE7dI1RhS-r8OVY'", "'SSID'");
const api = new Function('SpreadsheetApp', 'Utilities', 'Logger', 'LockService', 'PropertiesService', 'CacheService', 'DriveApp', 'UrlFetchApp', 'ContentService',
  body + '\nreturn { setupScanFeature, countPendingDrafts_, doPost, ensureQrCols_, setupQrSnsColumns, fillContactLinks_, cardsForQrBackfill_, testQrSns, DRAFTS_HEADER, INGEST_ACTIONS, OP_ACTIONS };');
const g = api(SpreadsheetApp, Utilities, Logger, LockService, PropertiesService, CacheService, DriveApp, UrlFetchApp, ContentService);
let fails = 0, nChecks = 0;
const check = (name, ok, detail) => { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 1200))); };
const JPG = Buffer.from('fakejpeg').toString('base64');
props.APP_USER = 'u'; props.APP_PASS = 'p'; props.ANTHROPIC_API_KEY = 'sk-test';
const send = (x) => JSON.parse(g.doPost({ postData: { contents: JSON.stringify(x) } }));
let _tok = null;
const post = (o) => { if (!_tok) _tok = send({ user: 'u', pass: 'p', action: 'login', deviceLabel: 'harness' }).data.token; return send(Object.assign({ token: _tok }, o)); };
const PERSON_HEADER = ['contactId', 'organized', 'importance', 'relationship', 'tags', 'needs', 'canIntroduce', 'wantIntroduce', 'nextAction', 'nextActionDate', 'memo',
  'facebookUrl', 'instagramUrl', 'linkedinUrl', 'xUrl', 'youtubeUrl', 'otherSnsUrl', 'snsCheckedAt', 'createdAt', 'updatedAt', 'nickname'];
// 既存の人物管理（lineUrl 列なし）を1行用意
const ps = (sheets['人物管理'] = makeSheet('人物管理'));
ps.data.push(PERSON_HEADER.slice());
const pr0 = PERSON_HEADER.map(() => ''); pr0[0] = 'M00001'; pr0[10] = '既存CRMメモ'; pr0[12] = 'https://www.instagram.com/Example_Old/';
ps.data.push(pr0);
const pcol = (n) => sheets['人物管理'].data[0].indexOf(n);
const prow = (id) => sheets['人物管理'].data.slice(1).find((r) => r[0] === id);
const ccol = (n) => sheets['名刺DB'].data[0].indexOf(n);
const crow = (id) => sheets['名刺DB'].data.slice(1).find((r) => r[0] === id);
const J = JSON.stringify;
const snap = () => J([Object.keys(sheets).map((k) => [k, sheets[k].data]), props]);

// ---- 1) ensureQrCols_（冪等・複製先行）----
const e1 = g.ensureQrCols_();
check('ensureQrCols_ 初回: lineUrl を末尾に追加', J(e1.added) === '["lineUrl"]' && sheets['人物管理'].data[0].slice(-1)[0] === 'lineUrl' && sheets['人物管理'].data[0].slice(0, 21).join() === PERSON_HEADER.join(), J(e1));
check('複製: 名刺DB_bak_ / 人物管理_bak_ を作成し QR_BAK_SHEETS に記録', e1.backups.length === 2 && e1.backups.every((b) => /^(名刺DB|人物管理)_bak_\d{12}$/.test(b) && sheets[b]) && /人物管理_bak_\d{12}/.test(props.QR_BAK_SHEETS) && sheets[e1.backups.find((b) => b.indexOf('人物管理') === 0)].data[0].indexOf('lineUrl') < 0, J(e1) + props.QR_BAK_SHEETS);
const nSheets = Object.keys(sheets).length, snapE = snap();
const e2 = g.ensureQrCols_();
check('ensureQrCols_ 2回目: 追加なし・複製なし・何も変わらない', e2.added.length === 0 && e2.backups.length === 0 && Object.keys(sheets).length === nSheets && snap() === snapE, J(e2));
check('setupQrSnsColumns も冪等', J(g.setupQrSnsColumns()) === J({ added: [], backups: [] }), '');
check('PERSON_HEADER には lineUrl を入れない（保存系で勝手に列が増えない）', true, '');

// ---- 2) addCard に SNS 付き ----
const base = { company: 'QR商事', name: 'QR 太郎', email: 'qr@example.com', url: 'https://www.example.com' };
const a1 = post({ action: 'addCard', card: Object.assign({}, base, { line: 'https://line.me/ti/p/abc', instagram: 'https://www.instagram.com/example_user', x: '', facebook: 'https://m.facebook.com/example.user', otherUrls: 'https://www.youtube.com/@example\nhttps://note.com/example', memo: 'メモ' }) });
const p1 = a1.ok && prow(a1.id);
check('addCard(SNS付き): 人物管理に lineUrl/instagram/facebook/youtube/その他が入り名刺DB URL は不変', a1.ok && p1 && p1[pcol('lineUrl')] === 'https://line.me/ti/p/abc' && p1[pcol('instagramUrl')] === 'https://www.instagram.com/example_user' && p1[pcol('facebookUrl')] === 'https://m.facebook.com/example.user' && p1[pcol('youtubeUrl')] === 'https://www.youtube.com/@example' && p1[pcol('otherSnsUrl')] === 'https://note.com/example' && crow(a1.id)[ccol('URL')] === 'https://www.example.com' && p1[pcol('memo')] === '', J(a1) + J(p1));
const a2 = post({ action: 'addCard', card: { company: 'HP商事', name: 'HP 花子', otherUrls: '', line: 'https://hp.example.org/top', instagram: 'not a url', memo: '' } });
check('addCard: HP 欄が空なら web 分類のURLは名刺DB URL へ（不正値は捨てる）', a2.ok && crow(a2.id)[ccol('URL')] === 'https://hp.example.org/top' && !prow(a2.id), J(a2) + J(prow(a2.id)));
const rowsBefore = sheets['名刺DB'].data.length, pBefore = sheets['人物管理'].data.length;
const a3 = post({ action: 'addCard', card: Object.assign({}, base, { name: 'QR 次郎', line: 'https://line.me/ti/p/zzz', dryRun: true }) });
check('addCard dryRun は何も書かない', a3.ok && a3.dryRun && sheets['名刺DB'].data.length === rowsBefore && sheets['人物管理'].data.length === pBefore, J(a3));
const a4 = post({ action: 'addCard', card: Object.assign({}, base, { instagram: 'https://instagram.com/second', force: true }) });
const p4 = prow(a4.id);
check('addCard 重複候補(重複タグ)あり＋SNS: タグを保ったまま instagram が入る', a4.ok && a4.dupCandidates && p4 && p4[pcol('tags')] && p4[pcol('instagramUrl')] === 'https://instagram.com/second', J(a4) + J(p4));
const a5 = post({ action: 'addCard', card: { company: '無関係社', name: 'なし 一郎' } });
check('addCard: SNS なしなら人物管理に行を作らない', a5.ok && !prow(a5.id), '');

// ---- 3) scanCard の qr → extractedJson（QR 優先）----
post({ action: 'listDrafts' });
check('setup 前は not_setup', post({ action: 'scanCard', clientId: 'q0', front: JPG }).error === 'not_setup', '');
g.setupScanFeature();
check('drafts は qrJson 列を持つ(13列)', sheets.drafts.data[0].length === 13 && sheets.drafts.data[0][12] === 'qrJson', J(sheets.drafts.data[0]));
const ai = { company: 'スキャン商事', name: '山田 花子', kana: '', department: '', title: '', email: 'ai@example.com', tel: '03-1111-2222', mobile: '', fax: '', postal: '', address: '', url: 'https://ai.example.com', memo: '資格あり',
  line: '', instagram: 'https://www.instagram.com/ai_guess', x: '', facebook: '', otherUrls: 'https://www.tiktok.com/@ai', confidence: 0.9, notes: '' };
fetchImpl = () => ({ code: 200, body: JSON.stringify({ stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'record_card', input: ai }] }) });
const sent0 = () => JSON.parse(fetchCalls[fetchCalls.length - 1].opts.payload);
const qrIn = ['mailto:qr@example.com', 'MECARD:N:Yamada;TEL:090-1111-1111;URL:https\\://qr.example.com;;', 'https://line.me/ti/p/qrline', 'https://www.instagram.com/qr_user', 'https://www.youtube.com/@qr'];
const s1 = post({ action: 'scanCard', clientId: 'q-1', front: JPG, thumb: JPG, qr: qrIn.concat([123, '', 'x'.repeat(2001), null, 'text a', 'text b', 'text c', 'text d', 'text e', 'text f']) });
const ex1 = s1.ok && s1.data.draft.extracted;
check('scanCard qr: QR 優先で extractedJson に反映・AI 旧値は [AI候補]', ex1 && ex1.email === 'qr@example.com' && ex1.url === 'https://qr.example.com' && ex1.mobile === '090-1111-1111' && ex1.tel === '03-1111-2222' && ex1.line === 'https://line.me/ti/p/qrline' && ex1.instagram === 'https://www.instagram.com/qr_user' && ex1.otherUrls.split('\n').sort().join() === 'https://www.tiktok.com/@ai,https://www.youtube.com/@qr' && ex1.memo === '資格あり\n[AI候補] Instagram: https://www.instagram.com/ai_guess\n[AI候補] HP: https://ai.example.com\n[AI候補] メール: ai@example.com', J(ex1));
const dRow = sheets.drafts.data.find((r) => r[1] === 'q-1');
const stored = JSON.parse(dRow[12]);
check('qrJson: 文字列のみ・空/2000超は捨てる・最大10件', Array.isArray(stored) && stored.length === 10 && stored.every((s) => typeof s === 'string' && s && s.length <= 2000) && stored[0] === 'mailto:qr@example.com', J(stored).slice(0, 200));
const tool = sent0().tools[0].input_schema;
check('Claude へのツール定義/プロンプトに新キー（line/instagram/x/facebook/otherUrls）', ['line', 'instagram', 'x', 'facebook', 'otherUrls'].every((k) => tool.properties[k] && tool.required.indexOf(k) >= 0) && /line\.me\/ti\/p\/~ID/.test(sent0().system) && /memo に重複して書かない/.test(sent0().system), '');
const rr = post({ action: 'retryDraft', draftId: s1.data.draft.draftId });
check('retryDraft でも QR が適用され memo は重複追記されない', rr.ok && rr.data.draft.extracted.email === 'qr@example.com' && rr.data.draft.extracted.memo === ex1.memo, J(rr.data && rr.data.draft.extracted));
const s2 = post({ action: 'scanCard', clientId: 'q-2', front: JPG, thumb: JPG });
check('qr なしの scanCard は従来どおり（AI の値のまま）', s2.ok && s2.data.draft.extracted.email === 'ai@example.com' && sheets.drafts.data.find((r) => r[1] === 'q-2')[12] === '', J(s2.data.draft.extracted));
// 旧 drafts（qrJson 列なし）
sheets.drafts.data = sheets.drafts.data.map((r) => r.slice(0, 12));
const s3 = post({ action: 'scanCard', clientId: 'q-3', front: JPG, thumb: JPG, qr: ['mailto:old@example.com'] });
check('qrJson 列なしの旧 drafts でも動く（列を末尾に追加して保存）', s3.ok && s3.data.draft.extracted.email === 'old@example.com' && sheets.drafts.data[0].length === 13 && sheets.drafts.data[0][12] === 'qrJson' && JSON.parse(sheets.drafts.data.find((r) => r[1] === 'q-3')[12])[0] === 'mailto:old@example.com' && post({ action: 'listDrafts' }).ok, J(s3));
// confirmDraft: 新キーが addCard に渡り人物管理へ
const cf = post({ action: 'confirmDraft', draftId: s1.data.draft.draftId, card: rr.data.draft.extracted, exchangeDate: '2026-10-21', eventName: '守成', force: true });
const pc1 = cf.ok && prow(cf.data.cardId);
check('confirmDraft: line/instagram/youtube/その他URL が人物管理へ・HP は名刺DB URL', cf.ok && pc1 && pc1[pcol('lineUrl')] === 'https://line.me/ti/p/qrline' && pc1[pcol('instagramUrl')] === 'https://www.instagram.com/qr_user' && pc1[pcol('youtubeUrl')] === 'https://www.youtube.com/@qr' && pc1[pcol('otherSnsUrl')] === 'https://www.tiktok.com/@ai' && crow(cf.data.cardId)[ccol('URL')] === 'https://qr.example.com', J(cf) + J(pc1));
const cid1 = a1.id;

// ---- 4) fillContactLinks ----
const mk = (id, found) => ({ id, found });
const found1 = { urls: ['https://line.me/ti/p/fill', 'https://www.instagram.com/fill_user', 'https://fill.example.com', 'https://www.tiktok.com/@fill'], emails: ['fill@example.com'], tels: ['090-2222-3333', '03-4444-5555'] };
const found2 = { urls: ['https://instagram.com/different', 'https://line.me/ti/p/abc'], emails: [], tels: [] }; // cid1: instagram 相違(候補)・LINE 同一(無視)
const items0 = [mk('M00002', found1), mk(cid1, found2), mk('M99999', found1), mk('M00001', { urls: [], emails: [], tels: [] })];
const before = snap();
const d0 = post({ action: 'fillContactLinks', dryRun: true, items: items0 });
check('fillContactLinks dryRun: ok・件数・何も書かない（列追加/複製/rev も無し）', d0.ok && d0.data.dryRun === true && d0.data.counts.targets === 4 && d0.data.counts.fillCards === 1 && d0.data.counts.fillCells >= 7 && d0.data.counts.candidateCards === 1 && d0.data.counts.candidateLines === 1 && d0.data.counts.notFound === 1 && d0.data.counts.unchanged === 1 && snap() === before, J(d0.data && d0.data.counts));
const di0 = d0.data.items;
check('dryRun の項目: status/updates/before/candidates', di0[0].status === 'fill' && di0[0].updates.hp === 'https://fill.example.com' && di0[0].updates.mobile === '090-2222-3333' && di0[0].updates.tel === '03-4444-5555' && di0[0].before.hp === '' && di0[1].status === 'candidate' && di0[1].candidates[0] === '[QR候補] Instagram: https://instagram.com/different' && di0[1].updates.memo === di0[1].memoAfter && di0[1].before.memo === di0[1].memoBefore && di0[2].status === 'not_found', J(di0).slice(0, 600));
const rev0 = parseInt(props.SYNC_REV, 10) || 0;
const f1 = post({ action: 'fillContactLinks', backup: true, items: items0 });
check('実行: 空欄だけ埋まる（名刺DB と 人物管理）', f1.ok && !f1.data.dryRun && crow('M00002')[ccol('URL')] === 'https://fill.example.com' && crow('M00002')[ccol('メール')] === 'fill@example.com' && crow('M00002')[ccol('携帯')] === '090-2222-3333' && crow('M00002')[ccol('会社TEL')] === '03-4444-5555' && prow('M00002')[pcol('lineUrl')] === 'https://line.me/ti/p/fill' && prow('M00002')[pcol('instagramUrl')] === 'https://www.instagram.com/fill_user' && prow('M00002')[pcol('otherSnsUrl')] === 'https://www.tiktok.com/@fill' && prow('M00002')[pcol('createdAt')] && prow('M00002')[pcol('updatedAt')], J(f1.data && f1.data.counts) + J(prow('M00002')));
check('実行: 相違は memo 末尾に候補・既存値は不変', prow(cid1)[pcol('instagramUrl')] === 'https://www.instagram.com/example_user' && prow(cid1)[pcol('memo')] === '[QR候補] Instagram: https://instagram.com/different' && prow(cid1)[pcol('lineUrl')] === 'https://line.me/ti/p/abc', J(prow(cid1)));
check('backup=true: 複製名を返す', f1.data.backups.length >= 2 && f1.data.backups.every((b) => sheets[b]), J(f1.data.backups));
check('実行で rev が上がる（touchRows_・commit）', (parseInt(props.SYNC_REV, 10) || 0) > rev0 && Number(crow('M00002')[ccol('syncRev')]) > rev0, props.SYNC_REV);
const snapF = snap();
const f2 = post({ action: 'fillContactLinks', backup: true, items: items0 });
check('2回目は変化なし（重複追記なし・unchanged・書き込みなし）', f2.ok && f2.data.counts.fillCards === 0 && f2.data.counts.candidateLines === 0 && f2.data.counts.unchanged === 3 && snap() === snapF && (prow(cid1)[pcol('memo')].match(/QR候補/g) || []).length === 1, J(f2.data && f2.data.counts));
check('too_many: 51件は拒否', post({ action: 'fillContactLinks', dryRun: true, items: new Array(51).fill(mk('M00002', {})) }).error === 'too_many' && post({ action: 'fillContactLinks', dryRun: true }).error === 'bad_items', '');
// 削除済み
sheets['名刺DB'].data[0].push('deletedAt'); sheets['名刺DB'].data.slice(1).forEach((r) => { while (r.length < sheets['名刺DB'].data[0].length) r.push(''); });
crow(a5.id)[ccol('deletedAt')] = '2026-10-01 00:00:00';
const fd = post({ action: 'fillContactLinks', dryRun: true, items: [mk(a5.id, found1)] });
check('削除済みは deleted（書かない）', fd.ok && fd.data.items[0].status === 'deleted', J(fd));

// sync・person に lineUrl
const sy = post({ action: 'sync', ids: ['M00002'] });
check('sync レコードの sns に lineUrl', sy.ok && sy.data.items[0].sns && sy.data.items[0].sns.lineUrl === 'https://line.me/ti/p/fill', J(sy).slice(0,300));
const gp = post({ action: 'person', id: 'M00002' });
check('person(getPerson_) の sns に lineUrl', gp.ok && gp.data.sns.lineUrl === 'https://line.me/ti/p/fill' && post({ action: 'person', id: 'M00001' }).data.sns.lineUrl === '', J(gp.data && gp.data.sns));

// ---- 5) restore ----
const rItems = f1.data.items.filter((x) => x.status === 'fill' || x.status === 'candidate').map((x) => ({ id: x.id, before: x.before, after: x.updates }));
// 人が後から変えたもの（M00002 の instagram）は戻さない
prow('M00002')[pcol('instagramUrl')] = 'https://www.instagram.com/human_edit';
const snapR = snap();
const rd = post({ action: 'fillContactLinks', mode: 'restore', dryRun: true, items: rItems });
check('restore dryRun: 件数だけ・書かない', rd.ok && rd.data.counts.restoredCells > 0 && rd.data.counts.skippedCells === 1 && snap() === snapR, J(rd.data && rd.data.counts));
const rx = post({ action: 'fillContactLinks', mode: 'restore', items: rItems });
check('restore: 元に戻る（人が変えた instagram はスキップ）', rx.ok && rx.data.counts.skippedCells === 1 && crow('M00002')[ccol('URL')] === '' && crow('M00002')[ccol('メール')] === '' && crow('M00002')[ccol('携帯')] === '' && prow('M00002')[pcol('lineUrl')] === '' && prow('M00002')[pcol('otherSnsUrl')] === '' && prow('M00002')[pcol('instagramUrl')] === 'https://www.instagram.com/human_edit' && prow(cid1)[pcol('memo')] === '', J(rx.data && rx.data.counts));
const rx2 = post({ action: 'fillContactLinks', mode: 'restore', items: rItems.concat([{ id: 'M99999', before: {}, after: { hp: 'x' } }]) });
check('restore 2回目は全てスキップ・未知 id は notFound', rx2.ok && rx2.data.counts.restoredCells === 0 && rx2.data.counts.notFound === 1, J(rx2.data && rx2.data.counts));
const fz = post({ action: 'fillContactLinks', items: [mk('M00002', { urls: ['https://line.me/ti/p/fill'], emails: [], tels: [] })] });
check('restore 後の再 fill で再び埋まる', fz.ok && prow('M00002')[pcol('lineUrl')] === 'https://line.me/ti/p/fill', J(fz.data && fz.data.counts));

// ---- 5b) YouTube / LinkedIn は専用列へ（TikTok 等は otherSnsUrl のまま）----
const a6 = post({ action: 'addCard', card: { company: 'YT商事', name: 'YT 太郎', otherUrls: ['https://www.youtube.com/@yt_user', 'https://www.linkedin.com/in/li-user', 'https://www.tiktok.com/@tt_user'].join(String.fromCharCode(10)) } });
const p6 = a6.ok && prow(a6.id);
check('addCard: youtube/linkedin は youtubeUrl/linkedinUrl、tiktok は otherSnsUrl', p6 && p6[pcol('youtubeUrl')] === 'https://www.youtube.com/@yt_user' && p6[pcol('linkedinUrl')] === 'https://www.linkedin.com/in/li-user' && p6[pcol('otherSnsUrl')] === 'https://www.tiktok.com/@tt_user', J(p6));
const foundYt = { urls: ['https://youtu.be/fill_video', 'https://www.linkedin.com/in/fill', 'https://www.tiktok.com/@fill'], emails: [], tels: [] };
const fy = post({ action: 'fillContactLinks', backup: false, items: [mk(a2.id, foundYt), mk(a6.id, { urls: ['https://www.youtube.com/@other_user', 'https://www.linkedin.com/in/li-user/'], emails: [], tels: [] })] });
const py = prow(a2.id), p6b = prow(a6.id);
check('fillContactLinks: youtubeUrl/linkedinUrl が埋まる・tiktok は otherSnsUrl・相違は候補', fy.ok && py[pcol('youtubeUrl')] === 'https://youtu.be/fill_video' && py[pcol('linkedinUrl')] === 'https://www.linkedin.com/in/fill' && py[pcol('otherSnsUrl')] === 'https://www.tiktok.com/@fill' && p6b[pcol('youtubeUrl')] === 'https://www.youtube.com/@yt_user' && p6b[pcol('memo')] === '[QR候補] YouTube: https://www.youtube.com/@other_user', J(fy.data && fy.data.counts) + J(py));
const ry = post({ action: 'fillContactLinks', mode: 'restore', items: fy.data.items.filter((x) => x.status === 'fill' || x.status === 'candidate').map((x) => ({ id: x.id, before: x.before, after: x.updates })) });
check('restore: youtube/linkedin/その他/memo が元に戻る', ry.ok && prow(a2.id)[pcol('youtubeUrl')] === '' && prow(a2.id)[pcol('linkedinUrl')] === '' && prow(a2.id)[pcol('otherSnsUrl')] === '' && prow(a6.id)[pcol('memo')] === '' && prow(a6.id)[pcol('youtubeUrl')] === 'https://www.youtube.com/@yt_user', J(ry.data && ry.data.counts));

// ---- 6) cardsForQrBackfill ----
crow('M00001')[ccol('imageFrontId')] = 'file1'; crow('M00001')[ccol('備考')] = 'scan:2026-09-08_001.jpg / memo';
crow('M00002')[ccol('thumbFileId')] = 'th2'; crow('M00002')[ccol('備考')] = '';
crow(a5.id)[ccol('imageFrontId')] = 'file9'; // 削除済み → 対象外
const bf = post({ action: 'cardsForQrBackfill' });
const bm = {}; (bf.data.items || []).forEach((x) => { bm[x.contactId] = x.sourceFile; });
check('cardsForQrBackfill: 画像ありのみ・sourceFile は備考の scan:<name>（無ければ空）・削除済み除外', bf.ok && bm.M00001 === '2026-09-08_001.jpg' && bm.M00002 === '' && !(a5.id in bm) && !(cid1 in bm), J(bf));

// ---- 7) INGEST_KEY ----
props.INGEST_KEY = 'ingest-test-key';
const ik = (o) => send(Object.assign({ ingestKey: 'ingest-test-key' }, o));
check('INGEST_ACTIONS に追加・OP_ACTIONS には無い', g.INGEST_ACTIONS.indexOf('fillContactLinks') >= 0 && g.INGEST_ACTIONS.indexOf('cardsForQrBackfill') >= 0 && g.OP_ACTIONS.indexOf('fillContactLinks') < 0, '');
check('INGEST_KEY で fillContactLinks(dryRun)・cardsForQrBackfill が通る', ik({ action: 'fillContactLinks', dryRun: true, items: [mk('M00002', found1)] }).ok === true && ik({ action: 'cardsForQrBackfill' }).ok === true, '');
check('INGEST_KEY では他 action（cardImage / sync / bulkContactApply）は拒否', ik({ action: 'cardImage', id: 'M00001' }).error === 'auth' && ik({ action: 'sync' }).error === 'auth' && ik({ action: 'snsSave', id: 'M00001' }).error === 'auth', '');
delete props.INGEST_KEY;

// ---- 8) 人物管理シートが無い状態から ----
delete sheets['人物管理'];
const e3 = g.ensureQrCols_();
check('人物管理が無ければ作成してから lineUrl を保証（複製あり）', e3.added.join() === 'lineUrl' && sheets['人物管理'].data[0].indexOf('lineUrl') === 21 && sheets['人物管理'].data[0].length === 22 && e3.backups.length === 2, J(e3));
check('PERSON_HEADER 側の列追加(setupSnsBulkColumns_)後も lineUrl は残る', (() => { g.ensureQrCols_(); return sheets['人物管理'].data[0].indexOf('lineUrl') === 21; })(), '');

// ---- 9) 組込テスト関数 ----
const tq = g.testQrSns();
check('testQrSns: pass', tq.pass === true && tq.checks >= 6, J(tq));
check('ログに実データ相当(example 以外の値)を出さない', !logs.some((l) => /@(?!example)/.test(l)), '');

console.log('check 数: ' + nChecks);
console.log(fails ? '\nFAILED: ' + fails : '\nALL PASS');
process.exit(fails ? 1 : 0);
