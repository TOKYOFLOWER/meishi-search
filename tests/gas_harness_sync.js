// ローカルファースト（差分同期 sync・変更追跡 updatedAt/syncRev・opId・REVOKED・cardImage lite）の検証ハーネス。
// GAS の Code.js をメモリ上のシート/Drive/Cache/Properties スタブで実行する（実データ・本番APIには一切触れない。合成データのみ）。
// 実行: node tests/gas_harness_sync.js
const fs = require('fs');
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
const consoleLogs = [];
const consoleStub = { log: (x) => consoleLogs.push(String(x)) };
const LockService = { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) };
const props = {};
let getPropertiesCalls = 0;
const PropertiesService = { getScriptProperties: () => ({
  getProperty: (k) => (k in props ? props[k] : null),
  setProperty: (k, v) => { props[k] = String(v); },
  getProperties: () => { getPropertiesCalls++; return Object.assign({}, props); },
  deleteProperty: (k) => { delete props[k]; }
}) };
let cacheStore = {}; const cacheTtl = {};
const CacheService = { getScriptCache: () => ({
  get: (k) => (k in cacheStore ? cacheStore[k] : null),
  put: (k, v, ttl) => { cacheStore[k] = String(v); cacheTtl[k] = ttl; },
  remove: (k) => { delete cacheStore[k]; },
  removeAll: (ks) => ks.forEach((k) => delete cacheStore[k])
}) };

// ---- Drive スタブ ----
const driveFiles = {}, driveFolders = {}; let driveSeq = 0;
function makeFile(id, blob, parentId) {
  return {
    getId: () => id, getBlob: () => blob, setTrashed: (t) => { driveFiles[id].trashed = t; }, trashed: false, blob,
    getParents: () => { const arr = parentId ? [driveFolders[parentId]] : []; let i = 0; return { hasNext: () => i < arr.length, next: () => arr[i++] }; }
  };
}
function makeFolder(name) {
  const id = 'folder' + (++driveSeq);
  const f = { getId: () => id, getName: () => name, createFile: (blob) => { const fid = 'file' + (++driveSeq); driveFiles[fid] = makeFile(fid, blob, id); return driveFiles[fid]; } };
  driveFolders[id] = f; return f;
}
const copies = [];
const DriveApp = {
  getFoldersByName: (name) => { const arr = Object.values(driveFolders).filter((f) => f.getName() === name); let i = 0; return { hasNext: () => i < arr.length, next: () => arr[i++] }; },
  getFilesByName: () => ({ hasNext: () => false, next: () => null }),
  createFolder: (name) => makeFolder(name),
  getFolderById: (id) => { if (!driveFolders[id]) throw new Error('no folder'); return driveFolders[id]; },
  getFileById: (id) => {
    if (id === 'SSID') return { getParents: () => ({ hasNext: () => true, next: () => ({ n: 'parent' }) }), makeCopy: (name) => { copies.push(name); return { getName: () => name, getId: () => 'copy1' }; } };
    if (!driveFiles[id] || driveFiles[id].trashed) throw new Error('no file');
    return driveFiles[id];
  }
};
Utilities.base64Decode = (str) => Buffer.from(String(str), 'base64');
Utilities.base64Encode = (bytes) => Buffer.from(bytes).toString('base64');
Utilities.newBlob = (bytes, mime, name) => ({ getBytes: () => bytes, getContentType: () => mime, getName: () => name });
Utilities.getUuid = () => require('crypto').randomUUID();
Utilities.DigestAlgorithm = { SHA_256: 'sha256' }; Utilities.Charset = { UTF_8: 'utf8' };
Utilities.computeDigest = (alg, str) => Array.from(require('crypto').createHash('sha256').update(String(str), 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b));

// ---- スプレッドシートスタブ（getValues/setValues の呼び出し回数をシートごとに数える） ----
function makeSS() {
  const reg = {};
  function makeSheet(name) {
    const s = { name, data: [], frozen: 0, fmt: {}, stat: { getValues: 0, setValues: 0 } };
    function range(r, c, nr, nc) {
      return {
        getValues() {
          s.stat.getValues++;
          const out = [];
          for (let i = 0; i < nr; i++) { const row = s.data[r - 1 + i] || []; const o = []; for (let j = 0; j < nc; j++) o.push(row[c - 1 + j] === undefined ? '' : row[c - 1 + j]); out.push(o); }
          return out;
        },
        setValues(v) {
          s.stat.setValues++;
          for (let i = 0; i < v.length; i++) {
            while (s.data.length < r + i) s.data.push([]);
            const row = s.data[r - 1 + i];
            for (let j = 0; j < v[i].length; j++) { while (row.length < c + j) row.push(''); row[c - 1 + j] = v[i][j]; }
          }
          return this;
        },
        setValue(x) { return this.setValues([[x]]); },
        getValue() { return this.getValues()[0][0]; },
        setNumberFormat(f) { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) s.fmt[(r + i) + ',' + (c + j)] = f; return this; }
      };
    }
    s.maxCols = null; s.insertCalls = [];
    s.getMaxColumns = () => (s.maxCols != null ? s.maxCols : Math.max(26, s.getLastColumn()));
    s.insertColumnsAfter = (n, k) => { s.insertCalls.push([n, k]); s.maxCols = n + k; };
    s.getName = () => s.name;
    s.getLastRow = () => s.data.length;
    s.getLastColumn = () => s.data.reduce((m, r) => Math.max(m, r.length), 0);
    s.getMaxRows = () => Math.max(s.data.length, 1000);
    s.getFrozenRows = () => s.frozen; s.setFrozenRows = (n) => { s.frozen = n; };
    s.getDataRange = () => range(1, 1, Math.max(s.data.length, 1), s.getLastColumn() || 1);
    s.getRange = (r, c, nr, nc) => range(r, c, nr === undefined ? 1 : nr, nc === undefined ? 1 : nc);
    s.getRangeList = (list) => ({ setNumberFormat(f) { list.forEach((a) => { const m = /^R(\d+)C(\d+)$/.exec(a); s.fmt[m[1] + ',' + m[2]] = f; }); return this; } });
    s.deleteRow = (r) => { s.data.splice(r - 1, 1); };
    s.deleteRows = (r, n) => { s.data.splice(r - 1, n); };
    s.appendRow = (r) => { s.data.push(r.slice()); };
    s.copyTo = () => { const cp = makeSheet('コピー'); cp.data = s.data.map((r) => r.slice()); cp.setName = (n) => { cp.name = n; reg[n] = cp; return cp; }; return cp; };
    return s;
  }
  const sso = {
    reg,
    getSheetByName: (n) => reg[n] || null,
    insertSheet: (n) => (reg[n] = makeSheet(n)),
    deleteSheet: (sh) => { delete reg[sh.name]; },
    getId: () => 'tmpss' + (++driveSeq)
  };
  sso.makeSheet = makeSheet;
  return sso;
}
const ss = makeSS();
const sheets = ss.reg;
let flushCalls = 0;
const createdSS = {};
const SpreadsheetApp = {
  openById: (id) => (createdSS[id] || ss),
  flush: () => { flushCalls++; },
  create: (name) => { const t = makeSS(); const id = t.getId(); driveFiles[id] = makeFile(id, null, null); t.getId = () => id; t.createdName = name; createdSS[id] = t; return t; }
};
const NAME_DB = '名刺DB', NAME_PS = '人物管理', NAME_HI = '接触履歴';

