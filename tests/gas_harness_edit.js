// 交換・履歴のその場編集（updateHistory / updateExchange / ensureHistoryIds_ / migrateHistoryIds）の検証。
// Code.js をメモリ上のスタブ（合成データのみ）で実行する。実行: node tests/gas_harness_edit.js
'use strict';
var fx = require('./lf_fixture.js');
var createGasEnv = require('./gas_stub.js').createGasEnv;
var fails = 0, nChecks = 0;
function check(name, ok, detail) { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 400))); }

function fresh(n) {
  var env = createGasEnv(fx.recordsToSheets(fx.genRecords(n || 20)));
  return env;
}
var col = function (sh, name) { return sh.data[0].indexOf(name); };

/* ---- testEditExchangeHistory（GAS 内蔵テスト）がスタブ上で PASS する ---- */
(function () {
  var env = fresh(5), r = env.g.testEditExchangeHistory();
  check('testEditExchangeHistory: PASS（別スプレッドシートで完結・終了後にゴミ箱へ）', r.pass === true && env.trashed.length === 1, JSON.stringify(r));
  check('testEditExchangeHistory: 本番側のシート（名刺DB/接触履歴）に触れていない', env.sheets['接触履歴'].data[0].indexOf('id') < 0 && Object.keys(env.sheets).length === 3, Object.keys(env.sheets));
  check('testEditExchangeHistory: テスト用プロパティを残さない', Object.keys(env.props).every(function (k) { return k.indexOf('EHTEST_') !== 0; }), Object.keys(env.props));
})();

/* ---- ensureHistoryIds_ ---- */
(function () {
  var env = fresh(30), g = env.g, sh = env.sheets['接触履歴'];
  var nRows = sh.data.length - 1;
  var cardHeader0 = JSON.stringify(env.sheets['名刺DB'].data[0]);
  var before = sh.data.map(function (r) { return r.slice(0, 8); });
  var r = g.ensureHistoryIds_();
  var ic = col(sh, 'id');
  check('ensure: id 列を末尾に追加し全行に採番（' + nRows + '行）', r.addedCol === true && r.changed === true && r.filled === nRows && ic === sh.data[0].length - 1 && sh.data.slice(1).every(function (x) { return /^h[0-9a-f]{12}$/.test(x[ic]); }), JSON.stringify(r));
  var u = {}; sh.data.slice(1).forEach(function (x) { u[x[ic]] = 1; });
  check('ensure: id は一意', Object.keys(u).length === nRows, '');
  check('ensure: 既存の列の値は不変', sh.data.every(function (row, i) { return JSON.stringify(row.slice(0, 8)) === JSON.stringify(before[i]); }), '');
  var bakName = env.props['HIST_BAK_SHEETS'];
  check('ensure: 変更前に「接触履歴_bak_」を複製し、名前を HIST_BAK_SHEETS に記録（複製は id 列なし）', /^接触履歴_bak_\d{12}$/.test(bakName) && !!env.sheets[bakName] && env.sheets[bakName].data.length === sh.data.length && env.sheets[bakName].data[0].indexOf('id') < 0, bakName);
  var snap = JSON.stringify(sh.data), nSheets = Object.keys(env.sheets).length;
  var r2 = g.ensureHistoryIds_();
  check('ensure: 2回目は何も書かない（変更なし・バックアップ増えない）', r2.changed === false && r2.addedCol === false && r2.filled === 0 && JSON.stringify(sh.data) === snap && Object.keys(env.sheets).length === nSheets && env.props['HIST_BAK_SHEETS'] === bakName, JSON.stringify(r2));
  check('ensure: 名刺DB のヘッダーは増えない', JSON.stringify(env.sheets['名刺DB'].data[0]) === cardHeader0, '');
  // 空欄・重複の行だけ補う
  var keep = sh.data[1][ic], dupOf = sh.data[2][ic];
  sh.data[3][ic] = ''; sh.data[4][ic] = dupOf;
  var r3 = g.ensureHistoryIds_();
  check('ensure: 空欄と重複の行だけ新しい id（既存 id は保持）', r3.changed === true && r3.addedCol === false && r3.filled === 2 && sh.data[1][ic] === keep && sh.data[2][ic] === dupOf && sh.data[3][ic] && sh.data[4][ic] && sh.data[4][ic] !== dupOf, JSON.stringify(r3));
})();

