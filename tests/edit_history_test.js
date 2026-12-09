// 交換・履歴編集（lf-core.js の validateOp / applyOp の updateHistory・updateExchange）の検証。
// サーバー（src/Code.js をスタブ上で実行）と同じ操作を適用し、結果が一致することを確認する。合成データのみ。実行: node tests/edit_history_test.js
'use strict';
var LF = require('../lf-core.js');
var fx = require('./lf_fixture.js');
var createGasEnv = require('./gas_stub.js').createGasEnv;
var fails = 0, nChecks = 0;
function check(name, ok, detail) { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 500))); }
function canon(x) {
  if (Array.isArray(x)) return '[' + x.map(canon).join(',') + ']';
  if (x && typeof x === 'object') return '{' + Object.keys(x).sort().map(function (k) { return JSON.stringify(k) + ':' + canon(x[k]); }).join(',') + '}';
  return JSON.stringify(x);
}
var NOW = '2026-12-09 10:00:00';
var records = fx.genRecords(60, '2026-12-09');
var env = createGasEnv(fx.recordsToSheets(records)), g = env.g;
g.migrateHistoryIds(); // サーバー側は id 付き（端末も全件取り直しで id を持つ状態）
var srv = g.sync_({}).data.items.map(LF.expandRec);
var map = {}; srv.forEach(function (r) { map[r.id] = r; });
var withHist = srv.filter(function (r) { return r.histories.length >= 2; });
var srvOf = function (id) { return LF.expandRec(g.sync_({ ids: [id] }).data.items[0]); };
var same = function (id, label) {
  var a = srvOf(id), b = map[id];
  var ok = canon(LF.personData(a)) === canon(LF.personData(b)) && a.s === b.s && a.m === b.m;
  check(label + ': サーバーと端末の personData / 検索インデックス(s,m) が一致', ok, canon(LF.personData(a)).slice(0, 300) + '\n' + canon(LF.personData(b)).slice(0, 300));
};

check('expandRec: histories[].id を保持（無ければ付けない）', srv.every(function (r) { return r.histories.every(function (h) { return /^h/.test(h.id); }); }) && !('id' in LF.expandRec({ id: 'x', card: {}, histories: [{ contactDate: '2026-01-01' }] }).histories[0]), '');

/* 1) hid 指定 */
var A = withHist[0], hA = A.histories[1];
var body = { contactId: A.id, hid: hA.id, match: { contactDate: hA.contactDate, eventName: hA.eventName, contactType: hA.contactType, createdAt: hA.createdAt },
  fields: { contactDate: '2027-01-15', eventName: '新イベント', contactType: '面談', memo: 'ぞぞぞメモ', followUp: true, followDate: '2027-02-01' } };
check('validateOp(updateHistory): 正常', LF.validateOp('updateHistory', body) === null, '');
var sr = g.updateHistory_(body), lr = LF.applyOp(map, 'updateHistory', body, NOW);
check('updateHistory(hid): サーバー ok・端末 ids=[id]', sr.ok === true && lr.ids.join() === A.id && !lr.error, JSON.stringify([sr, lr]));
same(A.id, 'updateHistory(hid)');
check('updateHistory: label 再生成・新しい日付が先頭（並び替え）・検索 m に反映', map[A.id].histories[0].id === hA.id && map[A.id].histories[0].label === '新イベント 270115' && map[A.id].m.indexOf('ぞぞぞめも') >= 0 && map[A.id].s.indexOf(LF.normalize('新イベント')) >= 0, JSON.stringify(map[A.id].histories[0]));
check('updateHistory: 件数・他の履歴の id は不変', map[A.id].histories.length === withHist[0].histories.length && map[A.id].histories.filter(function (h) { return h.id !== hA.id; }).every(function (h) { return withHist[0].histories.some(function (o) { return o.id === h.id && o.eventName === h.eventName && o.memo === h.memo; }); }), '');