// ---- UrlFetch / Script / Content スタブ ----
const fetchCalls = [];
let fetchImpl = () => ({ code: 200, body: '{}' });
const UrlFetchApp = { fetch: (url, opts) => {
  fetchCalls.push({ url, opts });
  const r = fetchImpl(url, opts);
  return {
    getResponseCode: () => r.code, getContentText: () => r.body || '',
    getBlob: () => ({ getContentType: () => r.ct || '', getBytes: () => r.bytes || [] })
  };
} };
const ScriptApp = { getOAuthToken: () => 'oauth-tok' };
const ContentService = { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ setMimeType: () => s }) };

// ---- 合成データ（4,000 行 + 人物管理 500 + 接触履歴 1,500） ----
const CARD_HEADER = ['id', '会社名', '部署名', '役職', '役職レベル', '氏名', '姓', '名', '業種', 'メール', '郵便番号', '都道府県', '市区町村', '住所', '会社TEL', '携帯', 'Fax', 'URL', '名刺交換日', '取込日', '備考', 'importBatchId',
  'imageFrontId', 'imageFrontThumbId', 'imageBackId', 'imageBackThumbId', 'thumbFileId', 'deletedAt'];
const cix = (n) => CARD_HEADER.indexOf(n);
const N = 4000, NP = 500, NH = 1500;
const id5 = (i) => 'M' + ('00000' + i).slice(-5);
const db = (sheets[NAME_DB] = ss.makeSheet(NAME_DB));
db.data.push(CARD_HEADER.slice());
const JST_JAN15 = new Date(Date.UTC(2025, 0, 14, 15, 0, 0)); // 2025-01-15 00:00 JST
for (let i = 1; i <= N; i++) {
  const r = CARD_HEADER.map(() => '');
  r[cix('id')] = id5(i); r[cix('会社名')] = '合成商事' + i; r[cix('氏名')] = 'テスト 太郎' + i; r[cix('姓')] = 'テスト'; r[cix('名')] = '太郎' + i;
  r[cix('役職')] = i % 5 === 0 ? '' : '部長'; r[cix('業種')] = 'IT・デジタル'; r[cix('都道府県')] = '東京都'; r[cix('住所')] = '東京都中央区銀座' + i;
  r[cix('取込日')] = '2026-09-0' + (1 + i % 9); r[cix('名刺交換日')] = i % 4 === 0 ? '' : '2026-0' + (1 + i % 9) + '-15';
  db.data.push(r);
}
const cardRow = (id) => db.data[parseInt(id.slice(1), 10)]; // M00001 は data[1]（行追加前の初期状態のみ）
cardRow('M00001')[cix('名刺交換日')] = JST_JAN15; // Date セル
cardRow('M00001')[cix('メール')] = 'taro1@example.com'; cardRow('M00001')[cix('郵便番号')] = '0123456'; cardRow('M00001')[cix('備考')] = 'scan:a.jpg / かな:テスト'; cardRow('M00001')[cix('importBatchId')] = 'b1';
cardRow('M00001')[cix('thumbFileId')] = 'thumb1';
cardRow('M00002')[cix('取込日')] = '2026/09/08';                                  // 区切りが / の取込日
cardRow('M00003')[cix('imageFrontId')] = 'F3';                                      // 表のみ → img=1
cardRow('M00004')[cix('imageBackThumbId')] = 'BT4';                                 // 裏のみ(thumb列) → img=2
cardRow('M00006')[cix('imageFrontThumbId')] = 'FT6'; cardRow('M00006')[cix('imageBackId')] = 'B6'; // 両面 → img=3
cardRow('M00005')[cix('deletedAt')] = '2026-10-01 10:00:00';                        // 削除済み
// 人物管理
const PERSON_H = ['contactId', 'organized', 'importance', 'relationship', 'tags', 'needs', 'canIntroduce', 'wantIntroduce', 'nextAction', 'nextActionDate', 'memo',
  'facebookUrl', 'instagramUrl', 'linkedinUrl', 'xUrl', 'youtubeUrl', 'otherSnsUrl', 'snsCheckedAt', 'createdAt', 'updatedAt', 'nickname'];
const pix = (n) => PERSON_H.indexOf(n);
const pm = (sheets[NAME_PS] = ss.makeSheet(NAME_PS)); pm.data.push(PERSON_H.slice());
for (let i = 1; i <= NP; i++) {
  const r = PERSON_H.map(() => ''); r[0] = id5(i); r[pix('organized')] = false; r[pix('createdAt')] = '2026-09-01 10:00:00'; r[pix('updatedAt')] = '2026-09-01 10:00:00';
  pm.data.push(r);
}
const SNS_DATE = new Date(Date.UTC(2026, 8, 30, 3, 4, 5)); // JST 2026-09-30 12:04:05
Object.assign(pm.data[1], { [pix('organized')]: true, [pix('tags')]: '経営者,要フォロー', [pix('memo')]: 'memo1', [pix('nickname')]: 'ニック', [pix('importance')]: '高', [pix('nextActionDate')]: '2026/10/05', [pix('facebookUrl')]: 'https://www.facebook.com/x', [pix('snsCheckedAt')]: SNS_DATE });
// M00002 の人物行は全部既定値（crm / sns は省略されるはず）
// 接触履歴
const HIST_H = ['contactId', 'contactDate', 'eventName', 'contactType', 'memo', 'followUp', 'followDate', 'createdAt'];
const hm = (sheets[NAME_HI] = ss.makeSheet(NAME_HI)); hm.data.push(HIST_H.slice());
hm.data.push(['M00001', '2026-09-01', '会A', '名刺交換', '', false, '', '2026-09-01 10:00:00']);
hm.data.push(['M00001', new Date(Date.UTC(2026, 8, 2, 15, 0, 0)), '会B', '名刺交換', 'm', true, '2026/10/10', '2026-09-03 09:00:00']); // contactDate は Date（JST 2026-09-03）
hm.data.push(['M00001', '2026-09-03', '会C', '名刺交換', '', false, '', '2026-09-03 12:00:00']);
for (let i = 4; i <= NH; i++) hm.data.push([id5(100 + (i % 380)), '2026-0' + (1 + i % 9) + '-10', 'イベント' + (i % 7), '名刺交換', '', false, '', '2026-09-01 10:00:00']);

// ---- Code.js をロード ----
const rawSrc = fs.readFileSync(__dirname + '/../src/Code.js', 'utf8');
const body = rawSrc.replace("'1gy6viELdXZnGWcNbPGqKmdJjrrteBE7dI1RhS-r8OVY'", "'SSID'");
const api = new Function('SpreadsheetApp', 'Utilities', 'Logger', 'LockService', 'PropertiesService', 'CacheService', 'DriveApp', 'UrlFetchApp', 'ContentService', 'ScriptApp', 'console',
  body + '\nreturn { doPost, sync_, forceFullSync, forceFullSync_, setupSyncColumns, testLocalFirst, runWithOpId_, route_, resetCols: function () { SYNC_COLS_ = null; }, ' +
  'setupScanFeature, stampFast_, SYNC_REV_PROP, SYNC_FULL_PROP, OP_ACTIONS, OP_PENDING_SEC, OP_DONE_SEC };');
