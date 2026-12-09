// E2E（ヘッドレス Chrome）: 詳細画面で交換日・名刺交換エントリ・履歴をその場で編集（タップ→入力欄→✓保存／×・欄外タップで取消）。
// 実行: node tests/e2e/edit.spec.js。GAS_URL への POST は mock_gas.js（合成データ）に流す。本番には一切通信しない。
'use strict';
var C = require('./e2e_common.js');
var createMock = require('./mock_gas.js').createMock;
var waitFor = C.waitFor;

var fails = 0, nChecks = 0;
function check(name, ok, detail) { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 500))); }
function J(x) { return JSON.stringify(x); }

(async function main() {
  var server = await C.startServer();
  var base = 'http://127.0.0.1:' + server.address().port + '/';
  var browser;
  try { browser = await C.launch(); } catch (e) { console.log('NG  ブラウザ起動: ' + e.message); console.log('\nFAILED(未実行)'); process.exit(1); }
  console.log('browser: ' + browser.version());
  try {
    var mock = createMock(400);
    var state = { offline: false, abortWrites: false, delay: 0, served: 0 };
    var context = await browser.newContext();
    await C.seedToken(context);
    await C.routeGas(context, mock, state);
    var page = await context.newPage();
    var errors = [];
    page.on('console', function (m) { if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) errors.push(m.text()); });
    page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });
    var ev = function (fn, arg) { return page.evaluate(fn, arg); };
    var waitEmpty = function (what) { return waitFor(function () { return ev(function () { return LF.outbox.length === 0; }); }, 20000, what || '行列が空'); };
    var applied = function (action) { return mock.st.applied.filter(function (x) { return x.action === action; }); };
    var openPerson = async function (id) {
      await ev(function (id) { location.hash = '#person/' + id; }, id);
      await waitFor(function () { return ev(function (id) { return CURRENT_PERSON_ID === id && !!document.querySelector('#personExchangeBlock .exdate') && document.querySelectorAll('#personHistBlock .histitem').length > 0; }, id); }, 10000, '詳細 ' + id);
    };
    var nEdit = function () { return ev(function () { return document.querySelectorAll('.pedit').length; }); };

    await page.goto(base);
    await waitFor(function () { return ev(function () { return document.querySelectorAll('#eightList .erow').length > 0 && LF.ready; }); }, 30000, '一覧');
    await ev(function () { LF.backoffScale = 0.03; });

    /* ===== 交換日（未設定の人） ===== */
    var ID = 'M00020';
    await openPerson(ID);
    var t0 = await ev(function () { return document.querySelector('#personExchangeBlock .exdate').textContent; });
    check('交換日行: 未設定の人は「未設定 ✎」・人物情報側には交換日の行が無い', /交換日/.test(t0) && /未設定/.test(t0) && /✎/.test(t0) && !/交換日/.test(await ev(function () { return document.getElementById('personInfo').textContent; })), t0);
    await page.click('#personExchangeBlock .exdate');
    check('交換日: タップで <input type=date> に切り替わる（編集は1つ）', (await ev(function () { return document.querySelector('#personExchangeBlock .exdate input[type=date]') !== null; })) && (await nEdit()) === 1, '');
    await page.click('#personExchangeBlock .exdate .pe-cancel');
    check('交換日: × で取消（入力欄が消え、通信なし）', (await nEdit()) === 0 && applied('updateExchange').length === 0, '');
    await page.click('#personExchangeBlock .exdate');
    await page.click('#personHead');
    check('交換日: 編集欄の外をタップで取消', (await nEdit()) === 0, '');
    await page.click('#personExchangeBlock .exdate');
    await page.fill('#personExchangeBlock .exdate .pe-date', '2026-11-05');
    await page.click('#personExchangeBlock .exdate .pe-ok');
    var after1 = await ev(function (id) { return { txt: document.querySelector('#personExchangeBlock .exdate').textContent, ex: LF.recs[id].card.exchanged, item: eightAllItems.filter(function (x) { return x.id === id; })[0].exchangedAt, edit: document.querySelectorAll('.pedit').length }; }, ID);
    check('交換日: ✓ で保存すると即表示・端末内データ・一覧の exchangedAt が更新', /2026\/11\/05/.test(after1.txt) && after1.ex === '2026-11-05' && after1.item === '2026-11-05' && after1.edit === 0, J(after1));
    await waitEmpty('updateExchange 送信');
    check('交換日: サーバーに updateExchange が1回（id・exchanged）', applied('updateExchange').length === 1 && applied('updateExchange')[0].body.id === ID && applied('updateExchange')[0].body.exchanged === '2026-11-05' && mock.st.recs[ID].card.exchanged === '2026-11-05', J(applied('updateExchange')));

    /* ===== 同時に開ける編集は1つ ===== */
    await page.click('#personHistBlock .histitem.editable >> nth=0');
    check('履歴: タップで入力欄（日付・イベント名・種別・メモ・要フォロー・フォロー日）', await ev(function () { var e = document.querySelector('#personHistBlock .pedit'); return !!(e && e.querySelector('.pe-date') && e.querySelector('.pe-event[list=eventNamesList]') && e.querySelector('.pe-type') && e.querySelector('.pe-memo') && e.querySelector('.pe-fu') && e.querySelector('.pe-fd')); }), '');
    await page.click('#personHistBlock .histitem.editable >> nth=0'); // 別の行（編集中の行は pedit になり .editable から外れる）
    check('履歴: 別の行をタップすると開いていた編集は閉じ、編集は常に1つ', (await nEdit()) === 1, await nEdit());
    check('履歴: 追加・削除ボタンは出ない', await ev(function () { return !document.querySelector('#personHistBlock .pe-del, #personHistBlock .histdel, #personHistBlock [data-act=delete]'); }), '');
    await page.keyboard.press('Escape');
    check('履歴: Esc で取消', (await nEdit()) === 0, '');

    /* ===== 履歴の編集（種別・メモ・要フォロー・イベント名） ===== */
    var h0 = await ev(function (id) { return JSON.parse(JSON.stringify(LF.recs[id].histories[0])); }, ID);
    await page.click('#personHistBlock .histitem.editable >> nth=0');
    await page.fill('#personHistBlock .pedit .pe-event', '新規テストイベント');
    await page.selectOption('#personHistBlock .pedit .pe-type', '面談');
    await page.fill('#personHistBlock .pedit .pe-memo', '編集したメモ');
    await page.check('#personHistBlock .pedit .pe-fu');
    await page.fill('#personHistBlock .pedit .pe-fd', '2027-01-20');
    await page.click('#personHistBlock .pedit .pe-ok');
    var after2 = await ev(function (id) { var rec = LF.recs[id], h = rec.histories.filter(function (x) { return x.memo === '編集したメモ'; })[0]; return { h: h, txt: document.getElementById('personHistBlock').textContent, dl: Array.prototype.map.call(document.getElementById('eventNamesList').options, function (o) { return o.value; }).indexOf('新規テストイベント') >= 0, edit: document.querySelectorAll('.pedit').length, s: rec.s, m: rec.m }; }, ID);
    check('履歴: ✓ で即反映（イベント名・種別・メモ・要フォロー・フォロー日・label）', !!after2.h && after2.h.eventName === '新規テストイベント' && after2.h.contactType === '面談' && after2.h.followUp === true && after2.h.followDate === '2027-01-20' && /新規テストイベント/.test(after2.txt) && /編集したメモ/.test(after2.txt) && /要フォロー（2027\/01\/20）/.test(after2.txt) && after2.edit === 0, J(after2).slice(0, 300));
    check('履歴: 新しいイベント名が datalist に即追加', after2.dl, '');
    await waitEmpty('updateHistory 送信');
    var ap = applied('updateHistory');
    check('履歴: サーバーに updateHistory が1回（hid・match=編集開始時の値・変更した項目だけ）', ap.length === 1 && ap[0].body.hid === h0.id && ap[0].body.match.contactDate === h0.contactDate && ap[0].body.match.eventName === h0.eventName && ap[0].body.match.createdAt === h0.createdAt &&
      J(Object.keys(ap[0].body.fields).sort()) === J(['contactType', 'eventName', 'followDate', 'followUp', 'memo']) && ap[0].body.alsoExchanged === undefined, J(ap[0] && ap[0].body));
    var sh = mock.st.recs[ID].histories.filter(function (x) { return x.memo === '編集したメモ'; })[0];
    check('履歴: サーバー側にも反映', !!sh && sh.eventName === '新規テストイベント' && sh.contactType === '面談' && sh.followUp === true, J(sh));
    check('履歴: 取り直し後（sync 完了後）も表示が変わらない', await waitFor(function () { return ev(function () { return LF.outbox.length === 0 && /新規テストイベント/.test(document.getElementById('personHistBlock').textContent); }); }, 8000, 'sync'), '');
    check('履歴: 変更なしで ✓ なら通信しない', await (async function () {
      var n0 = applied('updateHistory').length;
      await page.click('#personHistBlock .histitem.editable >> nth=0');
      await page.click('#personHistBlock .pedit .pe-ok');
      return (await nEdit()) === 0 && applied('updateHistory').length === n0 && (await ev(function () { return LF.outbox.length; })) === 0;
    })(), '');

    /* ===== 名刺交換エントリの日付変更 ＋ 交換日も追従（alsoExchanged） ===== */
    var ID2 = 'M00002';
    await openPerson(ID2);
    var ex0 = await ev(function (id) { var rec = LF.recs[id]; return { idx: rec.histories.map(function (h, i) { return h.contactType === '名刺交換' ? i : -1; }).filter(function (i) { return i >= 0; })[0], hist: rec.histories }; }, ID2);
    var exDate = ex0.hist[ex0.idx].contactDate;
    await ev(function (a) { lfWrite('updateExchange', { id: a.id, exchanged: a.d }, 'テスト'); }, { id: ID2, d: exDate }); // 交換日をこのエントリの日付に揃える
    await waitEmpty('交換日の同期');
    await openPerson(ID2);
    await page.click('#personExchangeBlock .histitem.editable >> nth=0');
    check('交換エントリ: 入力欄は日付・イベント名・メモ（種別・要フォローは出さない）', await ev(function () { var e = document.querySelector('#personExchangeBlock .histitem.pedit'); return !!(e.querySelector('.pe-date') && e.querySelector('.pe-event[list=eventNamesList]') && e.querySelector('.pe-memo') && !e.querySelector('.pe-type') && !e.querySelector('.pe-fu')); }), '');
    await page.fill('#personExchangeBlock .histitem.pedit .pe-date', '2026-12-24');
    await page.fill('#personExchangeBlock .histitem.pedit .pe-memo', '交換時のメモ');
    await page.click('#personExchangeBlock .histitem.pedit .pe-ok');
    var after3 = await ev(function (id) { var rec = LF.recs[id]; return { ex: rec.card.exchanged, txt: document.getElementById('personExchangeBlock').textContent, item: eightAllItems.filter(function (x) { return x.id === id; })[0].exchangedAt }; }, ID2);
    check('交換エントリ: 元の日付 == 交換日 → 交換日も追従（表示・一覧とも）。メモも表示', after3.ex === '2026-12-24' && after3.item === '2026-12-24' && /2026\/12\/24/.test(after3.txt) && /交換時のメモ/.test(after3.txt), J(after3));
    await waitEmpty('alsoExchanged 送信');
    var ap2 = applied('updateHistory').filter(function (x) { return x.body.contactId === ID2; });
    check('交換エントリ: alsoExchanged:true を送り、サーバーの交換日も更新', ap2.length === 1 && ap2[0].body.alsoExchanged === true && mock.st.recs[ID2].card.exchanged === '2026-12-24', J(ap2[0] && ap2[0].body));
    // 交換日と一致しない日付のエントリ → alsoExchanged は送らない
    await openPerson(ID2);
    await ev(function () { lfWrite('updateExchange', { id: 'M00002', exchanged: '2020-02-02' }, 'テスト'); });
    await waitEmpty('交換日の同期2');
    await openPerson(ID2);
    await page.click('#personExchangeBlock .histitem.editable >> nth=0');
    await page.fill('#personExchangeBlock .histitem.pedit .pe-date', '2026-12-25');
    await page.click('#personExchangeBlock .histitem.pedit .pe-ok');
    await waitEmpty('alsoExchanged なし送信');
    var ap3 = applied('updateHistory').filter(function (x) { return x.body.contactId === ID2; });
    check('交換エントリ: 元の日付 ≠ 交換日 → alsoExchanged を送らず、交換日は不変', ap3.length === 2 && ap3[1].body.alsoExchanged === undefined && mock.st.recs[ID2].card.exchanged === '2020-02-02' && (await ev(function (id) { return LF.recs[id].card.exchanged; }, ID2)) === '2020-02-02', J(ap3[1] && ap3[1].body));

    /* ===== 入力チェック・サーバー拒否 ===== */
    await page.click('#personHistBlock .histitem.editable >> nth=0');
    await page.fill('#personHistBlock .pedit .pe-date', '');
    await page.click('#personHistBlock .pedit .pe-ok');
    check('日付を空にして ✓ → 日付エラーのトーストで編集は開いたまま', (await nEdit()) === 1 && /日付を確認/.test(await ev(function () { return document.getElementById('toast').textContent; })), '');
    await page.click('#personHistBlock .pedit .pe-cancel');
    mock.st.reject = { updateHistory: 'history_not_found' };
    var memoBefore = await ev(function (id) { return LF.recs[id].histories[0].memo; }, ID2);
    await page.click('#personHistBlock .histitem.editable >> nth=0');
    await page.fill('#personHistBlock .pedit .pe-memo', '拒否されるメモ');
    await page.click('#personHistBlock .pedit .pe-ok');
    check('サーバーが history_not_found で拒否 → トーストに案内・端末内も元の値に戻る', await waitFor(function () { return ev(function (b) { return /他の端末で変更された可能性/.test(document.getElementById('toast').textContent) && LF.outbox.length === 0 && LF.recs['M00002'].histories[0].memo === b; }, memoBefore); }, 15000, '拒否後の巻き戻し'), await ev(function () { return document.getElementById('toast').textContent; }));
    mock.st.reject = null;

    /* ===== オフライン: 即反映・復帰後に送信 ===== */
    await openPerson(ID2);
    state.offline = true;
    var nOff = applied('updateHistory').length;
    await page.click('#personHistBlock .histitem.editable >> nth=0');
    await page.fill('#personHistBlock .pedit .pe-memo', 'オフラインで編集');
    await page.click('#personHistBlock .pedit .pe-ok');
    check('オフライン: 編集は即反映され、行列に残る', /オフラインで編集/.test(await ev(function () { return document.getElementById('personHistBlock').textContent; })) && (await ev(function () { return LF.outbox.length; })) === 1 && applied('updateHistory').length === nOff, '');
    state.offline = false;
    await ev(function () { LF.outbox.forEach(function (o) { o.nextTry = 0; }); lfKick_(); });
    await waitEmpty('オフライン復帰後の送信');
    check('オフライン復帰後: サーバーに反映', applied('updateHistory').length === nOff + 1 && mock.st.recs[ID2].histories.some(function (h) { return h.memo === 'オフラインで編集'; }), '');

    check('コンソールエラー・pageerror 0 件', errors.length === 0, J(errors));
    await context.close();

    /* ===== ?mock=1（ブラウザ内モック）でも編集できる ===== */
    var ctx2 = await browser.newContext();
    await C.seedToken(ctx2);
    var p2 = await ctx2.newPage();
    var errs2 = [];
    p2.on('console', function (m) { if (m.type() === 'error') errs2.push(m.text()); });
    p2.on('pageerror', function (e) { errs2.push('pageerror: ' + e.message); });
    await p2.goto(base + '?mock=1');
    await waitFor(function () { return p2.evaluate(function () { return document.querySelectorAll('#eightList .erow').length === 5; }); }, 15000, 'mock 一覧');
    await p2.evaluate(function () { location.hash = '#person/M00001'; });
    await waitFor(function () { return p2.evaluate(function () { return document.querySelector('#personHistBlock .histitem.editable'); }); }, 8000, 'mock 詳細');
    await p2.click('#personExchangeBlock .exdate');
    await p2.fill('#personExchangeBlock .exdate .pe-date', '2026-10-10');
    await p2.click('#personExchangeBlock .exdate .pe-ok');
    await p2.click('#personHistBlock .histitem.editable >> nth=0');
    await p2.fill('#personHistBlock .pedit .pe-memo', 'mockで編集');
    await p2.click('#personHistBlock .pedit .pe-ok');
    await waitFor(function () { return p2.evaluate(function () { return LF.outbox.length === 0; }); }, 10000, 'mock 送信完了');
    var mk = await p2.evaluate(function () { return { ex: document.querySelector('#personExchangeBlock .exdate').textContent, hist: document.getElementById('personHistBlock').textContent, err: LF_ERR_MSG.history_not_found, pill: document.getElementById('syncPill').hidden }; });
    check('?mock=1: 交換日・履歴を編集でき、行列が空になる・コンソールエラー 0 件', /2026\/10\/10/.test(mk.ex) && /mockで編集/.test(mk.hist) && mk.pill && errs2.length === 0 && /他の端末で変更/.test(mk.err), J([mk, errs2]));
    await ctx2.close();
  } catch (e) {
    check('E2E の実行', false, e && e.stack ? e.stack : e);
  } finally {
    await browser.close();
    server.close();
  }
  console.log('check 数: ' + nChecks);
  console.log(fails ? '\nFAILED: ' + fails : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})();