/* ---- migrateHistoryIds: full sync を促す・addContact / bulkContactApply が id を入れる・sync/getPerson_ が返す ---- */
(function () {
  var env = fresh(30), g = env.g, sh = env.sheets['接触履歴'];
  var rev0 = g.sync_({}).data.rev;
  var m = g.migrateHistoryIds();
  var s1 = g.sync_({ rev: rev0 });
  check('migrate: 採番したら full sync を促す（旧 rev の端末に全件）', m.changed === true && s1.data.full === true && s1.data.items.length === 30, JSON.stringify(m));
  var withH = s1.data.items.filter(function (it) { return it.histories && it.histories.length; });
  check('sync: histories に id が入る', withH.length > 0 && withH.every(function (it) { return it.histories.every(function (h) { return /^h/.test(h.id); }); }), '');
  var pid = withH[0].id, gp = g.getPerson_({ id: pid });
  check('getPerson_: histories に id（sync と同じ）', gp.ok && gp.data.histories.length === withH[0].histories.length && gp.data.histories.every(function (h) { return !!h.id; }) &&
    JSON.stringify(gp.data.histories.map(function (h) { return h.id; }).sort()) === JSON.stringify(withH[0].histories.map(function (h) { return h.id; }).sort()), '');
  var r2 = g.migrateHistoryIds();
  check('migrate: 2回目は変更なし（full sync を促さない）', r2.changed === false && g.sync_({ rev: s1.data.rev }).data.changed === false, JSON.stringify(r2));
  var ic = col(sh, 'id'), n0 = sh.data.length;
  var a = g.addContactToSheet_({ id: 'M00002', contactDate: '2026-10-01', eventName: '新イベント', contactType: '名刺交換' });
  check('addContact: 新規行に id が入る', a.ok && a.data.created && sh.data.length === n0 + 1 && /^h/.test(sh.data[n0][ic]), JSON.stringify(a));
  var b = g.bulkContactApply_({ ids: ['M00003', 'M00004'], date: '2026-10-02', eventName: '一括イベント' });
  var nb = sh.data.slice(n0 + 1);
  check('bulkContactApply: 新規行それぞれに別々の id', b.ok && nb.length === b.data.createdHistoryCount && nb.length >= 1 && nb.every(function (x) { return /^h/.test(x[ic]); }) && new Set(nb.map(function (x) { return x[ic]; })).size === nb.length, JSON.stringify(b));
})();

/* ---- 移行前の addContact は id 列を作らない（HISTORY_HEADER に入れていない） ---- */
(function () {
  var env = fresh(10), g = env.g, sh = env.sheets['接触履歴'];
  var a = g.addContactToSheet_({ id: 'M00002', contactDate: '2026-10-01', eventName: 'x', contactType: '名刺交換' });
  check('addContact（移行前）: id 列を勝手に作らない', a.ok && sh.data[0].indexOf('id') < 0 && !env.props['HIST_BAK_SHEETS'], JSON.stringify(sh.data[0]));
})();