const g = api(SpreadsheetApp, Utilities, Logger, LockService, PropertiesService, CacheService, DriveApp, UrlFetchApp, ContentService, ScriptApp, consoleStub);

let fails = 0, nChecks = 0;
const check = (name, ok, detail) => { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + detail)); };
const J = (x) => JSON.stringify(x);
props.APP_USER = 'u'; props.APP_PASS = 'p'; props.ANTHROPIC_API_KEY = 'sk-test';
const raw = (o) => JSON.parse(g.doPost({ postData: { contents: J(o) } }));
const idp = (o) => raw(Object.assign({ user: 'u', pass: 'p' }, o));
const tok = idp({ action: 'login', deviceLabel: 'sync-test' }).data.token;
const api2 = (o) => raw(Object.assign({ token: tok }, o));
const curRev = () => parseInt(props.SYNC_REV, 10) || 0;
const SYNC = (o) => api2(Object.assign({ action: 'sync' }, o));
const idsOf = (d) => d.items.map((x) => x.id).sort();
const countStats = () => [NAME_DB, NAME_PS, NAME_HI].reduce((a, n) => a + (sheets[n] ? sheets[n].stat.getValues : 0), 0);
const personRow = (id) => sheets[NAME_PS].data.filter((x, i) => i > 0 && x[0] === id).pop();
const histCount = () => sheets[NAME_HI].data.length - 1;
const bakNames = () => Object.keys(sheets).filter((n) => n.indexOf(NAME_DB + '_bak_') === 0);

/* ===== 1. 初回 sync（rev 無し）と レコード形式 ===== */
let t0 = Date.now();
let r = SYNC({});
const firstMs = Date.now() - t0;
check('初回 sync: ok・full:true・changed:true', r.ok === true && r.data.changed === true && r.data.full === true, J(r).slice(0, 200));
check('初回 sync: items は削除済み1件を除く ' + (N - 1) + ' 件・deletedIds は空', r.data.items.length === N - 1 && Array.isArray(r.data.deletedIds) && r.data.deletedIds.length === 0, r.data.items.length);
check('初回 sync: 削除済み M00005 は items に無い', !r.data.items.some((x) => x.id === 'M00005'), '');
check('初回 sync: rev と draftCount を返す', r.data.rev === 0 && r.data.draftCount === 0, J([r.data.rev, r.data.draftCount]));
const byId = {}; r.data.items.forEach((x) => { byId[x.id] = x; });
const it1 = byId.M00001, it2 = byId.M00002;
check('形式: id と rev(数値)', it1.id === 'M00001' && typeof it1.rev === 'number', J(it1).slice(0, 300));
check('形式: card のキー（getPerson_ と同じ名前・id は外）', it1.card.company === '合成商事1' && it1.card.name === 'テスト 太郎1' && it1.card.email === 'taro1@example.com' && it1.card.postal === '0123456' && it1.card.pref === '東京都' && it1.card.batchId === 'b1' && it1.card.biko === 'scan:a.jpg / かな:テスト' && it1.card.id === undefined, J(it1.card));
check('形式: 空の項目はキーごと省略（dept/fax 等）', it1.card.dept === undefined && it1.card.fax === undefined && it1.card.url === undefined && it2.card.email === undefined && byId.M00005 === undefined, J(it2.card));
check('形式: 交換日が Date でも yyyy-MM-dd(JST)・取込日は yyyy/MM/dd を yyyy-MM-dd に正規化', it1.card.exchanged === '2025-01-15' && it2.card.importedAt === '2026-09-08' && /^\d{4}-\d{2}-\d{2}$/.test(it1.card.importedAt), J([it1.card.exchanged, it2.card.importedAt]));
check('形式: th（サムネ列）・なければ省略', it1.th === 'thumb1' && it2.th === undefined, J([it1.th, it2.th]));
check('形式: img ビット（表=1・裏=2・両面=3・無しは省略。thumb列だけでも数える）', byId.M00003.img === 1 && byId.M00004.img === 2 && byId.M00006.img === 3 && it1.img === undefined && !('img' in it1), J([byId.M00003.img, byId.M00004.img, byId.M00006.img, it1.img]));
check('形式: crm（既定値は省略・tags は配列・日付は正規化）', it1.crm.organized === true && it1.crm.importance === '高' && it1.crm.memo === 'memo1' && it1.crm.nickname === 'ニック' && J(it1.crm.tags) === J(['経営者', '要フォロー']) && it1.crm.nextActionDate === '2026-10-05' && Object.keys(it1.crm).length === 6, J(it1.crm));
check('形式: sns（snsCheckedAt は Date でも JST の yyyy-MM-dd HH:mm:ss・空は省略）', J(it1.sns) === J({ facebookUrl: 'https://www.facebook.com/x', snsCheckedAt: '2026-09-30 12:04:05' }), J(it1.sns));
check('形式: 人物管理の行が全部既定値なら crm/sns ごと省略・行が無ければ histories も省略', it2.crm === undefined && it2.sns === undefined && it2.histories === undefined && byId[id5(NP + 5)].crm === undefined, J(it2));
check('形式: histories は新しい順（contactDate 降順→createdAt 降順）・label なし・followUp は true のときだけ', it1.histories.map((h) => h.eventName).join() === '会C,会B,会A' && it1.histories[0].label === undefined && it1.histories[1].followUp === true && it1.histories[0].followUp === undefined, J(it1.histories));
check('形式: histories の日付は yyyy-MM-dd（Date・スラッシュ区切りも正規化）', it1.histories[1].contactDate === '2026-09-03' && it1.histories[1].followDate === '2026-10-10' && it1.histories[2].contactDate === '2026-09-01', J(it1.histories));
check('形式: histories の空項目は省略', it1.histories[0].memo === undefined && it1.histories[0].followDate === undefined && it1.histories[0].createdAt === '2026-09-03 12:00:00', J(it1.histories[0]));