/* 2) match のみ（id なし端末の想定） */
var B = withHist[1], hB = B.histories[0], bodyB = { contactId: B.id, match: { contactDate: hB.contactDate, eventName: hB.eventName, contactType: hB.contactType, createdAt: hB.createdAt }, fields: { memo: '' , eventName: '' } };
var sr2 = g.updateHistory_(bodyB), lr2 = LF.applyOp(map, 'updateHistory', bodyB, NOW);
check('updateHistory(match のみ): 空文字でメモ・イベント名を消せる', sr2.ok && !lr2.error, JSON.stringify([sr2, lr2]));
same(B.id, 'updateHistory(match)');
// 端末側が id を持たない履歴でも match で特定できる
var C = withHist[2], hC = C.histories[0], savedId = hC.id; delete hC.id;
var bodyC = { contactId: C.id, match: { contactDate: hC.contactDate, eventName: hC.eventName, contactType: hC.contactType, createdAt: hC.createdAt }, fields: { memo: 'idなし端末' } };
var lr3 = LF.applyOp(map, 'updateHistory', bodyC, NOW); var sr3 = g.updateHistory_(bodyC);
check('端末側の履歴に id が無くても match で特定', sr3.ok && !lr3.error && map[C.id].histories[0].memo === 'idなし端末' || map[C.id].histories.some(function (h) { return h.memo === 'idなし端末'; }), JSON.stringify(lr3));
map[C.id] = srvOf(C.id); // 取り直し

/* 3) alsoExchanged */
var D = withHist[3], hD = D.histories[0];
var ux = { id: D.id, exchanged: hD.contactDate };
g.updateExchange_(ux); LF.applyOp(map, 'updateExchange', ux, NOW);
var bodyD = { contactId: D.id, hid: hD.id, fields: { contactDate: '2027-03-03' }, alsoExchanged: true };
var sr4 = g.updateHistory_(bodyD), lr4 = LF.applyOp(map, 'updateHistory', bodyD, NOW);
check('alsoExchanged: 交換日 == 元の日付 → 両方で交換日も更新', sr4.data.exchangedUpdated === true && lr4.exchangedUpdated === true && map[D.id].card.exchanged === '2027-03-03', JSON.stringify([sr4, lr4]));
same(D.id, 'alsoExchanged');
var bodyD2 = { contactId: D.id, hid: hD.id, fields: { contactDate: '2027-04-04' }, alsoExchanged: true }; // 交換日(03-03)は元(03-03)と一致 → 更新される
var sr5 = g.updateHistory_(bodyD2), lr5 = LF.applyOp(map, 'updateHistory', bodyD2, NOW);
var bodyD3 = { contactId: D.id, hid: hD.id, fields: { contactDate: '2027-05-05' }, alsoExchanged: false };
var sr6 = g.updateHistory_(bodyD3), lr6 = LF.applyOp(map, 'updateHistory', bodyD3, NOW);
check('alsoExchanged=false なら交換日は動かない（両方）', sr6.data.exchangedUpdated === false && lr6.exchangedUpdated === false && map[D.id].card.exchanged === '2027-04-04', JSON.stringify([sr6, lr6]));
same(D.id, 'alsoExchanged=false');
var E = withHist[4], hE = E.histories[0];
g.updateExchange_({ id: E.id, exchanged: '2020-01-01' }); LF.applyOp(map, 'updateExchange', { id: E.id, exchanged: '2020-01-01' }, NOW);
var bodyE = { contactId: E.id, hid: hE.id, fields: { contactDate: '2027-06-06' }, alsoExchanged: true };
var sr7 = g.updateHistory_(bodyE), lr7 = LF.applyOp(map, 'updateHistory', bodyE, NOW);
check('alsoExchanged: 交換日 ≠ 元の日付 → 動かない（両方）', sr7.data.exchangedUpdated === false && lr7.exchangedUpdated === false && map[E.id].card.exchanged === '2020-01-01', JSON.stringify([sr7, lr7]));
same(E.id, 'alsoExchanged(不一致)');
var F = withHist[5], hF = F.histories[0];
var bodyF = { contactId: F.id, hid: hF.id, fields: { contactType: 'その他', contactDate: '2027-07-07' } };
var origEx = F.card.exchanged;
g.updateHistory_(Object.assign({ alsoExchanged: true }, bodyF)); LF.applyOp(map, 'updateHistory', Object.assign({ alsoExchanged: true }, bodyF), NOW);
check('alsoExchanged: 種別変更を伴っても、交換日が元の日付と違えば動かない', map[F.id].card.exchanged === origEx, map[F.id].card.exchanged);
same(F.id, 'alsoExchanged(種別)');

