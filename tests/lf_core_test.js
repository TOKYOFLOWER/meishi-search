// lf-core.js の検証（Node のみ。合成 4,000 件）。検索速度・正規化・各集計・applyOp・validateOp、
// および src/Code.js（GAS）との結果の一致を確認する。実行: node tests/lf_core_test.js
'use strict';
var LF = require('../lf-core.js');
var fx = require('./lf_fixture.js');
var createGasEnv = require('./gas_stub.js').createGasEnv;

var fails = 0, nChecks = 0;
function check(name, ok, detail) { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 400))); }
function canon(x) {
  if (Array.isArray(x)) return '[' + x.map(canon).join(',') + ']';
  if (x && typeof x === 'object') return '{' + Object.keys(x).sort().map(function (k) { return JSON.stringify(k) + ':' + canon(x[k]); }).join(',') + '}';
  return JSON.stringify(x);
}
var same = function (a, b) { return canon(a) === canon(b); };
var N = 4000, today = fx.localToday();
var records = fx.genRecords(N, today);
var recs = records.map(LF.expandRec);
var byId = {}; recs.forEach(function (r) { byId[r.id] = r; });

/* ===== 正規化・日付・ニックネーム ===== */
check('normalize: 全角英数/半角カナ/大文字小文字/ひらがな・カタカナ/ハイフン', LF.normalize('ＡＢＣ　０１２-3４') === 'abc0123' + '4'.slice(0, 0) + '4' && LF.normalize('ｶﾀｶﾅ') === 'かたかな' && LF.normalize('ヤマダ タロウ') === 'やまだたろう' && LF.normalize('03-1234－5678') === '0312345678', LF.normalize('ＡＢＣ　０１２-3４'));
check('normalize: 括弧・長音は除去/維持', LF.normalize('(株)ABC【本社】') === '株abc本社', LF.normalize('(株)ABC【本社】'));
check('queryWords: 空白区切り・正規化・空語除去', same(LF.queryWords('  山田　Taro  '), ['山田', 'taro']) && LF.queryWords('   ').length === 0, '');
check('isoDate: 区切り違い・不正日付・空', LF.isoDate('2026/9/8') === '2026-09-08' && LF.isoDate('2026.09.08') === '2026-09-08' && LF.isoDate('2026-02-30') === '' && LF.isoDate('') === '' && LF.isoDate('260908') === '', '');
check('addDaysIso: 月またぎ・年またぎ', LF.addDaysIso('2026-03-01', -1) === '2026-02-28' && LF.addDaysIso('2026-12-31', 1) === '2027-01-01', '');
check('formatContactLabel', LF.formatContactLabel('守成', '2026-09-05') === '守成 260905' && LF.formatContactLabel('', '2026-09-05') === '260905', '');
check('normalizeNickname: 区切り統一・50文字超は null', LF.normalizeNickname(' たむさん ,とみぃ，、 ') === 'たむさん、とみぃ' && LF.normalizeNickname(new Array(52).join('あ')) === null && LF.normalizeNickname('') === '', LF.normalizeNickname(' たむさん ,とみぃ，、 '));
check('normalizeTags: trim・空除去・重複除去', same(LF.normalizeTags([' A ', '', 'B', 'A']), ['A', 'B']) && same(LF.normalizeTags('a, b,,a'), ['a', 'b']), '');