/* ===== 2. 最初の書き込み前は何も追加されない / 列追加時のバックアップ ===== */
check('書き込み前: 名刺DB に updatedAt/syncRev 列は無く、バックアップシートも無い（sync は読み取り専用）', CARD_HEADER.indexOf('syncRev') < 0 && db.data[0].indexOf('syncRev') < 0 && bakNames().length === 0, J(db.data[0].slice(-3)));
const snapRows = db.data.length, snapHeaderLen = db.data[0].length;
db.maxCols = snapHeaderLen; // グリッドの列数がヘッダ幅ちょうどのシート
r = api2({ action: 'savePerson', id: 'M00010', crm: { memo: 'first' } });
check('最初の書き込み(savePerson)が成功', r.ok === true, J(r));
check('列追加の前にバックアップシート（名刺DB_bak_yyyyMMddHHmm）が作られる', bakNames().length === 1 && /^名刺DB_bak_\d{12}$/.test(bakNames()[0]), J(Object.keys(sheets)));
const bak = sheets[bakNames()[0]];
check('バックアップは列追加前の内容（updatedAt/syncRev 列なし・全行）', bak.data[0].length === snapHeaderLen && bak.data[0].indexOf('syncRev') < 0 && bak.data.length === snapRows, J([bak.data[0].length, snapHeaderLen, bak.data.length, snapRows]));
check('名刺DB に updatedAt, syncRev が隣り合って末尾に追加される・updatedAt 列は \'@\' 書式', db.data[0][snapHeaderLen] === 'updatedAt' && db.data[0][snapHeaderLen + 1] === 'syncRev' && db.fmt['2,' + (snapHeaderLen + 1)] === '@', J(db.data[0].slice(snapHeaderLen)));
check('グリッドの列数がヘッダ幅ちょうどでも列追加が成功し、insertColumnsAfter(列数, 2) が呼ばれる', J(db.insertCalls) === J([[snapHeaderLen, 2]]) && db.data[0][snapHeaderLen] === 'updatedAt' && db.data[0][snapHeaderLen + 1] === 'syncRev', J(db.insertCalls));
check('SYNC_BAK_SHEET プロパティにバックアップ名が記録される', props.SYNC_BAK_SHEET === bakNames()[0], props.SYNC_BAK_SHEET);
check('書いた行だけ updatedAt/syncRev が入る（M00010 のみ・rev=1）', db.data[10][snapHeaderLen + 1] === 1 && /^\d{4}-\d{2}-\d{2} \d\d:\d\d:\d\d$/.test(db.data[10][snapHeaderLen]) && !db.data[11][snapHeaderLen + 1] && curRev() === 1, J([db.data[10].slice(snapHeaderLen), curRev()]));
check('rev 確定前に flush される', flushCalls >= 1, flushCalls);
const bakN = bakNames().length;
g.resetCols(); // 実行をまたいだ状態にして再確認（新しい実行でもバックアップは増えない）
r = api2({ action: 'updateNickname', id: 'M00011', nickname: 'ニック2' });
check('2回目以降の書き込みでバックアップは増えない・列も増えない', r.ok && bakNames().length === bakN && db.data[0].length === snapHeaderLen + 2, J([bakNames(), db.data[0].length]));
const sc = g.setupSyncColumns();
check('setupSyncColumns: 追加済みなら added:false でバックアップを作らない', sc.added === false && sc.updatedAtCol === snapHeaderLen + 1 && sc.syncRevCol === snapHeaderLen + 2 && bakNames().length === bakN, J(sc));

// 列に余裕があるシートでは insertColumnsAfter を呼ばない（別シナリオ）
{
  const stub = require('./gas_stub.js'), fxx = require('./lf_fixture.js');
  const tight = stub.createGasEnv(fxx.recordsToSheets(fxx.genRecords(20)), { maxCols: fxx.CARD_HEADER.length });
  const roomy = stub.createGasEnv(fxx.recordsToSheets(fxx.genRecords(20)), { maxCols: fxx.CARD_HEADER.length + 10 });
  const r1 = tight.g.savePersonToSheet_({ id: 'M00001', crm: { memo: 'x' } }), r2 = roomy.g.savePersonToSheet_({ id: 'M00001', crm: { memo: 'x' } });
  check('列に余裕が無いシートでは insertColumnsAfter が呼ばれ、列追加と保存が成功する', r1.ok && J(tight.sheets['名刺DB'].insertCalls) === J([[fxx.CARD_HEADER.length, 2]]), J([r1, tight.sheets['名刺DB'].insertCalls]));
  check('列に余裕があるときは insertColumnsAfter を呼ばない（列は追加される）', r2.ok && roomy.sheets['名刺DB'].insertCalls.length === 0 && roomy.sheets['名刺DB'].data[0].indexOf('syncRev') >= 0, J(roomy.sheets['名刺DB'].insertCalls));
}

/* ===== 3. 変更なし sync は 名刺DB・人物管理・接触履歴を読まない ===== */
let rv = curRev();
let before = countStats(); getPropertiesCalls = 0;
t0 = process.hrtime.bigint();
r = SYNC({ rev: rv });
const noDiffMs = Number(process.hrtime.bigint() - t0) / 1e6;
check('変更なし: changed:false・rev・draftCount', r.ok && r.data.changed === false && r.data.rev === rv && r.data.draftCount === 0 && r.data.items === undefined, J(r));
check('変更なし: 名刺DB/人物管理/接触履歴の getValues が 0 回', countStats() === before, countStats() - before);
check('変更なし: getProperties は1回（rev を先に読む）', getPropertiesCalls === 1, getPropertiesCalls);
console.log('     (参考) 初回(全件) ' + firstMs + 'ms / 変更なし ' + noDiffMs.toFixed(2) + 'ms（スタブ上の値）');
check('rev が文字列でも比較できる', SYNC({ rev: String(rv) }).data.changed === false, '');

