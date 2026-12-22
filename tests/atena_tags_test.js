// 年賀状タグ一括追加・解除（bulkTags）の検証。合成データのみ。lf-core.js（端末内）と src/Code.js（GAS スタブ）の結果一致も確認する。
// 実行: node tests/atena_tags_test.js
'use strict';
var LF = require('../lf-core.js');
var fx = require('./lf_fixture.js');
var createGasEnv = require('./gas_stub.js').createGasEnv;
var fails = 0, nChecks = 0;
function check(name, ok, detail) { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 400))); }
var TAG = '年賀状2027', NOW = '2026-12-22 10:00:00';
var N = 300;
var records = fx.genRecords(N, '2026-12-22');
var recs = records.map(LF.expandRec);
var ids = recs.map(function (r) { return r.id; });
function mkMap() { var m = {}; records.forEach(function (x) { m[x.id] = LF.expandRec(JSON.parse(JSON.stringify(x))); }); return m; }
var tagsOf = function (m) { var o = {}; Object.keys(m).forEach(function (k) { o[k] = m[k].crm.tags.join(','); }); return JSON.stringify(o); };
var gasTags = function (env) { // 人物管理の tags 列（contactId → tags）。行が無ければ ''
  var sh = env.sheets['人物管理'].data, h = sh[0], o = {};
  ids.forEach(function (id) { o[id] = ''; });
  sh.slice(1).forEach(function (r) { o[String(r[h.indexOf('contactId')])] = String(r[h.indexOf('tags')] || ''); });
  return o;
};
var orgOf = function (env) { var sh = env.sheets['人物管理'].data, h = sh[0], o = {}; sh.slice(1).forEach(function (r) { o[String(r[h.indexOf('contactId')])] = r[h.indexOf('organized')]; }); return o; };

/* ===== lf-core: 300件 ===== */
var map = mkMap(), before = {};
Object.keys(map).forEach(function (k) { before[k] = map[k].crm.tags.slice(); });
var withTags = ids.filter(function (id) { return before[id].length; }).length, without = N - withTags;
check('前提: 既存タグありとなしが混在（' + withTags + '/' + without + '）', withTags > 20 && without > 20, '');
// 一部に最初から付けておく（二重付与の確認用）
['M00001', 'M00002', 'M00003'].forEach(function (id) { map[id].crm.tags = before[id].concat([TAG]); before[id] = map[id].crm.tags.slice(); });
var r1 = null, added = 0;
for (var i = 0; i < ids.length; i += 100) {
  var b = { ids: ids.slice(i, i + 100), add: [TAG], remove: [] };
  check('validateOp 追加 ' + (i / 100 + 1) + '/3', LF.validateOp('bulkTags', b) === null, LF.validateOp('bulkTags', b));
  var r = LF.applyOp(map, 'bulkTags', b, NOW); added += r.counts.changed; r1 = r;
}
check('追加: 変更件数 = 300 - 最初から付いていた3件', added === N - 3, added);
check('追加: 全員が年賀状2027を1回だけ持つ', ids.every(function (id) { return map[id].crm.tags.filter(function (t) { return t === TAG; }).length === 1; }), '');
check('追加: 既存タグを保持し順序も維持（末尾に追加）', ids.every(function (id) { var b0 = before[id].filter(function (t) { return t !== TAG; }); return map[id].crm.tags.slice(0, b0.length).join() === b0.join(); }), '');
check('追加: 検索用 s に新タグが入る（indexRec 済み）', LF.normalize(TAG) && map.M00010.s.indexOf(LF.normalize(TAG)) >= 0, '');
var snap1 = tagsOf(map);
var rr = LF.applyOp(map, 'bulkTags', { ids: ids.slice(0, 100), add: [TAG], remove: [] }, NOW);
check('再適用（同じ op をもう一度）: 変更0件・結果同一', rr.counts.changed === 0 && rr.ids.length === 0 && tagsOf(map) === snap1, JSON.stringify(rr.counts));
// 解除
var removed = 0;
for (i = 0; i < ids.length; i += 100) removed += LF.applyOp(map, 'bulkTags', { ids: ids.slice(i, i + 100), add: [], remove: [TAG] }, NOW).counts.changed;
check('解除: 全員から外れ、既存タグは元のまま（追加前の3件含む、最初から付いていた分は一緒に外れる）', removed === N && ids.every(function (id) { return map[id].crm.tags.join() === before[id].filter(function (t) { return t !== TAG; }).join(); }), removed);
var snap2 = tagsOf(map);
rr = LF.applyOp(map, 'bulkTags', { ids: ids, add: [], remove: [TAG] }, NOW);
check('解除の再適用: 変更0件・結果同一', rr.counts.changed === 0 && tagsOf(map) === snap2, '');
// 異常系
check('validateOp: 101件は too_many', LF.validateOp('bulkTags', { ids: ids.slice(0, 101), add: [TAG] }) === 'too_many', '');
check('validateOp: 100件はOK・ids空は missing_ids・タグなしは no_tags', LF.validateOp('bulkTags', { ids: ids.slice(0, 100), add: [TAG] }) === null && LF.validateOp('bulkTags', { ids: [], add: [TAG] }) === 'missing_ids' && LF.validateOp('bulkTags', { ids: ['a'], add: [' ', ''], remove: [] }) === 'no_tags', '');
var m2 = mkMap(); m2.M00005.deleted = true;
rr = LF.applyOp(m2, 'bulkTags', { ids: ['M00004', 'M00005', 'M99999', 'M00004'], add: [' ' + TAG + ' ', TAG], remove: [] }, NOW);
check('削除済み・存在しない id は skipped、重複 id・重複タグは1回', rr.counts.skipped === 2 && rr.counts.changed === 1 && rr.counts.requested === 3 && m2.M00004.crm.tags.filter(function (t) { return t === TAG; }).length === 1 && m2.M00005.crm.tags.indexOf(TAG) < 0, JSON.stringify(rr.counts));
var m3 = mkMap(); m3.M00006.crm.tags = ['A', 'B', 'C'];
LF.applyOp(m3, 'bulkTags', { ids: ['M00006'], add: ['D', 'A'], remove: ['B', 'Z'] }, NOW);
check('集合演算: 既存順を保ち B 削除・D を末尾に・A は二重にしない', m3.M00006.crm.tags.join() === 'A,C,D', m3.M00006.crm.tags.join());
check('organized・他のcrm項目は変えない', (function () { var m = mkMap(), o = JSON.stringify(m.M00007.crm.organized) + m.M00007.crm.memo; LF.applyOp(m, 'bulkTags', { ids: ['M00007'], add: [TAG] }, NOW); return JSON.stringify(m.M00007.crm.organized) + m.M00007.crm.memo === o; })(), '');

