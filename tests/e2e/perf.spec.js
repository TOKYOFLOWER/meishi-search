// E2E: 設定の「速度計測」。一覧表示→検索→詳細→保存のあとに設定を開くと各行に数値が入り、個人情報は出ない。
// 実行: node tests/e2e/perf.spec.js
'use strict';
var C = require('./e2e_common.js');
var M = require('./mock_gas.js');
var waitFor = C.waitFor, sleep = C.sleep;
var fails = 0, nChecks = 0;
function check(name, ok, detail) { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 500))); }
function J(x) { return JSON.stringify(x); }

(async function main() {
  var server = await C.startServer();
  var base = 'http://127.0.0.1:' + server.address().port + '/';
  var browser;
  try { browser = await C.launch(); } catch (e) { console.log('NG  ブラウザ起動: ' + e.message); console.log('\nFAILED(未実行)'); process.exit(1); }
  try {
    var mock = M.createMock(4000), state = { served: 0 };
    var context = await browser.newContext();
    await C.seedToken(context);
    await C.routeGas(context, mock, state);
    var page = await context.newPage();
    var errors = [];
    page.on('console', function (m) { if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) errors.push(m.text()); });
    page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });
    var ev = function (fn, arg) { return page.evaluate(fn, arg); };
    await page.goto(base);
    await waitFor(function () { return ev(function () { return LF.ready && document.querySelectorAll('#eightList .erow').length > 0; }); }, 30000, '一覧');
    // 検索 → 詳細（画像あり）→ 保存
    await page.fill('#eightSearch', 'テスト 太郎6');
    await waitFor(function () { return ev(function () { return PERF.search && PERF.search.hits > 0; }); }, 5000, '検索');
    await ev(function () { location.hash = '#person/M00006'; });
    await waitFor(function () { return ev(function () { return PERF.image && document.querySelector('#personFormBox .f-memo'); }); }, 8000, '詳細と画像');
    await ev(function () { document.querySelector('#personFormBox .f-memo').value = 'perf'; document.getElementById('pSaveBtn').click(); });
    await waitFor(function () { return ev(function () { return LF.outbox.length === 0 && PERF.write; }); }, 10000, '送信完了');
    await sleep(2000); // 送信後の差分 sync

    await ev(function () { location.hash = '#settings'; });
    await waitFor(function () { return ev(function () { return document.querySelectorAll('#perfBox td[data-k]').length === 9; }); }, 5000, '速度計測');
    var cells = await ev(function () { var o = {}; [].forEach.call(document.querySelectorAll('#perfBox td[data-k]'), function (td) { o[td.getAttribute('data-k')] = td.textContent; }); return o; });
    await waitFor(function () { return ev(function () { return /MB/.test(document.querySelector('#perfBox td[data-k="storage"]').textContent); }); }, 5000, '容量').catch(function () {});
    cells = await ev(function () { var o = {}; [].forEach.call(document.querySelectorAll('#perfBox td[data-k]'), function (td) { o[td.getAttribute('data-k')] = td.textContent; }); return o; });
    check('速度計測: 各行に数値が入る（起動・同期・検索・画像・保存・未送信・件数・rev・容量）', /^\d+ ms$/.test(cells.boot) && /ms ／ \d+件 ／ (全件|差分) ／ \d\d:\d\d:\d\d/.test(cells.sync) && /ms ／ \d+件/.test(cells.search) && /ms ／ (サムネ|軽量版|原寸) ／ \d+ KB/.test(cells.image) && /^[\d.]+ ms$/.test(cells.write) && cells.outbox === '0' && /^4,000件$/.test(cells.cards) && /^\d+$/.test(cells.rev) && /MB/.test(cells.storage), J(cells));
    var text = await ev(function () { return document.getElementById('perfBox').textContent + document.querySelector('.perfbtns').textContent; });
    check('速度計測: 氏名・会社名などの個人情報を含まない', !/テスト|太郎|合成商事/.test(text), text);
    var titleOk = await ev(function () { var hs = [].map.call(document.querySelectorAll('#view-settings .heading'), function (h) { return h.textContent; }); return hs[0] === '速度計測' && hs[1] === 'ゴミ箱'; });
    check('速度計測のブロックは「ゴミ箱」の上にある', titleOk, '');
    // 全件を取り直す
    var fullBefore = mock.st.log.filter(function (x) { return x.action === 'sync' && x.body.full === true; }).length;
    state.delay = 600;
    await page.click('#perfFullBtn');
    var disabledDuring = await ev(function () { return document.getElementById('perfFullBtn').disabled && document.getElementById('perfSyncBtn').disabled; });
    await waitFor(function () { return ev(function () { return !document.getElementById('perfFullBtn').disabled && PERF.sync.full === true; }); }, 20000, '全件取得');
    state.delay = 0;
    var fullAfter = mock.st.log.filter(function (x) { return x.action === 'sync' && x.body.full === true; }).length;
    check('「全件を取り直す」で full sync が1回走る・実行中はボタン無効', fullAfter === fullBefore + 1 && disabledDuring, J([fullBefore, fullAfter, disabledDuring]));
    check('同期完了で表示が更新される（直近の同期が「全件」）', /全件/.test(await ev(function () { return document.querySelector('#perfBox td[data-k="sync"]').textContent; })), '');
    var syncBefore = mock.st.log.filter(function (x) { return x.action === 'sync'; }).length;
    await page.click('#perfSyncBtn');
    await waitFor(function () { return mock.st.log.filter(function (x) { return x.action === 'sync'; }).length > syncBefore; }, 10000, '今すぐ同期');
    var last = mock.st.log.filter(function (x) { return x.action === 'sync'; }).pop();
    check('「今すぐ同期」は差分同期（rev つき）', typeof last.body.rev === 'number' && last.body.full === undefined, J(last.body));
    check('コンソールエラーなし', errors.length === 0, J(errors));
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