/* ===== 4. 書き込み経路ごとに rev が進み、差分 sync にその id だけが出る ===== */
function path(name, fn, expectIds, extra) {
  const b = curRev();
  const res = fn();
  const okRes = res && res.ok !== false;
  const d = SYNC({ rev: b });
  const ids = d.ok && d.data.items ? idsOf(d.data) : [];
  const ok = okRes && d.data.changed === true && d.data.full === false && J(ids) === J(expectIds.slice().sort()) && curRev() > b && d.data.rev === curRev() && d.data.items.every((x) => x.rev === curRev());
  check('経路 ' + name + ': 差分に ' + expectIds.length + ' 件だけ・rev 進行', ok, J({ res: J(res).slice(0, 120), ids: ids.slice(0, 5), b, now: curRev() }));
  if (extra) extra(d.data, res);
  return d.data;
}
path('savePerson', () => api2({ action: 'savePerson', id: 'M00012', crm: { memo: 'x', tags: ['A'] } }), ['M00012'], (d) => check('  savePerson の crm が差分に反映', d.items[0].crm.memo === 'x' && J(d.items[0].crm.tags) === '["A"]' && d.items[0].crm.organized === true, J(d.items[0].crm)));
path('updateNickname', () => api2({ action: 'updateNickname', id: 'M00013', nickname: 'nn' }), ['M00013'], (d) => check('  nickname が差分に反映', d.items[0].crm.nickname === 'nn', J(d.items[0])));
path('markOrganized', () => api2({ action: 'markOrganized', id: 'M00014', organized: true }), ['M00014']);
path('addContact', () => api2({ action: 'addContact', id: 'M00015', contactDate: '2026-10-20', eventName: 'EV-X' }), ['M00015'], (d) => check('  histories が差分に反映', d.items[0].histories.length === 1 && d.items[0].histories[0].eventName === 'EV-X', J(d.items[0].histories)));
let rb = curRev(); r = api2({ action: 'addContact', id: 'M00015', contactDate: '2026-10-20', eventName: 'EV-X' });
check('経路 addContact 重複（書き込まなかった）: rev は進まず差分も無い', r.ok && r.data.duplicate === true && curRev() === rb && SYNC({ rev: rb }).data.changed === false, J(r));
path('snsSave', () => api2({ action: 'snsSave', id: 'M00016', platform: 'facebook', url: 'https://www.facebook.com/abc' }), ['M00016'], (d) => check('  sns が差分に反映', d.items[0].sns.facebookUrl === 'https://www.facebook.com/abc' && !!d.items[0].sns.snsCheckedAt, J(d.items[0].sns)));
path('snsRemove', () => api2({ action: 'snsRemove', id: 'M00016', platform: 'facebook' }), ['M00016'], (d) => check('  facebookUrl が消える（snsCheckedAt は残る）', d.items[0].sns.facebookUrl === undefined && !!d.items[0].sns.snsCheckedAt, J(d.items[0].sns)));
rb = curRev(); r = api2({ action: 'snsRemove', id: 'M00600', platform: 'facebook' });
check('経路 snsRemove 人物行なし（書き込まない）: rev は進まない', r.ok === true && curRev() === rb, J(r));
path('snsMarkChecked', () => api2({ action: 'snsMarkChecked', id: 'M00017' }), ['M00017']);
// bulkContactApply
const bulkIds = []; for (let i = 481; i <= 530; i++) bulkIds.push(id5(i)); // 50 件（人物行あり 20 + なし 30）
const pmBefore = sheets[NAME_PS].stat.setValues;
path('bulkContactApply(markOrganized あり 50件)', () => api2({ action: 'bulkContactApply', scope: 'ids', ids: bulkIds, date: '2026-10-21', eventName: 'BULK', markOrganized: true }), bulkIds, (d, res) => {
  const pmCalls = sheets[NAME_PS].stat.setValues - pmBefore;
  check('  人物管理への setValues が対象件数に比例しない（50件で ' + pmCalls + ' 回 ≦ 3）', pmCalls <= 3, pmCalls);
  check('  全員 organized=true・新規行（30件）も作られ createdAt あり', bulkIds.every((id) => personRow(id) && personRow(id)[pix('organized')] === true && /^\d{4}-/.test(personRow(id)[pix('updatedAt')])) && sheets[NAME_PS].data.length - 1 === NP + 30 && /^\d{4}-/.test(personRow(id5(NP + 5))[pix('createdAt')]), J([sheets[NAME_PS].data.length, personRow(id5(NP + 5))]));
  check('  既存の他行の人物管理は変化しない（M00001 の memo 等）', personRow('M00001')[pix('memo')] === 'memo1' && personRow('M00001')[pix('tags')] === '経営者,要フォロー', J(personRow('M00001')));
  check('  戻り値 organizedCount=50・履歴 50 件追加', res.data.organizedCount === 50 && res.data.createdHistoryCount === 50, J(res.data));
  check('  差分の crm.organized=true', d.items.every((x) => x.crm && x.crm.organized === true), '');
});
path('bulkContactApply(markOrganized なし 2件)', () => api2({ action: 'bulkContactApply', scope: 'ids', ids: ['M00041', 'M00042'], date: '2026-10-21', eventName: 'BULK2' }), ['M00041', 'M00042']);
// 削除 / 復元
let dlt = path('deleteCards', () => api2({ action: 'deleteCards', ids: ['M00030', 'M00031'] }), []);
check('経路 deleteCards: 差分の deletedIds に出て items には出ない', dlt.items.length === 0 && J(dlt.deletedIds.slice().sort()) === '["M00030","M00031"]', J(dlt));
rb = curRev();
const rr = api2({ action: 'deleteCards', ids: ['M00030'] });
check('経路 deleteCards 既に削除済み（変更なし）: rev は進まない', rr.ok && rr.data.alreadyDeleted === 1 && curRev() === rb, J(rr));
path('restoreCards', () => api2({ action: 'restoreCards', ids: ['M00030'] }), ['M00030'], () => {});
check('経路 restoreCards: items に復活・M00031 は引き続き削除済み', (() => { const d = SYNC({ rev: curRev() - 1 }).data; return idsOf(d).join() === 'M00030' && d.deletedIds.length === 0; })(), '');
// addCard
const newCardRes = (() => { const b = curRev(); const x = api2({ action: 'addCard', card: { company: '新規商事', name: '新規 太郎', email: 'n@example.com', title: '部長' } }); return { x, b }; })();
check('経路 addCard: 新規行に updatedAt/syncRev が入る・rev 進行', newCardRes.x.ok && newCardRes.x.duplicate === false && curRev() > newCardRes.b && db.data[db.data.length - 1][snapHeaderLen + 1] === curRev(), J([newCardRes.x, db.data[db.data.length - 1].slice(snapHeaderLen)]));
const dNew = SYNC({ rev: newCardRes.b }).data;
check('経路 addCard: 差分は新規 id だけ（会社名等つき）', dNew.items.length === 1 && dNew.items[0].id === newCardRes.x.id && dNew.items[0].card.company === '新規商事' && dNew.items[0].card.importedAt === Utilities.formatDate(new Date(), 'JST', 'yyyy-MM-dd'), J(dNew.items));
rb = curRev(); const dupr = api2({ action: 'addCard', card: { company: '新規商事', name: '新規 太郎' } });
check('経路 addCard 重複（書かない）: rev は進まない', dupr.ok && dupr.duplicate === true && curRev() === rb, J(dupr));
// dryRun を含む書かない経路
rb = curRev(); api2({ action: 'addCard', card: { company: '新規商事', name: '新規 太郎', dryRun: true } });
check('経路 addCard dryRun: rev は進まない', curRev() === rb, '');
// attachImages / setThumb
const JPG = Buffer.from('fakejpeg').toString('base64');
path('attachImages', () => api2({ action: 'attachImages', contactId: 'M00040', images: { front: { full: JPG, thumb: JPG } } }), ['M00040'], (d) => check('  img ビットが 0→1 に変化', d.items[0].img === 1, J(d.items[0])));
path('attachImages(裏を追加)', () => api2({ action: 'attachImages', contactId: 'M00040', images: { back: { full: JPG, thumb: JPG } } }), ['M00040'], (d) => check('  img ビットが 1→3 に変化', d.items[0].img === 3, J(d.items[0])));
path('setThumb', () => api2({ action: 'setThumb', id: 'M00043', thumbB64: JPG, sourceFile: 'a.jpg' }), ['M00043'], (d) => check('  th が入る', !!d.items[0].th && !!driveFiles[d.items[0].th], J(d.items[0])));
// scanCard -> confirmDraft
fetchImpl = () => ({ code: 200, body: J({ content: [{ type: 'tool_use', name: 'record_card', input: { company: '撮影商事', name: '撮影 花子', kana: '', department: '', title: '', email: '', tel: '', mobile: '', fax: '', postal: '', address: '', url: '', memo: '', confidence: 0.9, notes: '' } }] }) });
g.setupScanFeature();
const scr = api2({ action: 'scanCard', clientId: 'sync-1', front: JPG, thumb: JPG });
check('scanCard 前提: draft 作成', scr.ok && scr.data.draft.status === 'extracted', J(scr).slice(0, 200));
let cfRev = curRev();
const cf = api2({ action: 'confirmDraft', draftId: scr.data.draft.draftId, card: scr.data.draft.extracted, eventName: 'SCAN-EV', exchangeDate: '2026-10-22', force: true });
check('経路 confirmDraft: 登録成功', cf.ok && !!cf.data.cardId, J(cf));
const dCf = SYNC({ rev: cfRev }).data;
check('経路 confirmDraft: 新規 id が差分に出て交換日・履歴つき・画像ビット/サムネつき', dCf.items.length === 1 && dCf.items[0].id === cf.data.cardId && dCf.items[0].card.exchanged === '2026-10-22' && dCf.items[0].histories.length === 1 && dCf.items[0].histories[0].eventName === 'SCAN-EV' && dCf.items[0].img === 1 && !!dCf.items[0].th, J(dCf.items));
check('経路 confirmDraft: draftCount を返す（確認済みなので 0）', dCf.draftCount === 0, dCf.draftCount);
const draftsCountBefore = SYNC({ rev: curRev() }).data.draftCount;
api2({ action: 'scanCard', clientId: 'sync-2', front: JPG, thumb: JPG });
check('draftCount: 未確認の下書きを数える', SYNC({ rev: curRev() }).data.draftCount === draftsCountBefore + 1, '');