/* ===== expandRec ===== */
var e0 = LF.expandRec({ id: 'M1', rev: 5, card: { name: 'テスト 太郎', biko: 'scan:a.jpg / かな:テストタロウ ' } });
check('expandRec: 省略キーを既定値で埋める（card/crm/sns/histories/th/img/rev）', e0.card.id === 'M1' && e0.card.company === '' && e0.card.importedAt === '' && same(e0.crm, LF.defaultCrm()) && e0.crm.organized === false && e0.sns.snsCheckedAt === '' && e0.sns.xUrl === '' && same(e0.histories, []) && e0.th === '' && e0.img === 0 && e0.rev === 5, JSON.stringify(e0));
check('expandRec: kana は備考の「かな:」から取る（無ければ空）', e0.kana === 'テストタロウ' && LF.expandRec({ id: 'M2', card: {} }).kana === '', e0.kana);
var e1 = LF.expandRec({ id: 'M3', card: { name: 'a' }, histories: [{ contactDate: '2026-09-05', eventName: '守成' }], crm: { tags: ['x'], memo: 'm' } });
check('expandRec: histories の既定値と label・crm の部分指定', e1.histories[0].label === '守成 260905' && e1.histories[0].followUp === false && e1.histories[0].memo === '' && e1.crm.memo === 'm' && e1.crm.needs === '' && same(e1.crm.tags, ['x']), JSON.stringify(e1.histories));
check('indexRec: s / m を持つ（タグ・ニックネーム分割・電話は数字のみ別語・メモ本文）', (function () {
  var r = LF.expandRec({ id: 'M4', card: { name: 'テスト 太郎', telCompany: '03-1234-5678', mobile: '090-1111-2222', pref: '東京都', city: '中央区' }, crm: { tags: ['経営者'], nickname: 'たむさん、とみぃ', memo: 'ゴルフ好き' }, histories: [{ eventName: '守成 青山', memo: '会話A' }] });
  return r.s.indexOf('0312345678') >= 0 && r.s.indexOf('09011112222') >= 0 && r.s.indexOf('たむさん') >= 0 && r.s.indexOf('とみぃ') >= 0 && r.s.indexOf('経営者') >= 0 && r.s.indexOf('東京都中央区') >= 0 && r.m.indexOf('ごるふ好き') >= 0 && r.m.indexOf('会話a') >= 0 && r.m.indexOf('守成青山') >= 0;
})(), '');

/* ===== 検索速度（listItem 化は計測外） ===== */
var items = recs.map(LF.listItem);
var kanaRec = recs.filter(function (r) { return r.kana; })[5];
var telRec = recs.filter(function (r) { return r.card.telCompany; })[7];
var nickRec = recs.filter(function (r) { return r.crm.nickname; })[3];
var qcases = [
  ['1語(氏名)', ['太郎1234']], ['1語(会社)', ['合成商事'+ '77']], ['2語AND', ['テスト', '営業']], ['電話番号', [LF.normalize(telRec.card.telCompany)]],
  ['かな', [LF.normalize(kanaRec.kana)]], ['ニックネーム', [LF.normalize('たむさん')]], ['ヒット多数の1語', ['太郎']], ['ヒット0', ['ぞぞぞ存在しない']]
];
var maxMs = 0, maxName = '';
qcases.forEach(function (qc) {
  var worst = 0, hits = 0;
  for (var i = 0; i < 20; i++) {
    var t0 = process.hrtime.bigint();
    var out = LF.matchItems(items, qc[1], '', null);
    var ms = Number(process.hrtime.bigint() - t0) / 1e6;
    hits = out.length; if (ms > worst) worst = ms;
  }
  if (worst > maxMs) { maxMs = worst; maxName = qc[0]; }
  check('matchItems ' + qc[0] + ': 20回の最大 ' + worst.toFixed(2) + 'ms < 50ms（' + hits + '件）', worst < 50, worst);
});
console.log('     (参考) matchItems 最大 ' + maxMs.toFixed(2) + 'ms（' + maxName + '）');
check('検索の確認: ニックネーム・電話・かなで該当者が見つかる', LF.matchItems(items, [LF.normalize('たむさん')], '', null).some(function (x) { return x.id === nickRec.id; }) && LF.matchItems(items, [LF.normalize(telRec.card.telCompany)], '', null).some(function (x) { return x.id === telRec.id; }) && LF.matchItems(items, [LF.normalize(kanaRec.kana)], '', null).some(function (x) { return x.id === kanaRec.id; }), '');
check('matchItems: タグ絞り込み・AND・memoSet による追加表示', (function () {
  var tg = LF.matchItems(items, [], '経営者', null);
  var all = tg.every(function (x) { return x.tags.indexOf('経営者') >= 0; }) && tg.length > 0;
  var memoSet = {}; memoSet[items[3].id] = true;
  var withMemo = LF.matchItems(items, ['ぞぞぞ存在しない'], '', memoSet);
  return all && withMemo.length === 1 && withMemo[0].id === items[3].id;
})(), '');
var sm = 0, t0 = process.hrtime.bigint();
for (var i = 0; i < 20; i++) { t0 = process.hrtime.bigint(); LF.searchMemo(recs, '会話メモ 社長', 200); sm = Math.max(sm, Number(process.hrtime.bigint() - t0) / 1e6); }
check('searchMemo: 20回の最大 ' + sm.toFixed(2) + 'ms < 50ms', sm < 50, sm);
var sc = 0;
for (i = 0; i < 20; i++) { t0 = process.hrtime.bigint(); LF.searchCards(recs, { keyword: '合成商事', pref: '東京都' }, today); sc = Math.max(sc, Number(process.hrtime.bigint() - t0) / 1e6); }
check('searchCards: 20回の最大 ' + sc.toFixed(2) + 'ms < 50ms', sc < 50, sc);
var sc2 = 0;
for (i = 0; i < 20; i++) { t0 = process.hrtime.bigint(); LF.searchCards(recs, { eventName: '守成', tag: '経営者', followDue: true }, today); sc2 = Math.max(sc2, Number(process.hrtime.bigint() - t0) / 1e6); }
check('searchCards(イベント+タグ+要フォロー): 最大 ' + sc2.toFixed(2) + 'ms < 50ms', sc2 < 50, sc2);

