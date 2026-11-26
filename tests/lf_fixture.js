// 合成データ生成（lf_core_test.js と E2E の mock_gas.js で共用）。実データは一切使わない。
// genRecords(n, today) → サーバー sync 形式のレコード配列（空キー省略・履歴は新しい順・id 昇順）
// recordsToSheets(records) → src/Code.js のスタブ用シート行（名刺DB / 人物管理 / 接触履歴）
'use strict';

function prng(seed) {
  var s = seed >>> 0;
  return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
var pad = function (n, w) { return ('0000000' + n).slice(-w); };
var id5 = function (i) { return 'M' + pad(i, 5); };
function addDays(iso, d) {
  var a = iso.split('-'), t = new Date(Date.UTC(+a[0], +a[1] - 1, +a[2]));
  t.setUTCDate(t.getUTCDate() + d);
  return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1, 2) + '-' + pad(t.getUTCDate(), 2);
}
function localToday() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1, 2) + '-' + pad(d.getDate(), 2); }

var PREFS = ['東京都', '神奈川県', '新潟県', '長野県', '大阪府'];
var CITIES = ['中央区', '港区', '横浜市', '長岡市', '松本市'];
var INDS = ['花卉・園芸', 'IT・デジタル', 'その他', '士業', 'EC・通販'];
var ROLES = ['経営者', '担当', '部長', '役員'];
var TAGS = ['経営者', '要フォロー', '花需要', 'IT', '自由タグA', '自由タグB'];
var EVENTS = ['守成 青山デイライト', '守成 青山夜会', '守成 二部会', '異業種交流会', '展示会2026'];
var KANA = ['タロウ', 'ハナコ', 'ジロウ', 'ミサキ', 'イチロウ'];

function genRecords(n, today) {
  today = today || localToday();
  var rnd = prng(12345), out = [];
  for (var i = 1; i <= n; i++) {
    var id = id5(i), k = i % 5;
    var card = {
      company: '合成商事' + i, name: 'テスト 太郎' + i, industry: INDS[i % 5], pref: PREFS[i % 5], city: CITIES[i % 5],
      address: PREFS[i % 5] + CITIES[i % 5] + '銀座' + i + '-1', telCompany: '03-' + pad(1000 + i % 9000, 4) + '-' + pad(i % 10000, 4),
      url: i % 7 === 0 ? 'https://example.com/' + i : '', batchId: i > n - 60 ? 'scan-batch' : '',
      importedAt: i > n - 60 ? addDays(today, -(i % 9)) : addDays(today, -(20 + i % 300)),
      exchanged: i % 4 === 0 ? '' : addDays(today, -(10 + i % 500)),
      biko: i % 2 ? 'scan:x' + i + '.jpg / かな:テスト' + KANA[k] + i : ''
    };
    if (i % 5 !== 0) card.title = '部長';
    if (i % 3 !== 0) card.dept = '営業部';
    card.roleLevel = ROLES[i % 4];
    if (i % 2) card.email = 'taro' + i + '@example.com';
    if (i % 3 === 0) card.mobile = '090-' + pad(2000 + i % 8000, 4) + '-' + pad(i % 10000, 4);
    if (i % 11 === 0) card.postal = '0' + pad(1000000 + i, 7).slice(1);
    // 空文字のキーは持たない（サーバーと同じ）
    Object.keys(card).forEach(function (kk) { if (card[kk] === '') delete card[kk]; });
    var rec = { id: id, rev: 0, card: card };
    if (i % 3 === 0) rec.th = 'T' + i;
    var img = (i % 3 === 0 ? 1 : 0) | (i % 6 === 0 ? 2 : 0);
    if (img) rec.img = img;
    if (i % 8 === 0 || i % 5 === 1) {
      var crm = {};
      if (i % 3 === 0) crm.organized = true;
      if (i % 8 === 0) { crm.importance = '高'; crm.memo = 'メモ本文' + i + ' 社長と面談'; }
      if (i % 4 === 0) crm.tags = [TAGS[i % 6], TAGS[(i + 1) % 6]].filter(function (x, p, a) { return a.indexOf(x) === p; });
      if (i % 40 === 0) crm.nextActionDate = addDays(today, -1);
      if (i % 50 === 0) crm.nickname = 'たむさん、とみぃ';
      if (i % 5 === 1) { crm.relationship = '知人'; crm.needs = 'ニーズ' + i; }
      if (Object.keys(crm).length) rec.crm = crm;
    }
    if (i % 9 === 0) rec.sns = { facebookUrl: 'https://www.facebook.com/u' + i, snsCheckedAt: addDays(today, -3) + ' 10:00:00' };
    var nh = i % 4 === 1 ? 0 : (i % 3) + 1;
    if (nh) {
      var hs = [];
      for (var h = 0; h < nh; h++) {
        var hd = addDays(today, -(Math.floor(rnd() * 400) + h));
        var o = { contactDate: hd, eventName: EVENTS[(i + h) % 5], contactType: '名刺交換', createdAt: addDays(hd, 1) + ' 09:0' + h + ':00' };
        if (h === 1) o.memo = '会話メモ' + i;
        if (i % 10 === 0 && h === 0) { o.followUp = true; o.followDate = addDays(today, i % 20 === 0 ? -2 : 30); }
        hs.push(o);
      }
      hs.sort(function (a, b) {
        if (a.contactDate !== b.contactDate) return a.contactDate < b.contactDate ? 1 : -1;
        return a.createdAt < b.createdAt ? 1 : (a.createdAt > b.createdAt ? -1 : 0);
      });
      rec.histories = hs;
    }
    out.push(rec);
  }
  return out;
}