/* ===== 5. ids モード ===== */
rv = curRev(); r = SYNC({ ids: ['M00001', 'M00005', 'M99999', 'M00031'] });
check('ids: partial:true・items / deletedIds / missingIds', r.ok && r.data.partial === true && r.data.changed === true && J(idsOf(r.data)) === '["M00001"]' && J(r.data.deletedIds.slice().sort()) === '["M00005","M00031"]' && J(r.data.missingIds) === '["M99999"]', J(r).slice(0, 300));
check('ids: rev を返さない（full も無い）', r.data.rev === undefined && r.data.full === undefined, J(Object.keys(r.data)));
r = SYNC({ ids: [], rev: rv });
check('ids が空配列でも ids モード（シート全体を返さない）', r.data.partial === true && r.data.items.length === 0, J(r).slice(0, 200));
const many = []; for (let i = 1; i <= 600; i++) many.push(id5(i));
r = SYNC({ ids: many });
check('ids は最大500件（items + deletedIds + missingIds = 500）', r.data.items.length + r.data.deletedIds.length + r.data.missingIds.length === 500, J([r.data.items.length, r.data.deletedIds.length, r.data.missingIds.length]));

/* ===== 6. full になる条件（purge 後 / forceFullSync / since > rev / full:true / rev 未指定） ===== */
rv = curRev();
check('full:true を付ければ全件', SYNC({ rev: rv, full: true }).data.full === true, '');
r = SYNC({ rev: rv + 100 });
check('since > rev は full:true（端末が進みすぎ）', r.data.full === true && r.data.items.length > 3000, J([r.data.full, r.data.items && r.data.items.length]));
check('rev が空文字・null・不正値なら full', ['', null, 'abc'].every((x) => SYNC({ rev: x }).data.full === true), '');
rb = curRev();
const pg = api2({ action: 'purgeCards', ids: ['M00005'] });
check('purgeCards 成功（削除済み行を完全削除）', pg.ok === true && pg.data.purged === 1, J(pg));
check('purge 後: SYNC_FULL_REV が rev に追随し、古い rev の端末は full:true', parseInt(props.SYNC_FULL_REV, 10) === curRev() && curRev() > rb && SYNC({ rev: rb }).data.full === true, J([props.SYNC_FULL_REV, curRev(), rb]));
check('purge 後: 最新 rev の端末は変更なし', SYNC({ rev: curRev() }).data.changed === false, '');
rb = curRev(); g.forceFullSync();
check('forceFullSync(): rev と SYNC_FULL_REV が進み、古い rev は full:true・最新は変更なし', curRev() === rb + 1 && parseInt(props.SYNC_FULL_REV, 10) === curRev() && SYNC({ rev: rb }).data.full === true && SYNC({ rev: curRev() }).data.changed === false, J([rb, curRev(), props.SYNC_FULL_REV]));

/* ===== 7. opId（二重実行防止） ===== */
const memoOf = (id) => String(personRow(id)[pix('memo')]);
const opX = 'op-test-aaaa1111', opY = 'op-test-bbbb2222';
api2({ action: 'savePerson', id: 'M00060', opId: opX, crm: { memo: 'A' } });
api2({ action: 'savePerson', id: 'M00060', opId: opY, crm: { memo: 'B' } });
r = api2({ action: 'savePerson', id: 'M00060', opId: opX, crm: { memo: 'A' } });
check('opId: A → B → A再送 でも B のまま・再送は replayed:true と前回の結果', memoOf('M00060') === 'B' && r.replayed === true && r.ok === true && r.data.id === 'M00060', J(r) + memoOf('M00060'));
check('opId: 完了結果は 6時間・実行中は 180 秒でキャッシュ', cacheTtl['op:' + opX] === 21600 && g.OP_DONE_SEC === 21600 && g.OP_PENDING_SEC === 180, J([cacheTtl['op:' + opX], g.OP_DONE_SEC]));
const hc0 = histCount();
const opZ = 'op-test-cccc3333';
api2({ action: 'addContact', id: 'M00061', opId: opZ, contactDate: '2026-11-01', eventName: 'OP-1' });
r = api2({ action: 'addContact', id: 'M00061', opId: opZ, contactDate: '2026-11-01', eventName: 'OP-2' });
check('opId: addContact を同じ opId で2回（2回目は別内容）でも接触履歴は1行増えるだけ', histCount() - hc0 === 1 && r.replayed === true, J([histCount() - hc0, r]));
cacheStore['op:op-test-dddd4444'] = 'P';
r = api2({ action: 'savePerson', id: 'M00062', opId: 'op-test-dddd4444', crm: { memo: 'PENDING' } });
check('opId: 実行中（P）は in_progress で実行されない', r.ok === false && r.error === 'in_progress' && memoOf('M00062') !== 'PENDING', J(r));
const opF = 'op-test-eeee5555';
r = api2({ action: 'savePerson', id: 'M00031', opId: opF, crm: { memo: 'RETRY' } }); // M00031 は削除済み → 失敗
check('opId: 失敗した op はキーを消す（再実行できる）', r.ok === false && r.error === 'deleted' && !('op:' + opF in cacheStore), J(r));
api2({ action: 'restoreCards', ids: ['M00031'] });
r = api2({ action: 'savePerson', id: 'M00031', opId: opF, crm: { memo: 'RETRY' } });
check('opId: 失敗後に同じ opId で再実行すると今度は実行される（replayed なし）', r.ok === true && r.replayed === undefined && memoOf('M00031') === 'RETRY', J(r));
api2({ action: 'savePerson', id: 'M00063', crm: { memo: 'A' } });
api2({ action: 'savePerson', id: 'M00063', crm: { memo: 'B' } });
check('opId 無しは従来どおり毎回実行', memoOf('M00063') === 'B', memoOf('M00063'));
api2({ action: 'savePerson', id: 'M00064', opId: 'short', crm: { memo: 'A' } });
r = api2({ action: 'savePerson', id: 'M00064', opId: 'short', crm: { memo: 'B' } });
check('opId の形式が不正（8〜64文字の英数 _ - 以外）は無視して毎回実行', memoOf('M00064') === 'B' && r.replayed === undefined && !('op:short' in cacheStore), J(r));
r = api2({ action: 'savePerson', id: 'M00065', opId: 'bad id with space!', crm: { memo: 'A' } });
check('opId に不正文字があっても実行はされる', r.ok === true && memoOf('M00065') === 'A', J(r));
api2({ action: 'listLite', opId: 'op-test-ffff6666' });
check('opId 対象外の action（listLite 等）はキャッシュに残さない', !('op:op-test-ffff6666' in cacheStore), '');
check('OP_ACTIONS の内容', g.OP_ACTIONS.join() === 'savePerson,updateNickname,markOrganized,addContact,snsMarkChecked,snsSave,snsRemove,bulkContactApply,deleteCards,restoreCards,updateHistory,updateExchange,bulkTags', g.OP_ACTIONS.join());
const opDel = 'op-test-gggg7777';
api2({ action: 'deleteCards', ids: ['M00066'], opId: opDel });
api2({ action: 'restoreCards', ids: ['M00066'] });
r = api2({ action: 'deleteCards', ids: ['M00066'], opId: opDel });
check('opId: deleteCards の再送は再削除されない（replayed）', r.replayed === true && SYNC({ ids: ['M00066'] }).data.items.length === 1, J(r));

