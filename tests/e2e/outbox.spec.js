// E2E（ヘッドレス Chrome）: 保存＝即時反映＋送信待ち行列（outbox）の検証。実行: node tests/e2e/outbox.spec.js
// GAS_URL への POST は mock_gas.js（合成 4,000 件）に流す。本番には一切通信しない。
'use strict';
var C = require('./e2e_common.js');
var createMock = require('./mock_gas.js').createMock;
var sleep = C.sleep, waitFor = C.waitFor;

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
    var mock = createMock(4000);
    var state = { offline: false, abortWrites: false, delay: 0, served: 0 };
    var context = await browser.newContext();
    await C.seedToken(context);
    await C.routeGas(context, mock, state);
    var page = await context.newPage();
    var errors = [];
    page.on('console', function (m) { if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) errors.push(m.text()); });
    page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });

    var ev = function (fn, arg) { return page.evaluate(fn, arg); };
    var obLen = function () { return ev(function () { return LF.outbox.length; }); };
    var waitEmpty = function (ms, what) { return waitFor(function () { return obLen().then(function (n) { return n === 0; }); }, ms || 20000, what || '行列が空'); };
    var pill = function () { return ev(function () { var p = document.getElementById('syncPill'); return { hidden: p.hidden, text: p.textContent, err: p.classList.contains('err') }; }); };
    var overlayOff = function () { return ev(function () { return document.getElementById('busyOverlay').hidden; }); };
    var appliedCount = function (action) { return mock.st.applied.filter(function (x) { return !action || x.action === action; }).length; };
    var goHome = async function () {
      await ev(function () { location.hash = '#home'; });
      await waitFor(function () { return ev(function () { return !document.getElementById('view-home').hidden && document.querySelectorAll('#eightList .erow').length > 0; }); }, 15000, 'ホーム');
    };
    var openApp = async function () {
      await page.goto(base);
      await waitFor(function () { return ev(function () { return document.querySelectorAll('#eightList .erow').length > 0 && LF.ready; }); }, 30000, '一覧');
      await ev(function () { LF.backoffScale = 0.03; }); // テスト用に再送間隔を短くする（既定値の確認は別途）
    };

    await openApp();
    check('既定の再送間隔 sqBackoffMs: 5s,10s,20s,40s（LF.backoffScale 既定 1）', await ev(function () { return [1, 2, 3, 4].map(sqBackoffMs).join() === '5000,10000,20000,40000'; }), '');
    var scale0 = await ev(function () { return 1; });
    await page.reload(); // LF.backoffScale の既定値を確認するため一度リロード
    await waitFor(function () { return ev(function () { return LF.ready; }); }, 20000, 'ready');
    check('LF.backoffScale の既定値は 1', await ev(function () { return LF.backoffScale === 1; }), '');
    await ev(function () { LF.backoffScale = 0.03; });

    /* ===== (a) 保存操作から画面反映まで 100ms 未満（モック API は 800ms 遅延） ===== */
    state.delay = 800;
    var times = {};
    var measure = async function (name, fn, evalBody) {
      var a0 = appliedCount();
      var r = await ev(evalBody);
      times[name] = r.dt;
      check('(a) ' + name + ': 反映 ' + r.dt.toFixed(1) + 'ms・DOM に結果が出ている・全画面オーバーレイなし', r.ok && !r.overlay, J(r));
      check('(a) ' + name + ': 通信完了前に反映済み（サーバーはまだ未適用）', appliedCount() === a0, appliedCount() + ' vs ' + a0);
      await waitEmpty(15000, name + ' の送信完了');
      check('(a) ' + name + ': その後サーバーにも1回だけ反映される', appliedCount() === a0 + 1, appliedCount() + ' vs ' + a0);
    };
    // 1) 詳細: メモ保存
    await ev(function () { location.hash = '#person/M00020'; });
    await waitFor(function () { return ev(function () { return document.querySelector('#personFormBox .f-memo') && /テスト 太郎20/.test(document.getElementById('personHead').textContent); }); }, 8000, '詳細');
    await measure('詳細のメモ保存', null, function () {
      document.querySelector('#personFormBox .f-memo').value = '速度テストのメモ';
      var t0 = performance.now(); document.getElementById('pSaveBtn').click(); var dt = performance.now() - t0;
      return { dt: dt, ok: document.getElementById('toast').textContent === '保存しました' && LF.recs.M00020.crm.memo === '速度テストのメモ', overlay: !document.getElementById('busyOverlay').hidden };
    });
    // 2) 整理済み切替
    await measure('整理済み切替', null, function () {
      var before = document.getElementById('pOrganizeBtn').textContent;
      var t0 = performance.now(); document.getElementById('pOrganizeBtn').click(); var dt = performance.now() - t0;
      return { dt: dt, ok: document.getElementById('pOrganizeBtn').textContent !== before && /整理済みにしました|未整理に戻しました/.test(document.getElementById('toast').textContent), overlay: !document.getElementById('busyOverlay').hidden };
    });
    // 3) 接触履歴追加
    await ev(function () { document.getElementById('personAddContactBtn').click(); });
    await measure('接触履歴追加', null, function () {
      var box = document.getElementById('personContactFormBox');
      box.querySelector('.cf-event').value = 'E2E接触会';
      var t0 = performance.now(); box.querySelector('.cf-submit').click(); var dt = performance.now() - t0;
      return { dt: dt, ok: /E2E接触会/.test(document.getElementById('personHistBlock').textContent) && document.getElementById('toast').textContent === '接触履歴を追加しました', overlay: !document.getElementById('busyOverlay').hidden };
    });
    // 4) 一覧から削除（選択 → 対象を確認 → 削除）
    await goHome();
    await ev(function () { document.getElementById('eightSelBtn').click(); document.querySelector('#eightList .erow').click(); document.getElementById('eightSelDelete').click(); });
    await ev(function () { document.getElementById('delPreviewBtn').click(); });
    var delId = await ev(function () { return document.querySelector('#eightList .erow.sel').getAttribute('data-id'); });
    await measure('一覧から削除', null, function () {
      var id = document.querySelector('#eightList .erow.sel').getAttribute('data-id');
      var t0 = performance.now(); document.getElementById('delApplyBtn').click(); var dt = performance.now() - t0;
      return { dt: dt, ok: !document.querySelector('#eightList .erow[data-id="' + id + '"]') && /削除しました/.test(document.getElementById('toast').textContent), overlay: !document.getElementById('busyOverlay').hidden };
    });
    check('(a) 削除: 「元に戻す」付きトーストが出る', await ev(function () { return !!document.querySelector('#toast .toastact'); }), '');
    // 5) 一括設定（2段階確認 → 上書き確認 → 適用）
    await ev(function () { location.hash = '#new'; });
    await waitFor(function () { return ev(function () { return document.querySelectorAll('#newList .newrow').length > 3; }); }, 8000, '新着');
    await ev(function () { document.getElementById('onlyUnorgToggle').checked = false; document.getElementById('onlyUnorgToggle').onchange(); });
    await ev(function () { document.getElementById('selectAllTopBtn').click(); document.getElementById('selBulkBtn').click(); });
    await ev(function () { document.getElementById('bkEvent').value = 'E2E一括イベント'; document.getElementById('bkDate').value = '2026-10-02'; });
    var applyBefore = await ev(function () { return document.getElementById('bkApplyBtn').disabled; });
    await ev(function () { document.getElementById('bkPreviewBtn').click(); });
    var prev = await ev(function () { return { text: document.getElementById('bkPreview').textContent, dis: document.getElementById('bkApplyBtn').disabled }; });
    check('(a) 一括設定: 「対象を確認」を押すまで適用は無効・確認後に件数が出て有効になる', applyBefore === true && /件に設定します/.test(prev.text) && prev.dis === false, J([applyBefore, prev]));
    await ev(function () { document.getElementById('bkApplyBtn').click(); });
    var hasConfirm = await ev(function () { return !!document.getElementById('bkYesOverwrite'); });
    check('(a) 一括設定: 上書き対象があれば「上書きする/しない」の確認が出る', hasConfirm, J(prev));
    var bl = mock.st.log.length;
    await measure('一括設定', null, function () {
      var btn = document.getElementById('bkYesOverwrite') || document.getElementById('bkNoOverwrite');
      var t0 = performance.now(); btn.click(); var dt = performance.now() - t0;
      return { dt: dt, ok: !document.getElementById('modalRoot').firstChild && /交換日 更新/.test(document.getElementById('toast').textContent), overlay: !document.getElementById('busyOverlay').hidden };
    });
    var bulkReqs = mock.st.log.slice(bl).filter(function (x) { return x.action === 'bulkContactApply'; });
    check('(a) 一括設定: リクエストは1回・scope:ids・対象 id 配列', bulkReqs.length === 1 && bulkReqs[0].body.scope === 'ids' && bulkReqs[0].body.ids.length > 3, J(bulkReqs.map(function (x) { return [x.body.scope, x.body.ids.length]; })));
    var maxMs = Math.max.apply(null, Object.keys(times).map(function (k) { return times[k]; }));
    console.log('     (a) 反映までの時間: ' + Object.keys(times).map(function (k) { return k + '=' + times[k].toFixed(1) + 'ms'; }).join(' / ') + ' → 最大 ' + maxMs.toFixed(1) + 'ms');
    check('(a) 全操作の最大 ' + maxMs.toFixed(1) + 'ms < 100ms', maxMs < 100, maxMs);
    var pw_ = await ev(function () { return PERF.write; });
    check('PERF.write に同期部分の所要が残る・PERF.outbox を参照できる', pw_ && typeof pw_.ms === 'number' && pw_.action && (await ev(function () { return typeof PERF.outbox === 'number'; })), J(pw_));
    state.delay = 0;

    /* ===== (b) 失敗 → 復旧すると自動で送信され、行列が空になる ===== */
    state.abortWrites = true;
    var applied0 = appliedCount('savePerson');
    await ev(function () { return lfWrite('savePerson', { id: 'M00050', crm: { memo: 'B-自動再送' } }, 'メモを保存: B'); });
    var p1 = await pill();
    check('(b) 失敗中: ピルに「同期中 1」・行列に1件', !p1.hidden && p1.text === '同期中 1' && !p1.err && (await obLen()) === 1, J(p1));
    await waitFor(function () { return ev(function () { return LF.outbox[0] && LF.outbox[0].attempts >= 2; }); }, 10000, 'attempts 増加');
    var o1 = await ev(function () { return { attempts: LF.outbox[0].attempts, err: LF.outbox[0].lastError, opId: LF.outbox[0].opId }; });
    check('(b) 失敗中: attempts が増え lastError が入る', o1.attempts >= 2 && /通信/.test(o1.err), J(o1));
    check('(b) 失敗中も端末内の値は保たれる', (await ev(function () { return LF.recs.M00050.crm.memo; })) === 'B-自動再送', '');
    state.abortWrites = false; // 復旧（以後は何も操作しない）
    await waitEmpty(20000, '自動再送で空');
    var p2 = await pill();
    var sent = mock.st.applied.filter(function (x) { return x.opId === o1.opId; });
    check('(b) 復旧後は何も操作せず自動送信され、行列が空・ピルが消える', p2.hidden === true, J(p2));
    check('(b) サーバー側に変更が1回だけ反映（opId 重複なし）', sent.length === 1 && appliedCount('savePerson') === applied0 + 1 && mock.st.recs.M00050.crm.memo === 'B-自動再送', J([sent.length, appliedCount('savePerson'), applied0]));

    /* ===== (c) リロードしても未送信が残る ===== */
    state.abortWrites = true;
    await ev(function () { return lfWrite('savePerson', { id: 'M00051', crm: { memo: 'C-リロード後も残る' } }, 'メモを保存: C'); });
    var opIdC = await ev(function () { return LF.outbox[0].opId; });
    await waitFor(function () { return ev(function () { return LF.outbox[0].attempts >= 1; }); }, 10000, '1回失敗');
    await page.reload();
    await waitFor(function () { return ev(function () { return LF.ready && document.querySelectorAll('#eightList .erow').length > 0; }); }, 20000, '再起動');
    var afterReload = await ev(function () { return { n: LF.outbox.length, opId: LF.outbox[0] && LF.outbox[0].opId, memo: LF.recs.M00051.crm.memo, pillText: document.getElementById('syncPill').textContent, pillHidden: document.getElementById('syncPill').hidden }; });
    check('(c) リロード後: ピルに件数・行列に同じ opId・端末内の変更も残っている', afterReload.n === 1 && afterReload.opId === opIdC && afterReload.memo === 'C-リロード後も残る' && !afterReload.pillHidden && /1/.test(afterReload.pillText), J(afterReload));
    check('(c) リロード後の一覧に未送信の値が出ている（詳細で確認）', await (async function () {
      await ev(function () { location.hash = '#person/M00051'; });
      await waitFor(function () { return ev(function () { return document.querySelector('#personFormBox .f-memo'); }); }, 5000, '詳細');
      return (await ev(function () { return document.querySelector('#personFormBox .f-memo').value; })) === 'C-リロード後も残る';
    })(), '');
    state.abortWrites = false;
    await page.reload(); // 復旧後の再起動 → 起動時の再送で空になる
    await waitFor(function () { return ev(function () { return LF.ready; }); }, 20000, '再起動2');
    await waitFor(function () { return mock.st.applied.some(function (x) { return x.opId === opIdC; }); }, 15000, '起動時の再送');
    await waitEmpty(15000, '起動時の再送で空');
    check('(c) 復旧後の起動時の再送で行列が空・サーバーに1回だけ反映', mock.st.applied.filter(function (x) { return x.opId === opIdC; }).length === 1 && mock.st.recs.M00051.crm.memo === 'C-リロード後も残る', '');
    await ev(function () { LF.backoffScale = 0.03; });

    /* ===== オフライン保存 → オンライン復帰で自動送信 ===== */
    await goHome();
    state.offline = true; await context.setOffline(true);
    await ev(function () { return lfWrite('savePerson', { id: 'M00052', crm: { memo: 'オフライン保存' } }, 'メモを保存: オフライン'); });
    var p3 = await pill();
    check('オフライン保存: ピル「送信待ち 1」・送信は試みない', p3.text === '送信待ち 1' && (await obLen()) === 1 && (await ev(function () { return LF.outbox[0].attempts; })) === 0, J(p3));
    state.offline = false; await context.setOffline(false);
    await ev(function () { window.dispatchEvent(new Event('online')); });
    await waitEmpty(15000, 'オンライン復帰で送信');
    check('オンライン復帰（online イベント）で自動送信され空になる', mock.st.recs.M00052.crm.memo === 'オフライン保存' && (await pill()).hidden, '');

    /* ===== 5回失敗 → 要確認 → 再試行 / 取り消す ===== */
    mock.st.alwaysFail = true;
    await ev(function () { return lfWrite('savePerson', { id: 'M00053', crm: { memo: '要確認テスト' } }, 'メモを保存: 要確認'); });
    await waitFor(function () { return ev(function () { return LF.outbox[0] && LF.outbox[0].state === 'failed'; }); }, 20000, 'failed');
    var p4 = await pill();
    check('5回失敗: ピル「要確認 1」（err クラス）・トースト', p4.text === '要確認 1' && p4.err && /送信できない変更があります/.test(await ev(function () { return document.getElementById('toast').textContent; })), J(p4));
    var att = await ev(function () { return LF.outbox[0].attempts; });
    await sleep(500);
    check('5回失敗: 自動再送は止まる（attempts が増えない）', (await ev(function () { return LF.outbox[0].attempts; })) === att && att === 5, att);
    await ev(function () { document.getElementById('syncPill').click(); });
    var modal = await ev(function () { return { text: document.getElementById('obList').textContent, retry: !!document.querySelector('#obList button[data-ob="retry"]'), cancel: !!document.querySelector('#obList button[data-ob="cancel"]'), title: document.querySelector('.modaltitle').textContent }; });
    check('未送信モーダル: label・状態「送信できませんでした」・「再試行」「取り消す」', /メモを保存: 要確認/.test(modal.text) && /送信できませんでした/.test(modal.text) && modal.retry && modal.cancel && modal.title === '未送信の変更', J(modal));
    mock.st.alwaysFail = false;
    await ev(function () { document.querySelector('#obList button[data-ob="retry"]').click(); });
    await waitEmpty(15000, '再試行で空');
    check('「再試行」で送信され空になる（モーダルも閉じる）', mock.st.recs.M00053.crm.memo === '要確認テスト' && (await ev(function () { return !document.getElementById('obList'); })), '');
    // 取り消す
    mock.st.alwaysFail = true;
    var serverMemo54 = mock.st.recs.M00054.crm.memo;
    await ev(function () { return lfWrite('savePerson', { id: 'M00054', crm: { memo: '取り消される変更' } }, 'メモを保存: 取消'); });
    await waitFor(function () { return ev(function () { return LF.outbox[0] && LF.outbox[0].state === 'failed'; }); }, 20000, 'failed 2');
    await ev(function () { document.getElementById('syncPill').click(); });
    await ev(function () { document.querySelector('#obList button[data-ob="cancel"]').click(); });
    await waitFor(function () { return ev(function () { return LF.recs.M00054.crm.memo !== '取り消される変更'; }); }, 10000, '取り消しで巻き戻る');
    check('「取り消す」で行列から消え、端末内の値がサーバーの値に戻る', (await obLen()) === 0 && (await ev(function () { return LF.recs.M00054.crm.memo; })) === serverMemo54 && (await pill()).hidden, '');
    mock.st.alwaysFail = false;

    /* ===== サーバー拒否（deleted）→ 行列から消えてトースト・巻き戻し ===== */
    var r60 = mock.st.recs.M00060; r60.deleted = true; mock.st.rev++; r60.rev = mock.st.rev; // 他の端末で削除された
    state.abortWrites = true; // いったん送れない状態にして、端末内には残っている名刺を2回操作する
    await ev(function () { lfWrite('savePerson', { id: 'M00060', crm: { memo: '削除済みへの保存' } }, 'メモを保存: 削除済み'); lfWrite('markOrganized', { id: 'M00060', organized: true }, '整理済み: 削除済み'); });
    check('拒否前提: 同じ名刺への操作が2件並ぶ', (await obLen()) === 2, await obLen());
    state.abortWrites = false;
    await waitEmpty(15000, '拒否で行列が空');
    await waitFor(function () { return ev(function () { return !LF.recs.M00060; }); }, 10000, '端末内から消える');
    var toastTxt = await ev(function () { return document.getElementById('toast').textContent; });
    check('サーバーが拒否(deleted): 行列から消え（後続の同じ名刺の操作も）、トーストが出て、その名刺は一覧から消える', /反映できなかったため元に戻しました（名刺が削除されています）/.test(toastTxt) && (await ev(function () { return eightAllItems.every(function (i) { return i.id !== 'M00060'; }); })), toastTxt);

    /* ===== 同じ名刺への連続操作は順番どおり ===== */
    state.abortWrites = true;
    await ev(function () { lfWrite('savePerson', { id: 'M00061', crm: { memo: 'A' } }, 'A'); lfWrite('savePerson', { id: 'M00061', crm: { memo: 'B' } }, 'B'); });
    var a0 = appliedCount('savePerson');
    state.abortWrites = false;
    await waitEmpty(15000, '順序送信');
    var seq = mock.st.applied.slice(-2).map(function (x) { return x.body.crm.memo; });
    check('メモ A → メモ B が順番どおり送られ、最終的にサーバーが B', J(seq) === '["A","B"]' && mock.st.recs.M00061.crm.memo === 'B', J(seq));
    // 先頭の操作が一時失敗して再送待ちの間、同じ名刺の後続は待ち、無関係な名刺の操作は先に送られる
    await ev(function () { LF.backoffScale = 0.6; }); // 再送待ちを約3秒にする
    mock.st.failNext = 1;
    await ev(function () { lfWrite('savePerson', { id: 'M00062', crm: { memo: 'X1' } }, 'X1'); lfWrite('savePerson', { id: 'M00063', crm: { memo: 'Y1' } }, 'Y1'); lfWrite('savePerson', { id: 'M00062', crm: { memo: 'X2' } }, 'X2'); });
    await waitFor(function () { return mock.st.applied.some(function (x) { return x.body.id === 'M00063'; }); }, 10000, 'Y1 送信');
    await sleep(700);
    var midX = mock.st.applied.filter(function (x) { return x.body.id === 'M00062'; }).length;
    check('先頭(M00062)が再送待ちの間、無関係な名刺(M00063)は先に送られ、M00062 の後続は待つ（この時点で M00062 は未適用）', midX === 0 && (await obLen()) === 2, J([midX, await obLen()]));
    await waitEmpty(20000, '全送信');
    check('名刺ごとの順序が保たれる（M00062: X1→X2）', J(mock.st.applied.filter(function (x) { return x.body.id === 'M00062'; }).map(function (x) { return x.body.crm.memo; })) === '["X1","X2"]' && mock.st.recs.M00062.crm.memo === 'X2' && mock.st.recs.M00063.crm.memo === 'Y1', '');
    await ev(function () { LF.backoffScale = 0.03; });

    /* ===== 未送信の名刺は sync で上書きされない ===== */
    state.abortWrites = true;
    await ev(function () { return lfWrite('savePerson', { id: 'M00070', crm: { memo: '未送信の端末内の値' } }, '未送信'); });
    mock.st.recs.M00070.crm.memo = 'サーバー側の別の値'; mock.st.rev++; mock.st.recs.M00070.rev = mock.st.rev; // 他の端末の変更
    mock.st.recs.M00071.crm.memo = '他端末の変更71'; mock.st.rev++; mock.st.recs.M00071.rev = mock.st.rev;
    await ev(function () { return lfSync(); });
    var keep = await ev(function () { return { m70: LF.recs.M00070.crm.memo, m71: LF.recs.M00071.crm.memo }; });
    check('未送信の名刺は差分 sync が来ても端末内の値を保つ（他の名刺は更新される）', keep.m70 === '未送信の端末内の値' && keep.m71 === '他端末の変更71', J(keep));
    state.abortWrites = false;
    await waitEmpty(15000, '送信');
    await sleep(2500); // 行列が空になった後の sync
    check('送信後は端末内の値がサーバーの確定値になる', mock.st.recs.M00070.crm.memo === '未送信の端末内の値' && (await ev(function () { return LF.recs.M00070.crm.memo; })) === '未送信の端末内の値', mock.st.recs.M00070.crm.memo);

    /* ===== 端末内データが0件の初回経路（ログアウト→再ログイン直後など）でも、全件取得後に未送信を送る ===== */
    state.abortWrites = true;
    await ev(function () { return lfWrite('savePerson', { id: 'M00080', crm: { memo: '再ログイン直後に送る' } }, 'メモを保存: 再ログイン'); });
    var opIdR = await ev(function () { return LF.outbox[0].opId; });
    await waitFor(function () { return ev(function () { return LF.outbox[0].attempts >= 1; }); }, 10000, '1回失敗');
    await ev(function () { return lf2ClearData_(); }); // doLogout 相当: meishi2 の cards / meta を消す（outbox は残る。トークンは残す）
    state.abortWrites = false;
    var syncsBeforeR = mock.st.log.filter(function (x) { return x.action === 'sync'; }).length;
    await page.reload();
    await waitFor(function () { return mock.st.applied.some(function (x) { return x.opId === opIdR; }); }, 20000, '全件取得後の自動送信');
    await waitEmpty(15000, '行列が空');
    var firstSyncR = mock.st.log.filter(function (x) { return x.action === 'sync'; })[syncsBeforeR];
    check('端末内データ0件の起動: 全件取得(full)の後に未送信が自動送信され、行列が空になる（opId 重複なし）', firstSyncR.body.full === true && mock.st.recs.M00080.crm.memo === '再ログイン直後に送る' && mock.st.applied.filter(function (x) { return x.opId === opIdR; }).length === 1, J(firstSyncR && firstSyncR.body));

    check('本番モードの E2E 中にコンソールエラー・ページエラーが無い', errors.length === 0, J(errors));
    await context.close();

    /* ===== ?mock=1 でも保存してエラーが出ない ===== */
    var ctx2 = await browser.newContext();
    await C.seedToken(ctx2);
    var p2 = await ctx2.newPage();
    var errs2 = [];
    p2.on('console', function (m) { if (m.type() === 'error') errs2.push(m.text()); });
    p2.on('pageerror', function (e) { errs2.push('pageerror: ' + e.message); });
    await p2.goto(base + '?mock=1');
    await waitFor(function () { return p2.evaluate(function () { return document.querySelectorAll('#eightList .erow').length === 5; }); }, 15000, 'mock 一覧');
    await p2.evaluate(function () { location.hash = '#person/M00001'; });
    await waitFor(function () { return p2.evaluate(function () { return document.querySelector('#personFormBox .f-memo'); }); }, 5000, 'mock 詳細');
    await p2.evaluate(function () { document.querySelector('#personFormBox .f-memo').value = 'mockのメモ'; document.getElementById('pSaveBtn').click(); });
    await waitFor(function () { return p2.evaluate(function () { return LF.outbox.length === 0; }); }, 10000, 'mock 送信完了');
    check('?mock=1: 保存してもコンソールエラー 0 件・行列が空になる', errs2.length === 0 && (await p2.evaluate(function () { return document.getElementById('syncPill').hidden; })), J(errs2));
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