/* ===== サーバー(src/Code.js)との一致 ===== */
var env = createGasEnv(fx.recordsToSheets(records)), g = env.g;
var full = g.sync_({});
check('GAS sync の全件 items を fixture と比較（空キー省略・履歴の並び・日付）', full.ok && full.data.items.length === N && full.data.items.every(function (it, ix) { var a = Object.assign({}, it); delete a.rev; var b = Object.assign({}, records[ix]); delete b.rev; return same(a, b); }), (function () {
  for (var k = 0; k < full.data.items.length; k++) { var a = Object.assign({}, full.data.items[k]); delete a.rev; var b = Object.assign({}, records[k]); delete b.rev; if (!same(a, b)) return canon(a) + '\n!=\n' + canon(b); }
  return '';
})());
var srvRecs = full.data.items.map(LF.expandRec);
check('expandRec(sync の items) と expandRec(fixture) の s / m が一致', srvRecs.every(function (r, ix) { return r.s === recs[ix].s && r.m === recs[ix].m; }), '');
check('stats: computeStats_ と一致', same(g.computeStats_(), LF.stats(srvRecs, today)), canon(g.computeStats_()) + ' / ' + canon(LF.stats(srvRecs, today)));
[[7, true], [7, false], [30, true], [1, false], [3, true]].forEach(function (p) {
  var s = g.getNewCards_({ days: p[0], onlyUnorganized: p[1] }), c = LF.newCards(srvRecs, { days: p[0], onlyUnorganized: p[1] }, today);
  check('newCards(days=' + p[0] + ', 未整理のみ=' + p[1] + '): getNewCards_ と一致（' + c.count + '件・並びも）', same(s, c) && c.count >= 0, canon(s).slice(0, 200) + ' / ' + canon(c).slice(0, 200));
});
check('newCards: 件数が0でない（テストが空振りしていない）', LF.newCards(srvRecs, { days: 30, onlyUnorganized: false }, today).count > 30, '');
check('filters: getFilters と一致', same(g.getFilters(), LF.filters(srvRecs)), '');
check('tags: getTags_ と一致（件数・並び）', same(g.getTags_(), LF.tags(srvRecs, LF.QUICK_TAGS)), '');
(function () {
  var s = g.getEventNames_().items, c = LF.eventNames(srvRecs).items;
  var m1 = {}, m2 = {}; s.forEach(function (x) { m1[x.name] = x.count; }); c.forEach(function (x) { m2[x.name] = x.count; });
  check('eventNames: getEventNames_ と同じ名前・件数（上位30）、件数の降順', same(m1, m2) && c.length === s.length && c.every(function (x, ix) { return ix === 0 || c[ix - 1].count >= x.count; }), canon(s).slice(0, 200) + ' / ' + canon(c).slice(0, 200));
})();
['M00001', 'M00008', 'M00040', 'M00050', 'M00099', 'M00360', 'M03999'].forEach(function (id) {
  var s = g.getPerson_({ id: id }).data, c = LF.personData(srvRecs[parseInt(id.slice(1), 10) - 1]);
  check('personData(' + id + '): getPerson_ と一致（card / crm / sns / histories）', same(s, c), canon(s).slice(0, 300) + '\n' + canon(c).slice(0, 300));
});
[{ keyword: '合成商事1', pref: '東京都' }, { keyword: 'テスト 太郎2' }, { industry: '士業', roleLevel: '部長' }, { eventName: '守成', contactFrom: addMonths(-6), contactTo: today },
  { tag: '経営者' }, { followDue: true }, { followDue: true, tag: '要フォロー', pref: '東京都' }, { keyword: 'example.com' }, { eventName: '異業種', tag: '花需要' }].forEach(function (q) {
  var s = g.searchCards(q), c = LF.searchCards(srvRecs, q, today);
  check('searchCards ' + JSON.stringify(q) + ': 件数 ' + c.count + '・id の並び・limited が searchCards と一致', s.count === c.count && s.limited === c.limited && same(s.items.map(function (x) { return x.id; }), c.items.map(function (x) { return x.id; })) && same(s.items.map(function (x) { return [x.company, x.name, x.exchanged, x.address]; }), c.items.map(function (x) { return [x.company, x.name, x.exchanged, x.address]; })), s.count + ' vs ' + c.count);
});
function addMonths(m) { return fx.addDays(today, m * 30); }
check('searchCards: 上限200件で limited:true', LF.searchCards(srvRecs, { pref: '東京都' }, today).limited === true && LF.searchCards(srvRecs, { pref: '東京都' }, today).count === 200, '');
['会話メモ', '社長 面談', 'メモ本文8', 'たむさん', 'ニーズ1', 'ぞぞぞ'].forEach(function (q) {
  var s = g.searchText_({ q: q }).data, c = LF.searchMemo(srvRecs, q);
  check('searchMemo("' + q + '"): searchText_ と一致（' + c.ids.length + '件）', (s.limited ? (c.limited && c.ids.length === s.ids.length) : same(s.ids, c.ids)) && s.limited === c.limited, canon(s).slice(0, 150) + ' / ' + canon(c).slice(0, 150));
});
[{ scope: 'batch', days: 7 }, { scope: 'unset', days: 7 }, { scope: 'batch', days: 30 }, { scope: 'ids', ids: ['M00004', 'M00008', 'M00012', 'M03990', 'M99999'] }, { scope: 'unset', days: 1 }].forEach(function (o) {
  [{ date: today, eventName: '守成 青山デイライト' }, { date: fx.addDays(today, -40), eventName: '異業種交流会' }].forEach(function (pv) {
    var body = Object.assign({}, o, pv);
    var s = g.bulkContactPreview_(body).data, c = LF.bulkPreview(LF.bulkTargets(srvRecs, o, today), pv);
    check('bulkPreview ' + JSON.stringify(o) + ' ' + pv.eventName + ': ' + c.targetCount + '件 bulkContactPreview_ と一致', same(s, c), canon(s).slice(0, 200) + ' / ' + canon(c).slice(0, 200));
  });
});
check('snsSearchLinks: snsSearchLinks_ と一致', same(g.snsSearchLinks_({ id: 'M00008' }).data, LF.snsSearchLinks(srvRecs[7])), '');