/* ===== 8. ガード（削除済み・存在しない id への書き込みは拒否） ===== */
const psSnap = J(sheets[NAME_PS].data), hiSnap = J(sheets[NAME_HI].data);
const dbDel = 'M00070'; api2({ action: 'deleteCards', ids: [dbDel] });
const guardCalls = [
  { action: 'savePerson', crm: { memo: 'g' } }, { action: 'updateNickname', nickname: 'g' }, { action: 'markOrganized', organized: true },
  { action: 'addContact', contactDate: '2026-11-02', eventName: 'G' }, { action: 'snsSave', platform: 'facebook', url: 'https://www.facebook.com/g' },
  { action: 'snsRemove', platform: 'facebook' }, { action: 'snsMarkChecked' }
];
let guardOk = true, guardMsg = '';
guardCalls.forEach((c) => {
  const a = api2(Object.assign({ id: dbDel }, c)), b = api2(Object.assign({ id: 'M99999' }, c));
  if (!(a.ok === false && a.error === 'deleted' && b.ok === false && b.error === 'not_found')) { guardOk = false; guardMsg += c.action + ':' + J([a, b]) + ' '; }
});
const psSnap2 = J(sheets[NAME_PS].data), hiSnap2 = J(sheets[NAME_HI].data);
check('ガード: 7つの書き込み経路が 削除済み→deleted / 存在しない→not_found', guardOk, guardMsg);
check('ガード: 人物管理/接触履歴の内容そのものが拒否前後で同一（deleteCards は名刺DBのみ変更）', psSnap2 === psSnap && hiSnap2 === hiSnap, '');
check('ガード: restoreCards 後は書き込める', (api2({ action: 'restoreCards', ids: [dbDel] }), api2({ action: 'savePerson', id: dbDel, crm: { memo: 'ok' } }).ok === true), '');

/* ===== 9. REVOKED ===== */
const tok2 = idp({ action: 'login', deviceLabel: 'to-revoke' }).data.token;
check('REVOKED 前提: 有効なトークンは通る', raw({ token: tok2, action: 'listLite', cv: 2 }).ok === true, '');
raw({ token: tok2, action: 'logout' }); // revoked=true にする
cacheStore = {};
r = raw({ token: tok2, action: 'listLite', cv: 2 });
check('REVOKED: cv:2 付きの失効トークンは error:"REVOKED"', r.ok === false && r.error === 'REVOKED', J(r));
r = raw({ token: tok2, action: 'listLite' });
check('REVOKED: cv 無しは従来どおり "AUTH"', r.ok === false && r.error === 'AUTH', J(r));
r = raw({ token: tok2, action: 'listLite', cv: 1 });
check('REVOKED: cv:1 も従来どおり "AUTH"', r.ok === false && r.error === 'AUTH', J(r));
r = raw({ token: 'no-such-token', action: 'listLite', cv: 2 });
check('REVOKED: 未登録トークンは cv:2 でも "AUTH"', r.ok === false && r.error === 'AUTH', J(r));
r = raw({ token: tok2, action: 'sync', cv: 2 });
check('REVOKED: sync も同様に拒否', r.ok === false && r.error === 'REVOKED', J(r));
check('sync は端末トークン必須（ID/パス・ingestKey では不可）', idp({ action: 'sync' }).error === 'auth', J(idp({ action: 'sync' })));
check('sync は INGEST_ACTIONS に入っていない', !/INGEST_ACTIONS = \[[^\]]*'sync'/.test(rawSrc), '');