/* 4) updateExchange */
var G = srv[10], ex = { id: G.id, exchanged: '2026/12/24' };
check('validateOp(updateExchange): 日付チェック', LF.validateOp('updateExchange', ex) === null && LF.validateOp('updateExchange', { id: G.id, exchanged: 'abc' }) === 'bad_date' && LF.validateOp('updateExchange', { id: G.id, exchanged: '' }) === 'bad_date', '');
var sr8 = g.updateExchange_(ex), lr8 = LF.applyOp(map, 'updateExchange', ex, NOW);
check('updateExchange: 交換日だけ変わる（一覧の exchangedAt にも反映）', sr8.ok && lr8.ids.join() === G.id && map[G.id].card.exchanged === '2026-12-24' && LF.listItem(map[G.id]).exchangedAt === '2026-12-24', JSON.stringify([sr8, lr8]));
same(G.id, 'updateExchange');
check('updateExchange: 存在しない/削除済みは not_found', LF.applyOp(map, 'updateExchange', { id: 'M99999', exchanged: '2026-01-01' }, NOW).error === 'not_found' && LF.applyOp(map, 'updateExchange', { id: G.id, exchanged: 'x' }, NOW).error === 'bad_date', '');

/* 5) エラー */
var Hh = srv[11];
var nfBody = { contactId: Hh.id, hid: 'hnone', match: { contactDate: '1999-01-01', eventName: '', contactType: '', createdAt: '' }, fields: { memo: 'x' } };
var snap = canon(LF.personData(map[Hh.id]));
check('見つからない: history_not_found（サーバーも端末も・何も変更しない）', g.updateHistory_(nfBody).error === 'history_not_found' && LF.applyOp(map, 'updateHistory', nfBody, NOW).error === 'history_not_found' && canon(LF.personData(map[Hh.id])) === snap, '');
check('他人の hid では見つからない', (function () { var o = withHist[6].histories[0]; var b = { contactId: Hh.id, hid: o.id, fields: { memo: 'x' } }; return g.updateHistory_(b).error === 'history_not_found' && LF.applyOp(map, 'updateHistory', b, NOW).error === 'history_not_found'; })(), '');
check('validateOp(updateHistory): bad_date / too_long / no_fields / missing_id', LF.validateOp('updateHistory', { contactId: 'a', fields: { contactDate: '2026-13-01' } }) === 'bad_date' &&
  LF.validateOp('updateHistory', { contactId: 'a', fields: { followDate: 'zz' } }) === 'bad_date' && LF.validateOp('updateHistory', { contactId: 'a', fields: { followDate: '' } }) === null &&
  LF.validateOp('updateHistory', { contactId: 'a', fields: { eventName: new Array(102).join('a') } }) === 'too_long' && LF.validateOp('updateHistory', { contactId: 'a', fields: { memo: new Array(2002).join('a') } }) === 'too_long' &&
  LF.validateOp('updateHistory', { contactId: 'a', fields: { zzz: 1 } }) === 'no_fields' && LF.validateOp('updateHistory', { fields: { memo: 'a' } }) === 'missing_id' && LF.validateOp('updateHistory', { contactId: 'a' }) === 'no_fields', '');
check('削除済みの名刺は not_found', (function () { var m2 = {}; m2[Hh.id] = Object.assign({}, map[Hh.id], { deleted: true }); return LF.applyOp(m2, 'updateHistory', { contactId: Hh.id, hid: 'x', fields: { memo: 'a' } }, NOW).error === 'not_found'; })(), '');

console.log('\ncheck 数: ' + nChecks);
console.log(fails ? 'FAILED: ' + fails : 'ALL PASS');
process.exit(fails ? 1 : 0);