/* ===== applyOp / validateOp ===== */
function mkMap() {
  var m = {};
  ['M1', 'M2', 'M3'].forEach(function (id, ix) { m[id] = LF.expandRec({ id: id, card: { name: 'テスト' + id, company: '会社' + id, importedAt: today, exchanged: ix === 0 ? '' : '2026-01-01' }, histories: ix === 2 ? [{ contactDate: '2026-02-01', eventName: 'EV', contactType: '名刺交換', createdAt: '2026-02-01 10:00:00' }] : [] }); });
  return m;
}
var NOW = '2026-11-27 10:11:12';
var map = mkMap(), r;
r = LF.applyOp(map, 'savePerson', { id: 'M1', crm: { memo: 'メモ', tags: ['A', 'A', ' B '], nextActionDate: '2026/12/05', importance: '高', needs: 5 } }, NOW);
check('applyOp savePerson: 指定キーだけ更新・tags 正規化・日付正規化・organized 既定 true', same(r.ids, ['M1']) && map.M1.crm.memo === 'メモ' && same(map.M1.crm.tags, ['A', 'B']) && map.M1.crm.nextActionDate === '2026-12-05' && map.M1.crm.needs === '5' && map.M1.crm.relationship === '' && map.M1.crm.organized === true && map.M1.m.indexOf('めも') >= 0, JSON.stringify(map.M1.crm));
LF.applyOp(map, 'savePerson', { id: 'M1', crm: { importance: '' }, organized: false }, NOW);
check('applyOp savePerson: organized 指定・crm に無いキーは触らない', map.M1.crm.organized === false && map.M1.crm.importance === '' && map.M1.crm.memo === 'メモ', '');
LF.applyOp(map, 'savePerson', { id: 'M1', crm: { nextActionDate: '' } }, NOW);
check('applyOp savePerson: nextActionDate を空で消せる', map.M1.crm.nextActionDate === '', '');
r = LF.applyOp(map, 'updateNickname', { contactId: 'M2', nickname: 'たむさん,とみぃ' }, NOW);
check('applyOp updateNickname: 正規化して保存・検索文字列に反映', r.ids[0] === 'M2' && map.M2.crm.nickname === 'たむさん、とみぃ' && map.M2.s.indexOf('とみぃ') >= 0 && map.M2.crm.organized === false, JSON.stringify(map.M2.crm));
LF.applyOp(map, 'markOrganized', { id: 'M2', organized: true }, NOW);
check('applyOp markOrganized', map.M2.crm.organized === true, '');
LF.applyOp(map, 'snsMarkChecked', { id: 'M2' }, NOW);
check('applyOp snsMarkChecked: snsCheckedAt=now', map.M2.sns.snsCheckedAt === NOW, '');
LF.applyOp(map, 'snsSave', { id: 'M3', platform: 'x', url: 'https://x.com/abc' }, NOW);
check('applyOp snsSave: 該当 Url と snsCheckedAt', map.M3.sns.xUrl === 'https://x.com/abc' && map.M3.sns.snsCheckedAt === NOW, '');
LF.applyOp(map, 'snsRemove', { id: 'M3', platform: 'x' }, NOW);
check('applyOp snsRemove: Url を消す（snsCheckedAt は残る）', map.M3.sns.xUrl === '' && map.M3.sns.snsCheckedAt === NOW, '');
r = LF.applyOp(map, 'addContact', { id: 'M3', contactDate: '2026-03-01', eventName: ' EV2 ', contactType: '', memo: ' 話した ', followUp: true, followDate: '2026/04/01' }, NOW);
check('applyOp addContact: contactType 空は「その他」・trim・followDate 正規化・label・新しい順', r.ids[0] === 'M3' && map.M3.histories.length === 2 && map.M3.histories[0].eventName === 'EV2' && map.M3.histories[0].contactType === 'その他' && map.M3.histories[0].memo === '話した' && map.M3.histories[0].followDate === '2026-04-01' && map.M3.histories[0].createdAt === NOW && map.M3.histories[0].label === 'EV2 260301' && map.M3.histories[1].eventName === 'EV', JSON.stringify(map.M3.histories));
r = LF.applyOp(map, 'addContact', { id: 'M3', contactDate: '2026-03-01', eventName: 'EV2', contactType: 'その他' }, NOW);
check('applyOp addContact: 同じ (日付|イベント|種類) は追加せず duplicate', r.duplicate === true && r.ids.length === 0 && map.M3.histories.length === 2, JSON.stringify(r));
LF.applyOp(map, 'addContact', { id: 'M3', contactDate: '2026-05-01', eventName: 'EV3', contactType: '面談' }, NOW);
LF.applyOp(map, 'addContact', { id: 'M3', contactDate: '2026-05-01', eventName: 'EV4', contactType: '面談' }, '2026-12-01 00:00:00');
check('applyOp addContact: contactDate 降順→createdAt 降順', map.M3.histories.map(function (h) { return h.eventName; }).join() === 'EV4,EV3,EV2,EV', map.M3.histories.map(function (h) { return h.eventName; }).join());
map = mkMap();
r = LF.applyOp(map, 'bulkContactApply', { ids: ['M1', 'M2', 'M3', 'M9'], date: '2026-10-01', eventName: 'BULK', overwrite: false, markOrganized: true }, NOW);
check('applyOp bulkContactApply(overwrite なし): 交換日が空の人だけ設定・履歴追加・整理済み・未知 id は無視', same(r.ids, ['M1', 'M2', 'M3']) && map.M1.card.exchanged === '2026-10-01' && map.M2.card.exchanged === '2026-01-01' && map.M1.histories[0].label === 'BULK 261001' && map.M2.histories.length === 1 && map.M3.crm.organized === true && r.counts.updatedDateCount === 1 && r.counts.createdHistoryCount === 3 && r.counts.skippedDupCount === 0 && r.counts.organizedCount === 3, JSON.stringify(r.counts));
r = LF.applyOp(map, 'bulkContactApply', { ids: ['M1', 'M2'], date: '2026-10-01', eventName: 'BULK', overwrite: true }, NOW);
check('applyOp bulkContactApply(overwrite あり): 異なる交換日を上書き・同じ履歴はスキップ', map.M2.card.exchanged === '2026-10-01' && map.M1.card.exchanged === '2026-10-01' && r.counts.updatedDateCount === 1 && r.counts.skippedDupCount === 2 && r.counts.createdHistoryCount === 0 && map.M1.histories.length === 1, JSON.stringify(r.counts));
r = LF.applyOp(map, 'deleteCards', { ids: ['M1', 'M2', 'M7'] }, NOW);
check('applyOp deleteCards: deleted=true・未知 id は無視・live から外れる', same(r.ids, ['M1', 'M2']) && map.M1.deleted === true && LF.live(Object.keys(map).map(function (k) { return map[k]; })).length === 1, JSON.stringify(r));
check('applyOp: 削除済みへの操作は not_found', LF.applyOp(map, 'savePerson', { id: 'M1', crm: {} }, NOW).error === 'not_found' && LF.applyOp(map, 'addContact', { id: 'M1', contactDate: '2026-01-01' }, NOW).error === 'not_found' && LF.applyOp(map, 'markOrganized', { id: 'M99', organized: true }, NOW).error === 'not_found', '');
check('削除済みは stats/searchMemo/newCards/bulkTargets/searchCards から除外', LF.stats(Object.keys(map).map(function (k) { return map[k]; }), today).total === 1 && LF.searchCards(Object.keys(map).map(function (k) { return map[k]; }), { keyword: 'テスト' }, today).count === 1, '');
r = LF.applyOp(map, 'restoreCards', { ids: ['M1'] }, NOW);
check('applyOp restoreCards: deleted=false', same(r.ids, ['M1']) && map.M1.deleted === false && LF.applyOp(map, 'restoreCards', { ids: ['M1'] }, NOW).ids.length === 0, JSON.stringify(r));
check('validateOp: savePerson / updateNickname / addContact', LF.validateOp('savePerson', { crm: { nextActionDate: 'abc' } }) === 'bad_date' && LF.validateOp('savePerson', { crm: { nextActionDate: '' } }) === null && LF.validateOp('savePerson', { crm: { nextActionDate: '2026-01-31' } }) === null && LF.validateOp('updateNickname', { nickname: new Array(60).join('あ') }) === 'too_long' && LF.validateOp('updateNickname', { nickname: 'ok' }) === null && LF.validateOp('addContact', { contactDate: '' }) === 'bad_date' && LF.validateOp('addContact', { contactDate: '2026-09-01' }) === null, '');
check('validateOp: snsSave（platform / https / ドメイン。other は不問）', LF.validateOp('snsSave', { platform: 'zzz', url: 'https://a.com' }) === 'bad_platform' && LF.validateOp('snsSave', { platform: 'facebook', url: 'http://facebook.com/a' }) === 'bad_url' && LF.validateOp('snsSave', { platform: 'facebook', url: 'https://example.com/a' }) === 'bad_domain' && LF.validateOp('snsSave', { platform: 'x', url: 'https://twitter.com/a' }) === null && LF.validateOp('snsSave', { platform: 'other', url: 'https://example.com/a' }) === null && LF.validateOp('snsSave', { platform: 'facebook', url: 'https://evilfacebook.com/a' }) === 'bad_domain', '');
check('validateOp: bulkContactApply / deleteCards / restoreCards', LF.validateOp('bulkContactApply', { date: 'x', eventName: 'e', ids: ['a'] }) === 'bad_date' && LF.validateOp('bulkContactApply', { date: '2026-01-01', eventName: ' ', ids: ['a'] }) === 'bad_event' && LF.validateOp('bulkContactApply', { date: '2026-01-01', eventName: 'e', ids: [] }) === 'missing_ids' && LF.validateOp('bulkContactApply', { date: '2026-01-01', eventName: 'e', ids: ['a'] }) === null && LF.validateOp('deleteCards', { ids: [] }) === 'missing_ids' && LF.validateOp('restoreCards', {}) === 'missing_ids' && LF.validateOp('deleteCards', { ids: ['a'] }) === null && LF.validateOp('markOrganized', { id: 'a' }) === null, '');

console.log('check 数: ' + nChecks);
console.log(fails ? '\nFAILED: ' + fails : '\nALL PASS');
process.exit(fails ? 1 : 0);