/* ===== 10. cardImage size:lite ===== */
const imgCard = 'M00040'; // 上で attachImages 済み（Drive に full/thumb がある）
const rowOfId = (id) => db.data.filter((x, i) => i > 0 && x[0] === id)[0];
const imgRow = rowOfId(imgCard);
const fullId = imgRow[cix('imageFrontId')], thumbId = imgRow[cix('imageFrontThumbId')];
const LITE_BYTES = [1, 2, 3, 4, 5];
fetchCalls.length = 0;
fetchImpl = (url) => (url.indexOf('drive.google.com/thumbnail') >= 0 ? { code: 200, ct: 'image/jpeg', bytes: LITE_BYTES } : { code: 404 });
r = api2({ action: 'cardImage', contactId: imgCard, side: 'front', size: 'lite' });
check('lite: 縮小版が取れたら lite:true でその内容', r.ok && r.data.lite === true && r.data.image === Buffer.from(LITE_BYTES).toString('base64') && r.data.mime === 'image/jpeg' && r.data.hasFront === true && r.data.hasBack === true, J(r));
check('lite: thumbnail?id=<full列のfileId>&sz=s900 を Bearer 付きで取得', fetchCalls.length === 1 && fetchCalls[0].url === 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(fullId) + '&sz=s900' && fetchCalls[0].opts.headers.Authorization === 'Bearer oauth-tok' && fetchCalls[0].opts.muteHttpExceptions === true && fetchCalls[0].opts.followRedirects === true, J(fetchCalls[0]));
fetchCalls.length = 0;
fetchImpl = (url) => {
  if (url.indexOf('drive.google.com/thumbnail') >= 0) return { code: 200, ct: 'text/html', bytes: [9] };
  if (url.indexOf('googleapis.com/drive/v3/files/') >= 0) return { code: 200, body: J({ thumbnailLink: 'https://lh3.googleusercontent.com/abc=s220' }) };
  if (url.indexOf('lh3.googleusercontent.com') >= 0) return { code: 200, ct: 'image/png', bytes: [7, 7] };
  return { code: 404 };
};
r = api2({ action: 'cardImage', contactId: imgCard, side: 'front', size: 'lite' });
check('lite: 1つ目が画像でなければ Drive API の thumbnailLink を =s900 にして取得', r.ok && r.data.lite === true && r.data.image === Buffer.from([7, 7]).toString('base64') && r.data.mime === 'image/png' && fetchCalls.length === 3 && fetchCalls[2].url === 'https://lh3.googleusercontent.com/abc=s900' && fetchCalls[1].url === 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fullId) + '?fields=thumbnailLink', J(fetchCalls.map((x) => x.url)));
fetchCalls.length = 0; fetchImpl = () => ({ code: 500 });
r = api2({ action: 'cardImage', contactId: imgCard, side: 'front', size: 'lite' });
check('lite: すべて失敗なら元画像(full)を返して lite:false', r.ok && r.data.lite === false && r.data.image === JPG, J(r));
fetchImpl = () => { throw new Error('network'); };
r = api2({ action: 'cardImage', contactId: imgCard, side: 'front', size: 'lite' });
check('lite: UrlFetch が例外でも握って元画像・lite:false', r.ok && r.data.lite === false && r.data.image === JPG, J(r));
// full 列が無く thumb 列だけの行は thumb 列で代替
const rowTh = rowOfId('M00004'); const thId = 'THONLY'; driveFiles[thId] = makeFile(thId, Utilities.newBlob(Buffer.from('thumbonly'), 'image/jpeg', 't'), null); rowTh[cix('imageFrontThumbId')] = thId;
fetchCalls.length = 0; fetchImpl = () => ({ code: 200, ct: 'image/jpeg', bytes: [1] });
r = api2({ action: 'cardImage', contactId: 'M00004', side: 'front', size: 'lite' });
check('lite: full 列が無ければ thumb 列の fileId を使う', r.ok && r.data.lite === true && fetchCalls[0].url.indexOf('id=' + thId) >= 0, J(fetchCalls[0]));
fetchCalls.length = 0; fetchImpl = () => ({ code: 200, ct: 'image/jpeg', bytes: [1] });
const rT = api2({ action: 'cardImage', contactId: imgCard, side: 'front', size: 'thumb' });
const rF = api2({ action: 'cardImage', contactId: imgCard, side: 'front', size: 'full' });
const rD = api2({ action: 'cardImage', contactId: imgCard, side: 'front' });
check('thumb / full / 未指定 は従来どおり UrlFetch を呼ばず lite キーも付かない', fetchCalls.length === 0 && rT.data.image === JPG && rF.data.image === JPG && rD.data.image === JPG && rT.data.lite === undefined && rF.data.lite === undefined, J([fetchCalls.length, rT.data.lite]));
r = api2({ action: 'cardImage', contactId: 'M00001', side: 'front', size: 'lite' });
check('lite: 画像が無い名刺は image:null（従来どおり）', r.ok && r.data.image === null && r.data.hasFront === false, J(r));

/* ===== 11. 既存 action のスモーク ===== */
r = api2({ action: 'listLite' });
check('スモーク listLite', r.ok && Array.isArray(r.data.items) && r.data.items.length > 3000 && typeof r.data.version === 'string' && Array.isArray(r.data.deletedIds), '');
r = api2({ action: 'listDelta', sinceVersion: '' });
check('スモーク listDelta（changed:true）', r.ok && r.data.changed === true && r.data.items.length > 3000, '');
r = api2({ action: 'listDelta', sinceVersion: api2({ action: 'listLite' }).data.version });
check('スモーク listDelta（同じ version は changed:false）', r.ok && r.data.changed === false, J(r));
r = api2({ action: 'bootstrap', days: 7 });
check('スモーク bootstrap', r.ok && r.data.stats && r.data.newCards && r.data.tags && r.data.eventNames && r.data.filters, J(Object.keys(r.data || {})));
r = api2({ action: 'person', id: 'M00001' });
check('スモーク person（従来形式: card に id、histories に label）', r.ok && r.data.card.id === 'M00001' && r.data.histories[0].label !== undefined && r.data.crm.organized === true, J(r).slice(0, 200));
r = api2({ action: 'search', q: { keyword: '合成商事1' } });
check('スモーク search', r.ok && r.data.count > 0, J(r).slice(0, 100));
check('スモーク ping / stats / filters / tags', api2({ action: 'ping' }).ok && api2({ action: 'stats' }).ok && api2({ action: 'filters' }).ok && api2({ action: 'tags' }).ok, '');
check('未知の action は unknown_action', api2({ action: 'nope' }).error === 'unknown_action', '');

/* ===== 12. testLocalFirst（本番エディタ用の検証関数）をスタブで通す ===== */
const mainSheetsBefore = J(Object.keys(sheets).sort());
const propsBefore = J(Object.keys(props).sort());
const tl = g.testLocalFirst();
check('testLocalFirst: 全件 4,000・変更なし<1000ms・opId・差分・削除・ガードの各判定が true（Charts 無しは liteSkipped）', tl.pass === true && tl.fullOk && tl.fullCount === 4000 && tl.noDiffOk && tl.opOnce && tl.opContactOnce && tl.diffOk && tl.deleteOk && tl.guardOk && typeof tl.liteSkipped === 'string', J(tl));
check('testLocalFirst: 結果に計測値（fullMs/fullBytes/noDiffMs[3]/diffMs）を含む', typeof tl.fullMs === 'number' && tl.fullBytes > 100000 && tl.noDiffMs.length === 3 && typeof tl.diffMs === 'number', J(tl));
check('testLocalFirst: 本番側のシート・プロパティを変えない（LFTEST_ プロパティは削除済み・別スプレッドシートを使う）', J(Object.keys(sheets).sort()) === mainSheetsBefore && J(Object.keys(props).sort()) === propsBefore && !Object.keys(props).some((k) => k.indexOf('LFTEST_') === 0), J(Object.keys(props)));
check('testLocalFirst: テスト用スプレッドシートはゴミ箱へ・op: キャッシュも削除', Object.keys(driveFiles).filter((k) => k.indexOf('tmpss') === 0).every((k) => driveFiles[k].trashed === true) && !Object.keys(cacheStore).some((k) => k.indexOf('op:lftest-') === 0), '');
check('testLocalFirst: Logger / console に PASS 行を出す', logs.some((l) => l.indexOf('testLocalFirst: PASS') === 0) && consoleLogs.some((l) => l.indexOf('testLocalFirst: PASS') === 0), '');
r = SYNC({});
check('testLocalFirst 後も本番側 sync が動く（SS_CACHE_/SYNC_COLS_ のリセット確認）', r.ok && r.data.changed === true, J(r).slice(0, 100));

/* ===== 最終: 全件 sync のサイズと所要時間（4,000行・人物管理 500+・接触履歴 1,500） ===== */
t0 = Date.now(); r = SYNC({ full: true }); const fullMs2 = Date.now() - t0;
const fullBytes = Buffer.byteLength(J(r));
console.log('\n全件 sync: items=' + r.data.items.length + ' / JSON ' + fullBytes + ' bytes (' + (fullBytes / 1024).toFixed(1) + ' KB) / ' + fullMs2 + ' ms（スタブ上の値）');
console.log('sync ログ: ' + logs.filter((l) => l.indexOf('sync:') === 0).slice(-2).join(' | '));
console.log('check 数: ' + nChecks);
console.log(fails ? '\nFAILED: ' + fails : '\nALL PASS');
process.exit(fails ? 1 : 0);
