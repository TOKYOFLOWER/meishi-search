// E2E（ヘッドレス Chrome）: 一覧で選択 → 「年賀状タグ付け／解除」。GAS への POST は mock_gas.js（合成 300 件）。実行: node tests/e2e/atena_tags.spec.js
'use strict';
var C = require('./e2e_common.js');
var createMock = require('./mock_gas.js').createMock;
var sleep = C.sleep, waitFor = C.waitFor;
var fails = 0, nChecks = 0;
function check(name, ok, detail) { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 500))); }

(async function main() {
  var server = await C.startServer();
  var base = 'http://127.0.0.1:' + server.address().port + '/';
  var browser;
  try { browser = await C.launch(); } catch (e) { console.log('NG  ブラウザ起動: ' + e.message); process.exit(1); }
  try {
    var mock = createMock(300);
    var state = { offline: false, abortWrites: false, delay: 0, served: 0 };
    var context = await browser.newContext();
    await C.seedToken(context);
    await C.routeGas(context, mock, state);
    var page = await context.newPage();
    var errors = [];
    page.on('console', function (m) { if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) errors.push(m.text()); });
    page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });
    var ev = function (fn, arg) { return page.evaluate(fn, arg); };
    await page.goto(base);
    await waitFor(function () { return ev(function () { return document.querySelectorAll('#eightList .erow').length > 0 && LF.ready; }); }, 30000, '一覧');
    var tagCount = function (t) { return ev(function (t) { return Object.keys(LF.recs).filter(function (k) { return LF.recs[k].crm.tags.indexOf(t) >= 0; }).length; }, t); };
    await ev(function () { document.getElementById('eightSelBtn').click(); });
    var Y = new Date().getFullYear() + 1, TAG = '年賀状' + Y, TAG2 = '年賀状' + (Y + 1); // 初期値は今日の年+1
    check('選択モード: バーに年賀状の年入力（初期値' + Y + '）とボタンが出る・選択0件ではボタン無効', await ev(function (y) {
      return !document.getElementById('eightSelBar').hidden && document.getElementById('eightNengaYear').value === y &&
        document.getElementById('eightNengaAdd').disabled && document.getElementById('eightNengaDel').disabled; }, String(Y)), '');
    await ev(function () { document.getElementById('eightSelAll').click(); });
    var cnt = await ev(function () { return document.getElementById('eightSelCount').textContent; });
    check('「表示中を全選択」で件数が出る: ' + cnt, /^\d+件選択中$/.test(cnt) && parseInt(cnt, 10) > 0, cnt);
    var nSel = parseInt(cnt, 10);
    check('選択後はボタンが有効', await ev(function () { return !document.getElementById('eightNengaAdd').disabled; }), '');
    await ev(function () { document.getElementById('eightNengaAdd').click(); });
    await waitFor(function () { return ev(function () { return LF.outbox.length === 0; }); }, 20000, '送信完了');
    var withTag = await tagCount(TAG);
    check('タグ付け: 選択した ' + nSel + ' 件に「' + TAG + '」が付く', withTag === nSel, withTag);
    check('サーバー(モック)にも反映・bulkTags は 1 件 1 操作ではなく 100 件単位', mock.st.applied.filter(function (x) { return x.action === 'bulkTags'; }).length === Math.ceil(nSel / 100) && mock.st.applied.every(function (x) { return x.action !== 'bulkTags' || x.body.ids.length <= 100; }), mock.st.applied.length);
    await ev(function () { document.getElementById('eightNengaAdd').click(); });
    await sleep(300);
    check('同じ選択でもう一度付けても二重にならず送信もしない', (await tagCount(TAG)) === nSel && (await ev(function () { return LF.outbox.length; })) === 0, '');
    await ev(function (y) { document.getElementById('eightNengaYear').value = y; document.getElementById('eightNengaAdd').click(); }, String(Y + 1));
    await waitFor(function () { return ev(function () { return LF.outbox.length === 0; }); }, 20000, '送信完了2');
    check('年を変えると別タグ「' + TAG2 + '」が付き、' + Y + ' は残る', (await tagCount(TAG2)) === nSel && (await tagCount(TAG)) === nSel, '');
    await ev(function () { document.getElementById('eightNengaYear').value = 'abc'; document.getElementById('eightNengaAdd').click(); });
    check('年が4桁数字でなければ送らない', await ev(function () { return LF.outbox.length === 0 && Object.keys(LF.recs).every(function (k) { return LF.recs[k].crm.tags.indexOf('年賀状abc') < 0; }); }), '');
    await ev(function (y) { document.getElementById('eightNengaYear').value = y; document.getElementById('eightNengaDel').click(); }, String(Y));
    await waitFor(function () { return ev(function () { return LF.outbox.length === 0; }); }, 20000, '送信完了3');
    check('解除: 「' + TAG + '」だけ外れ「' + TAG2 + '」は残る', (await tagCount(TAG)) === 0 && (await tagCount(TAG2)) === nSel, '');
    check('コンソールエラー 0 件', errors.length === 0, errors.join(' | '));
    await context.close();
  } catch (e) {
    check('E2E の実行', false, e && e.stack ? e.stack : e);
  } finally {
    await browser.close(); server.close();
  }
  console.log('check 数: ' + nChecks);
  console.log(fails ? '\nFAILED: ' + fails : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})();