var CARD_HEADER = ['id', '会社名', '部署名', '役職', '役職レベル', '氏名', '姓', '名', '業種', 'メール', '郵便番号', '都道府県', '市区町村', '住所', '会社TEL', '携帯', 'Fax', 'URL', '名刺交換日', '取込日', '備考', 'importBatchId',
  'imageFrontId', 'imageFrontThumbId', 'imageBackId', 'imageBackThumbId', 'thumbFileId', 'deletedAt'];
var PERSON_HEADER = ['contactId', 'organized', 'importance', 'relationship', 'tags', 'needs', 'canIntroduce', 'wantIntroduce', 'nextAction', 'nextActionDate', 'memo',
  'facebookUrl', 'instagramUrl', 'linkedinUrl', 'xUrl', 'youtubeUrl', 'otherSnsUrl', 'snsCheckedAt', 'createdAt', 'updatedAt', 'nickname'];
var HISTORY_HEADER = ['contactId', 'contactDate', 'eventName', 'contactType', 'memo', 'followUp', 'followDate', 'createdAt'];

function recordsToSheets(records) {
  var ci = function (n) { return CARD_HEADER.indexOf(n); };
  var cards = [], persons = [], hist = [];
  records.forEach(function (rec) {
    var c = rec.card, r = CARD_HEADER.map(function () { return ''; });
    var set = function (col, v) { if (v) r[ci(col)] = v; };
    r[0] = rec.id; set('会社名', c.company); set('部署名', c.dept); set('役職', c.title); set('役職レベル', c.roleLevel); set('氏名', c.name);
    set('業種', c.industry); set('メール', c.email); set('郵便番号', c.postal); set('都道府県', c.pref); set('市区町村', c.city); set('住所', c.address);
    set('会社TEL', c.telCompany); set('携帯', c.mobile); set('Fax', c.fax); set('URL', c.url); set('名刺交換日', c.exchanged); set('取込日', c.importedAt);
    set('備考', c.biko); set('importBatchId', c.batchId);
    if (rec.th) r[ci('thumbFileId')] = rec.th;
    if (rec.img & 1) r[ci('imageFrontId')] = 'F' + rec.id;
    if (rec.img & 2) r[ci('imageBackId')] = 'B' + rec.id;
    cards.push(r);
    if (rec.crm || rec.sns) {
      var crm = rec.crm || {}, sns = rec.sns || {};
      var p = PERSON_HEADER.map(function () { return ''; });
      var ps = function (col, v) { if (v !== undefined && v !== '') p[PERSON_HEADER.indexOf(col)] = v; };
      p[0] = rec.id; p[1] = !!crm.organized;
      ps('importance', crm.importance); ps('relationship', crm.relationship); ps('tags', crm.tags && crm.tags.join(',')); ps('needs', crm.needs);
      ps('canIntroduce', crm.canIntroduce); ps('wantIntroduce', crm.wantIntroduce); ps('nextAction', crm.nextAction); ps('nextActionDate', crm.nextActionDate);
      ps('memo', crm.memo); ps('nickname', crm.nickname);
      ['facebookUrl', 'instagramUrl', 'linkedinUrl', 'xUrl', 'youtubeUrl', 'otherSnsUrl', 'snsCheckedAt'].forEach(function (k) { ps(k, sns[k]); });
      ps('createdAt', '2026-09-01 10:00:00'); ps('updatedAt', '2026-09-01 10:00:00');
      persons.push(p);
    }
    (rec.histories || []).forEach(function (h) {
      hist.push([rec.id, h.contactDate, h.eventName || '', h.contactType || '', h.memo || '', !!h.followUp, h.followDate || '', h.createdAt || '']);
    });
  });
  return { cardHeader: CARD_HEADER, cards: cards, personHeader: PERSON_HEADER, persons: persons, histHeader: HISTORY_HEADER, hist: hist };
}

module.exports = { genRecords: genRecords, recordsToSheets: recordsToSheets, localToday: localToday, addDays: addDays, id5: id5,
  CARD_HEADER: CARD_HEADER, PERSON_HEADER: PERSON_HEADER, HISTORY_HEADER: HISTORY_HEADER };