/* ---- updateHistory / updateExchange（route_ 経由・opId） ---- */
(function () {
  var env = fresh(30), g = env.g, sh = env.sheets['接触履歴'];
  var run = function (o) { return g.runWithOpId_(o, function () { return g.route_(o); }); };
  var items = g.sync_({}).data.items;
  var it = items.filter(function (x) { return x.histories && x.histories.length >= 2; })[0];
  var h = it.histories[0];
  // 移行前: match で特定 → 自動で列追加
  var r = run({ action: 'updateHistory', opId: 'edit-test-0001', contactId: it.id, match: { contactDate: h.contactDate, eventName: h.eventName || '', contactType: h.contactType || '', createdAt: h.createdAt || '' }, fields: { eventName: '改名イベント', memo: 'メモ改', followUp: true, followDate: '2027-01-02', contactType: '面談' } });
  check('updateHistory: 移行前でも match で更新でき id 列が自動で作られる', r.ok && !!r.data.hid && col(sh, 'id') >= 0 && !!env.props['HIST_BAK_SHEETS'], JSON.stringify(r));
  var h2 = g.getPerson_({ id: it.id }).data.histories.filter(function (x) { return x.id === r.data.hid; })[0];
  check('updateHistory: 値・label・followUp が反映（指定外の列は不変）', h2 && h2.eventName === '改名イベント' && h2.memo === 'メモ改' && h2.followUp === true && h2.followDate === '2027-01-02' && h2.contactType === '面談' && h2.contactDate === h.contactDate && h2.createdAt === h.createdAt && h2.label === '改名イベント ' + h.contactDate.slice(2).replace(/-/g, ''), JSON.stringify(h2));
  var rep = run({ action: 'updateHistory', opId: 'edit-test-0001', contactId: it.id, hid: r.data.hid, fields: { memo: '再送で上書きされない' } });
  check('updateHistory: 同じ opId の再送は実行されず replayed', rep.replayed === true && g.getPerson_({ id: it.id }).data.histories.filter(function (x) { return x.id === r.data.hid; })[0].memo === 'メモ改', JSON.stringify(rep));
  var ct = it.id, before = JSON.stringify(sh.data);
  var nf = run({ action: 'updateHistory', opId: 'edit-test-0002', contactId: ct, hid: 'hnotexist00', match: { contactDate: '1999-01-01', eventName: '', contactType: '', createdAt: '' }, fields: { memo: 'x' } });
  check('updateHistory: 見つからなければ history_not_found（何も書かない）', nf.ok === false && nf.error === 'history_not_found' && JSON.stringify(sh.data) === before, JSON.stringify(nf));
  var ok0 = it.histories.length;
  var s0 = g.sync_({}).data.rev;
  var rr = run({ action: 'updateExchange', opId: 'edit-test-0003', id: it.id, exchanged: '2026/11/05' });
  var s1 = g.sync_({ rev: s0 });
  check('updateExchange: 名刺交換日だけ更新・syncRev が進み差分に出る', rr.ok && rr.data.exchanged === '2026-11-05' && s1.data.changed === true && s1.data.items.length === 1 && s1.data.items[0].card.exchanged === '2026-11-05' && g.getPerson_({ id: it.id }).data.histories.length === ok0, JSON.stringify(rr));
  var cardsSh = env.sheets['名刺DB'], dcol = col(cardsSh, 'deletedAt'), irow = cardsSh.data.findIndex(function (x) { return x[0] === items[1].id; });
  cardsSh.data[irow][dcol] = '2026-01-01 00:00:00';
  var dl = g.updateExchange_({ id: items[1].id, exchanged: '2026-01-01' }), dh = g.updateHistory_({ contactId: items[1].id, hid: 'x', fields: { memo: 'x' } });
  check('updateExchange/updateHistory: 削除済み・存在しない名刺は拒否', dl.error === 'deleted' && dh.error === 'deleted' && g.updateExchange_({ id: 'M99999', exchanged: '2026-01-01' }).error === 'not_found', JSON.stringify([dl, dh]));
  check('updateExchange: 名刺交換日以外の列は変えない', (function () {
    var c = col(env.sheets['名刺DB'], '氏名'), row = env.sheets['名刺DB'].data.find(function (x) { return x[0] === it.id; });
    return row[c] === it.card.name;
  })(), '');
  // 全角・不正入力
  var bad = g.updateHistory_({ contactId: it.id, hid: r.data.hid, fields: { contactDate: '2026-02-30' } });
  check('updateHistory: 不正日付 bad_date / 空の fields no_fields / 長すぎる memo too_long', bad.error === 'bad_date' && g.updateHistory_({ contactId: it.id, hid: r.data.hid, fields: {} }).error === 'no_fields' && g.updateHistory_({ contactId: it.id, hid: r.data.hid, fields: { memo: new Array(2002).join('a') } }).error === 'too_long', '');
  check('OP_ACTIONS: updateHistory / updateExchange が二重実行防止の対象', /OP_ACTIONS = \[[^\]]*'updateHistory'[^\]]*'updateExchange'/.test(require('fs').readFileSync(__dirname + '/../src/Code.js', 'utf8')), '');
})();

console.log('\ncheck 数: ' + nChecks);
console.log(fails ? 'FAILED: ' + fails : 'ALL PASS');
process.exit(fails ? 1 : 0);