/* ===== GAS スタブとの一致 ===== */
var env = createGasEnv(fx.recordsToSheets(records)), g = env.g;
var gm = mkMap();
['M00001', 'M00002', 'M00003'].forEach(function (id) { // GAS 側にも同じ前提を作る
  var sh = env.sheets['人物管理'].data, h = sh[0], row = sh.slice(1).filter(function (r) { return r[0] === id; })[0];
  if (row) { var cur = String(row[h.indexOf('tags')] || ''); row[h.indexOf('tags')] = cur ? cur + ',' + TAG : TAG; }
});
var org0 = orgOf(env), cardSheet0 = JSON.stringify(env.sheets['名刺DB'].data.map(function (r) { return r.slice(0, 20); }));
var gasTags0 = gasTags(env);
var gAdded = 0, lfAdded = 0, rs = [];
['M00001', 'M00002', 'M00003'].forEach(function (id) { if (!gasTags0[id]) { /* 人物管理の行が無い名刺: LF 側と揃える */ } });
for (i = 0; i < ids.length; i += 100) {
  var body = { ids: ids.slice(i, i + 100), add: [TAG], remove: [] };
  var gr = g.bulkTags_(body);
  rs.push(gr);
  gAdded += gr.data.changed;
}
// LF 側は GAS の初期状態（M00001-3 に TAG 付与）と同じ前提から開始
var gmap = mkMap(); ['M00001', 'M00002', 'M00003'].forEach(function (id) { if (gasTags0[id].indexOf(TAG) >= 0) gmap[id].crm.tags = gmap[id].crm.tags.indexOf(TAG) < 0 ? gmap[id].crm.tags.concat([TAG]) : gmap[id].crm.tags; });
for (i = 0; i < ids.length; i += 100) lfAdded += LF.applyOp(gmap, 'bulkTags', { ids: ids.slice(i, i + 100), add: [TAG], remove: [] }, NOW).counts.changed;
check('GAS: 全件ok・変更件数が lf-core と一致', rs.every(function (x) { return x.ok; }) && gAdded === lfAdded, gAdded + ' / ' + lfAdded);
var gt = gasTags(env);
check('GAS: 追加後の tags が lf-core と全件一致（既存タグ保持・二重なし）', ids.every(function (id) { return gt[id] === gmap[id].crm.tags.join(','); }), ids.filter(function (id) { return gt[id] !== gmap[id].crm.tags.join(','); }).slice(0, 3).map(function (id) { return id + ':' + gt[id] + '|' + gmap[id].crm.tags.join(','); }).join(' ; '));
check('GAS: 人物管理の行が無い名刺は新規作成され organized=false', (function () { var o = orgOf(env); var no = ids.filter(function (id) { return !(id in org0); }); return no.length > 0 && no.every(function (id) { return o[id] === false || o[id] === 'FALSE' || o[id] === ''; }); })(), '');
check('GAS: 既に organized=true の名刺は変わらない', Object.keys(org0).every(function (id) { return orgOf(env)[id] === org0[id]; }), '');
var snapG = JSON.stringify(env.sheets['人物管理'].data), revG = env.props['SYNC_REV'];
var again = g.bulkTags_({ ids: ids.slice(0, 100), add: [TAG], remove: [] });
check('GAS: 再送（同じ内容）で changed=0・シート不変・syncRev 不変', again.ok && again.data.changed === 0 && JSON.stringify(env.sheets['人物管理'].data) === snapG && env.props['SYNC_REV'] === revG, JSON.stringify(again));
check('GAS: 名刺DB の既存値（住所・氏名など先頭20列）は変わらない', JSON.stringify(env.sheets['名刺DB'].data.map(function (r) { return r.slice(0, 20); })) === cardSheet0, '');
var s1 = g.sync_({});
check('GAS: sync の全件に反映（crm.tags にタグ）', s1.ok && s1.data.items.filter(function (it) { return it.crm && it.crm.tags && it.crm.tags.indexOf(TAG) >= 0; }).length === N, '');
// 差分 sync: 変更した名刺だけが届く
(function () {
  var e3 = createGasEnv(fx.recordsToSheets(fx.genRecords(30))), g3 = e3.g, r0 = g3.sync_({}).data.rev;
  g3.bulkTags_({ ids: ['M00001', 'M00002'], add: [TAG] });
  var d = g3.sync_({ rev: r0 });
  check('GAS: 差分 sync に変更した2件だけ届く', d.ok && d.data.items.length === 2 && d.data.items.every(function (it) { return it.crm.tags.indexOf(TAG) >= 0; }), JSON.stringify(d.data.items.length));
})();
// 解除
var gRem = 0, lfRem = 0;
for (i = 0; i < ids.length; i += 100) { gRem += g.bulkTags_({ ids: ids.slice(i, i + 100), add: [], remove: [TAG] }).data.changed; lfRem += LF.applyOp(gmap, 'bulkTags', { ids: ids.slice(i, i + 100), add: [], remove: [TAG] }, NOW).counts.changed; }
gt = gasTags(env);
check('GAS: 解除後の tags が lf-core と全件一致・変更件数一致', gRem === lfRem && ids.every(function (id) { return gt[id] === gmap[id].crm.tags.join(','); }), gRem + '/' + lfRem);
check('GAS: 解除後に年賀状タグが残っていない', ids.every(function (id) { return gt[id].split(',').indexOf(TAG) < 0; }), '');
var tooMany = g.bulkTags_({ ids: ids.slice(0, 101), add: [TAG] });
check('GAS: 101件は too_many（max=100）・何も書かない', tooMany.ok === false && tooMany.error === 'too_many' && tooMany.max === 100 && ids.every(function (id) { return gasTags(env)[id] === gt[id]; }), JSON.stringify(tooMany));
check('GAS: ids 空 / タグなし は拒否', g.bulkTags_({ ids: [], add: [TAG] }).error === 'missing_ids' && g.bulkTags_({ ids: ['M00001'], add: [], remove: [] }).error === 'no_tags', '');
var sk = g.bulkTags_({ ids: ['M00001', 'M99999'], add: ['X'] });
check('GAS: 存在しない id は skipped=1 で続行', sk.ok && sk.data.skipped === 1 && sk.data.changed === 1, JSON.stringify(sk));
var gm3 = g.bulkTags_({ ids: ['M00006'], add: ['D', 'A'], remove: ['B', 'Z'] });
// 事前に A,B,C を置いてから適用
(function () {
  var sh = env.sheets['人物管理'].data, h = sh[0], row = sh.slice(1).filter(function (r) { return r[0] === 'M00008'; })[0];
  if (!row) { g.bulkTags_({ ids: ['M00008'], add: ['A', 'B', 'C'] }); }
  else row[h.indexOf('tags')] = 'A,B,C';
  g.bulkTags_({ ids: ['M00008'], add: ['D', 'A'], remove: ['B', 'Z'] });
  check('GAS: 集合演算（A,B,C に add D,A / remove B,Z → A,C,D）', gasTags(env)['M00008'] === 'A,C,D', gasTags(env)['M00008']);
})();
// opId による二重実行防止
(function () {
  var e2 = createGasEnv(fx.recordsToSheets(fx.genRecords(10))), g2 = e2.g;
  check('OP_ACTIONS に bulkTags', g2.OP_ACTIONS.indexOf('bulkTags') >= 0, g2.OP_ACTIONS.join());
  var body = { action: 'bulkTags', opId: 'op-test-0001', ids: ['M00001', 'M00002'], add: [TAG], remove: [] };
  var a1 = g2.runWithOpId_(body, function () { return g2.bulkTags_(body); });
  var a2 = g2.runWithOpId_(body, function () { return g2.bulkTags_(body); });
  var tg = gasTags(e2);
  check('opId 再送: 2回目は replayed:true で前回と同じ結果・タグは1回だけ', a1.ok && a1.data.changed === 2 && a2.replayed === true && a2.data.changed === 2 && tg.M00001.split(',').filter(function (t) { return t === TAG; }).length === 1, JSON.stringify(a2));
  var viaRoute = g2.route_({ action: 'bulkTags', ids: ['M00003'], add: [TAG] });
  check('route_ から bulkTags に届く', viaRoute.ok && viaRoute.data.changed === 1, JSON.stringify(viaRoute));
})();
console.log('\n' + (nChecks - fails) + '/' + nChecks + ' PASS' + (fails ? ' / ' + fails + ' FAIL' : ''));
process.exit(fails ? 1 : 0);
