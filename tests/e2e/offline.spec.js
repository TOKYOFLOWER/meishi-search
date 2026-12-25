// E2E（ヘッドレス Chrome）: 端末内データを正とする動作の検証。実行: node tests/e2e/offline.spec.js
// ・リポジトリ直下を localhost の空きポートで配信し、GAS_URL への POST は mock_gas.js（合成 4,000 件）に流す。本番には一切通信しない。
// ・ブラウザはインストール済みの Chrome（channel:'chrome'。だめなら 'msedge'）。ブラウザのダウンロードはしない。
'use strict';
var http = require('http');
var fs = require('fs');
var path = require('path');
var chromiumLib = require('playwright-core');
var createMock = require('./mock_gas.js').createMock;
var IMG = require('./mock_gas.js').IMG;

var ROOT = path.join(__dirname, '..', '..');
var TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json' };
var fails = 0, nChecks = 0;
function check(name, ok, detail) { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 400))); }
var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
async function waitFor(fn, ms, what) {
  var t0 = Date.now(), last;
  while (Date.now() - t0 < (ms || 15000)) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(100); }
  throw new Error('timeout: ' + (what || '') + ' ' + (last && last.message ? last.message : ''));
}

function startServer() {
  return new Promise(function (resolve) {
    var srv = http.createServer(function (req, res) {
      var u = decodeURIComponent(req.url.split('?')[0]);
      if (u === '/favicon.ico') { res.writeHead(204); res.end(); return; }
      if (u === '/') u = '/index.html';
      var f = path.join(ROOT, u);
      if (f.indexOf(ROOT) !== 0 || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    });
    srv.listen(0, '127.0.0.1', function () { resolve(srv); });
  });
}

async function launch() {
  var errs = [];
  for (var ch of ['chrome', 'msedge']) {
    try { return await chromiumLib.chromium.launch({ channel: ch, headless: true }); } catch (e) { errs.push(ch + ': ' + String(e.message).split('\n')[0]); }
  }
  throw new Error('Chrome / Edge を起動できません: ' + errs.join(' | '));
}

// GAS_URL への POST を mock に流す。state.offline のときは abort（通信なし）
async function routeGas(context, mock, state) {
  await context.route(/script\.google\.com\/macros\//, async function (route) {
    if (state.offline) { state.aborted++; await route.abort('internetdisconnected'); return; }
    var body = JSON.parse(route.request().postData() || '{}');
    var out = mock.handle(body);
    state.served++;
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(out) });
  });
}
function seedToken(context) {
  return context.addInitScript(function () {
    try { if (!localStorage.getItem('e2eSeeded')) { localStorage.setItem('e2eSeeded', '1'); localStorage.setItem('msToken', 'e2e-token'); } } catch (e) {}
  });
}

(async function main() {
  var server = await startServer();
  var base = 'http://127.0.0.1:' + server.address().port + '/';
  var browser;
  try { browser = await launch(); } catch (e) { console.log('NG  ブラウザ起動: ' + e.message); console.log('\nFAILED(未実行): ' + e.message); process.exit(1); }
  console.log('browser: ' + browser.version());
  try {
    var mock = createMock(4000);
    var state = { offline: false, served: 0, aborted: 0 };
    var context = await browser.newContext();
    await seedToken(context);
    await routeGas(context, mock, state);
    var page = await context.newPage();
    var consoleErrors = [];
    page.on('console', function (m) { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('pageerror', function (e) { consoleErrors.push('pageerror: ' + e.message); });
    var syncReqs = function () { return mock.st.log.filter(function (x) { return x.action === 'sync'; }); };

    /* ---- 1. 初回起動: full sync → 一覧表示 ---- */
    await page.goto(base);
    await waitFor(function () { return page.evaluate(function () { return document.querySelectorAll('#eightList .erow').length; }); }, 30000, '一覧');
    var rows = await page.evaluate(function () { return document.querySelectorAll('#eightList .erow').length; });
    check('初回: 一覧が表示される（.erow は 100 件前後で 4,000 件は出ていない。月見出しを除く）', rows >= 90 && rows <= 200, rows);
    var first = syncReqs()[0];
    check('初回: sync は {full:true, cv:2} の1回目', first && first.body.full === true && first.body.cv === 2 && first.body.token === 'e2e-token', JSON.stringify(first && first.body).slice(0, 100));
    check('初回: 起動時に bootstrap / listLite / listDelta / stats / newCards を呼ばない', !mock.st.log.some(function (x) { return ['bootstrap', 'listLite', 'listDelta', 'stats', 'newCards', 'tags', 'eventNames'].indexOf(x.action) >= 0; }), mock.st.log.map(function (x) { return x.action; }).join());
    var info = await page.evaluate(function () { return { n: Object.keys(LF.recs).length, rev: LF.rev, perf: PERF.sync, boot: PERF.bootMs, total: document.getElementById('total').textContent, entries: [].map.call(document.querySelectorAll('.entry b'), function (b) { return b.textContent; }) }; });
    check('初回: 端末内に 4,000 件・rev=0・PERF.sync を記録・件数表示', info.n === 4000 && info.rev === 0 && info.perf && info.perf.full === true && info.perf.items === 4000 && /4,000/.test(info.total), JSON.stringify(info));
    check('初回: 上部カード(新着/未整理/要フォロー)が端末内の集計で埋まる', info.entries.every(function (t) { return /^\d+$/.test(t); }), info.entries.join());
    // IndexedDB に保存されるのを待つ
    await waitFor(function () { return page.evaluate(function () { return new Promise(function (resolve) { var rq = indexedDB.open('meishi2'); rq.onsuccess = function () { var db = rq.result; var tx = db.transaction(['cards', 'meta'], 'readonly'); var c = tx.objectStore('cards').count(), m = tx.objectStore('meta').get('sync'); tx.oncomplete = function () { db.close(); resolve(c.result === 4000 && m.result && m.result.rev === 0); }; }; rq.onerror = function () { resolve(false); }; }); }); }, 15000, 'IndexedDB 保存');
    check('初回: IndexedDB meishi2 に cards 4,000 件と meta(rev) が保存される', true, '');
    var stores = await page.evaluate(function () { return new Promise(function (resolve) { var rq = indexedDB.open('meishi2'); rq.onsuccess = function () { var n = [].slice.call(rq.result.objectStoreNames); rq.result.close(); resolve(n); }; }); });
    check('meishi2 のストア: cards / meta / outbox', ['cards', 'meta', 'outbox'].every(function (s) { return stores.indexOf(s) >= 0; }), stores.join());
    var oldStores = await page.evaluate(function () { return new Promise(function (resolve) { var rq = indexedDB.open('meishi'); rq.onsuccess = function () { var n = [].slice.call(rq.result.objectStoreNames), v = rq.result.version; rq.result.close(); resolve({ n: n, v: v }); }; rq.onerror = function () { resolve(null); }; }); });
    check('旧 DB meishi(v3) の list / thumbs / scanQueue は従来どおり残る（変更なし）', oldStores && oldStores.v === 3 && ['list', 'thumbs', 'scanQueue'].every(function (s) { return oldStores.n.indexOf(s) >= 0; }), J(oldStores));

    /* ---- 2. Service Worker ---- */
    await page.evaluate(function () { return navigator.serviceWorker.ready.then(function () { return true; }); });
    await waitFor(function () { return page.evaluate(function () { return !!navigator.serviceWorker.controller; }); }, 15000, 'SW が制御');
    var cached = await page.evaluate(function () { return caches.keys().then(function (ks) { return Promise.all(ks.map(function (k) { return caches.open(k).then(function (c) { return c.keys().then(function (rs) { return { k: k, urls: rs.map(function (r) { return new URL(r.url).pathname; }) }; }); }); })); }); });
    check('SW: meishi-shell-v5 に ./ index.html lf-core.js atena-core.js vendor/jsQR.js だけが入る（個人データ・GAS 応答は入らない）', cached.length === 1 && cached[0].k === 'meishi-shell-v5' && cached[0].urls.slice().sort().join() === '/,/atena-core.js,/index.html,/lf-core.js,/vendor/jsQR.js', J(cached));

    /* ---- 3. オフライン: リロードしても動く ---- */
    var servedBefore = state.served, logBefore = mock.st.log.length;
    state.offline = true; await context.setOffline(true);
    await page.reload();
    await waitFor(function () { return page.evaluate(function () { return document.querySelectorAll('#eightList .erow').length; }); }, 20000, 'オフライン一覧');
    var offRows = await page.evaluate(function () { return document.querySelectorAll('#eightList .erow').length; });
    check('オフライン+リロード: 一覧が表示される', offRows >= 90 && offRows <= 200, offRows);
    var offState = await page.evaluate(function () { return { n: Object.keys(LF.recs).length, boot: PERF.bootMs }; });
    check('オフライン: 端末内データ 4,000 件から起動（PERF.bootMs=' + offState.boot + 'ms）', offState.n === 4000 && typeof offState.boot === 'number', J(offState));
    // 検索バー
    await page.fill('#eightSearch', 'テスト 太郎1234');
    await waitFor(function () { return page.evaluate(function () { return document.getElementById('eightCount').textContent === '1件'; }); }, 5000, '検索結果1件');
    var ps = await page.evaluate(function () { return PERF.search; });
    check('オフライン: 検索バーで絞り込める（「テスト 太郎1234」→1件）・PERF.search=' + (ps && ps.ms) + 'ms < 50ms', ps && ps.hits === 1 && ps.ms < 50, J(ps));
    await page.fill('#eightSearch', '090');
    await waitFor(function () { return page.evaluate(function () { return /件$/.test(document.getElementById('eightCount').textContent) && PERF.search.hits > 10; }); }, 5000, '電話検索');
    check('オフライン: 電話番号の途中でも絞り込める', true, '');
    await page.fill('#eightSearch', 'たむさん');
    await waitFor(function () { return page.evaluate(function () { return PERF.search.hits > 5; }); }, 5000, 'ニックネーム検索');
    check('オフライン: ニックネームで絞り込める', true, '');
    // atena-core.js もオフラインで読め、#atena 画面が開く
    await page.evaluate(function () { location.hash = '#atena'; });
    await waitFor(function () { return page.evaluate(function () { return typeof AtenaCore === 'object' && !document.getElementById('view-atena').hidden; }); }, 5000, 'オフライン #atena');
    check('オフライン: atena-core.js が読め #atena（年賀状 宛名CSV）が開く', true, '');
    await page.evaluate(function () { location.hash = '#home'; });
    await page.fill('#eightSearch', '会話メモ8');
    await sleep(400);
    var before = await page.evaluate(function () { return document.getElementById('eightCount').textContent; });
    await page.click('#eightMemoBtn');
    await waitFor(function () { return page.evaluate(function () { return /メモ・履歴の一致/.test(document.getElementById('eightMemoNote').textContent); }); }, 5000, 'メモ検索');
    var memoCount = await page.evaluate(function () { return document.getElementById('eightCount').textContent; });
    check('オフライン: 「メモ・履歴も検索」が動く（' + before + ' → ' + memoCount + '）', /件$/.test(memoCount) && memoCount !== '0件', before + ' → ' + memoCount);
    await page.fill('#eightSearch', '');
    await sleep(300);
    // 詳細
    await page.evaluate(function () { location.hash = '#person/M00008'; });
    await waitFor(function () { return page.evaluate(function () { return /テスト 太郎8/.test(document.getElementById('personHead').textContent) && document.querySelector('#personFormBox .f-memo'); }); }, 5000, '詳細');
    var det = await page.evaluate(function () { return { head: document.getElementById('personHead').textContent, info: document.getElementById('personInfo').textContent, hist: document.getElementById('personHistBlock').textContent, memo: document.querySelector('#personFormBox .f-memo').value }; });
    check('オフライン: 詳細に 氏名・会社・電話・履歴・メモ が表示される', /テスト 太郎8/.test(det.head) && /合成商事8/.test(det.info) && /電話03-/.test(det.info.replace(/\s/g, '')) && /守成|異業種|展示会/.test(det.hist) && /メモ本文8/.test(det.memo), J(det).slice(0, 300));
    // 詳細検索
    await page.evaluate(function () { location.hash = '#home'; });
    await page.fill('#kw', '合成商事8');
    await page.click('#goBtn');
    await waitFor(function () { return page.evaluate(function () { return document.querySelectorAll('#list .card').length > 0; }); }, 5000, '詳細検索');
    var ds = await page.evaluate(function () { return { meta: document.getElementById('metaEl').textContent, cards: document.querySelectorAll('#list .card').length }; });
    check('オフライン: 詳細検索が動く（' + ds.meta + '）', ds.cards > 0 && /件/.test(ds.meta), J(ds));
    // 新着
    await page.evaluate(function () { location.hash = '#new'; });
    await waitFor(function () { return page.evaluate(function () { return document.querySelectorAll('#newList .newrow').length > 0; }); }, 5000, '新着');
    check('オフライン: 新着名刺が端末内から表示される', true, '');
    check('オフライン中: GAS への成功した通信が 0 件', state.served === servedBefore && mock.st.log.length === logBefore, J([state.served, servedBefore, mock.st.log.length, logBefore]));

    /* ---- 4. オンライン復帰: 差分 sync ---- */
    state.offline = false; await context.setOffline(false);
    var syncsBefore = syncReqs().length;
    await page.goto(base);
    await waitFor(function () { return syncReqs().length > syncsBefore; }, 15000, '差分 sync');
    var diffReq = syncReqs()[syncsBefore];
    check('2回目の起動: sync は {rev: N} の差分要求（full ではない）', diffReq.body.rev === 0 && diffReq.body.full === undefined && diffReq.body.cv === 2, J(diffReq.body));
    await waitFor(function () { return page.evaluate(function () { return document.querySelectorAll('#eightList .erow').length; }); }, 15000, '一覧');
    await sleep(500);
    var after = await page.evaluate(function () { return { rows: document.querySelectorAll('#eightList .erow').length, n: Object.keys(LF.recs).length, ps: PERF.sync }; });
    check('変更なし応答: 一覧はそのまま（4,000 件のまま）', after.n === 4000 && after.rows >= 90 && after.rows <= 200, J(after));

    /* ---- 5. 保存: 即時反映→裏で送信→差分で整合 ---- */
    var servedW = mock.st.log.length;
    var t0 = Date.now();
    var ok = await page.evaluate(function () { return lfWrite('savePerson', { id: 'M00008', crm: { memo: 'E2E更新メモ' } }, 'e2e'); });
    var local = await page.evaluate(function () { return LF.recs.M00008.crm.memo; });
    check('lfWrite: 端末内へ即時反映（送信完了を待たない）', ok === true && local === 'E2E更新メモ' && Date.now() - t0 < 1000, J([ok, local]));
    await waitFor(function () { return mock.st.log.slice(servedW).some(function (x) { return x.action === 'savePerson'; }); }, 10000, '送信');
    var sp = mock.st.log.slice(servedW).filter(function (x) { return x.action === 'savePerson'; })[0];
    check('lfWrite: opId つきで1回だけ送信（silent・オーバーレイなし）', /^[0-9a-f-]{36}$/.test(sp.body.opId) && mock.st.log.slice(servedW).filter(function (x) { return x.action === 'savePerson'; }).length === 1, J(sp.body).slice(0, 200));
    await waitFor(function () { return mock.st.log.slice(servedW).filter(function (x) { return x.action === 'sync'; }).length > 0; }, 10000, '送信後の差分 sync');
    var syncAfter = mock.st.log.slice(servedW).filter(function (x) { return x.action === 'sync'; })[0];
    check('lfWrite: 送信成功の約1.5秒後に差分 sync（rev つき）', typeof syncAfter.body.rev === 'number' && syncAfter.body.full === undefined, J(syncAfter.body));
    var overlayHidden = await page.evaluate(function () { return document.getElementById('busyOverlay').hidden; });
    check('保存中の全画面オーバーレイは出ない', overlayHidden === true, overlayHidden);
    await sleep(500);
    check('サーバー側にも反映され、端末内と一致', mock.st.recs.M00008.crm.memo === 'E2E更新メモ' && (await page.evaluate(function () { return LF.recs.M00008.crm.memo; })) === 'E2E更新メモ', mock.st.recs.M00008.crm.memo);
    // 失敗しても端末内の値は残り、送信待ち行列に載って自動再送される（元に戻すのはサーバーが拒否したときだけ）
    mock.st.failWrites = true;
    await page.evaluate(function () { LF.backoffScale = 0.02; return lfWrite('savePerson', { id: 'M00008', crm: { memo: '失敗するメモ' } }, 'e2e-fail'); });
    check('送信が失敗しても端末内の値は即時反映のまま残り、行列に載る', (await page.evaluate(function () { return LF.recs.M00008.crm.memo + '|' + LF.outbox.length; })) === '失敗するメモ|1', '');
    await waitFor(function () { return page.evaluate(function () { return LF.outbox.length === 1 && LF.outbox[0].attempts >= 1; }); }, 10000, '再送待ち');
    mock.st.failWrites = false;
    await waitFor(function () { return page.evaluate(function () { return LF.outbox.length === 0; }); }, 10000, '自動再送で空');
    check('復旧すると自動再送されサーバーにも反映される', mock.st.recs.M00008.crm.memo === '失敗するメモ', mock.st.recs.M00008.crm.memo);
    // 削除 → 元に戻す
    await page.evaluate(function () { location.hash = '#home'; });
    await page.evaluate(function () { return lfWrite('deleteCards', { ids: ['M00009'] }, 'del'); });
    check('削除: 一覧（端末内）から即時に消える', await page.evaluate(function () { return lfLive().every(function (r) { return r.id !== 'M00009'; }) && eightAllItems.every(function (i) { return i.id !== 'M00009'; }); }), '');
    await waitFor(function () { return mock.st.recs.M00009.deleted === true; }, 10000, '削除送信');
    await page.evaluate(function () { return lfWrite('restoreCards', { ids: ['M00009'] }, 'undo'); });
    await waitFor(function () { return mock.st.recs.M00009.deleted === false; }, 10000, '復元送信');
    check('元に戻す: 端末内・サーバーとも復元される', await page.evaluate(function () { return lfLive().some(function (r) { return r.id === 'M00009'; }); }), '');
    // 一括: 1回のリクエスト・scope ids
    var bl = mock.st.log.length;
    await page.evaluate(function () { return lfWrite('bulkContactApply', { scope: 'ids', ids: ['M00011', 'M00012', 'M00013'], date: '2026-10-01', eventName: 'E2E一括', overwrite: false, markOrganized: true }, 'bulk'); });
    await waitFor(function () { return mock.st.log.slice(bl).some(function (x) { return x.action === 'bulkContactApply'; }); }, 10000, '一括送信');
    var bulkReqs = mock.st.log.slice(bl).filter(function (x) { return x.action === 'bulkContactApply'; });
    check('一括設定: 1回のリクエスト・scope:ids と id 配列', bulkReqs.length === 1 && bulkReqs[0].body.scope === 'ids' && bulkReqs[0].body.ids.length === 3, J(bulkReqs.map(function (x) { return x.body; })).slice(0, 200));
    // ニックネーム（オフラインでも編集可: 送信は失敗しても端末内には残り、オンライン復帰で…は STEP4）
    // バリデーション
    var bad = await page.evaluate(function () { return [lfWrite('savePerson', { id: 'M00008', crm: { nextActionDate: 'zzz' } }, 'x'), lfWrite('snsSave', { id: 'M00008', platform: 'facebook', url: 'http://x' }, 'x'), lfWrite('updateNickname', { contactId: 'M00008', nickname: new Array(60).join('あ') }, 'x')]; });
    check('lfWrite: バリデーションNGは false（送信しない）', bad.every(function (v) { return v === false; }), J(bad));

    // 描き直しでスクロール位置が飛ばない
    await page.evaluate(function () { location.hash = '#home'; });
    await sleep(300);
    await page.evaluate(function () { window.scrollTo(0, document.body.scrollHeight); });
    await sleep(600);
    await page.evaluate(function () { window.scrollTo(0, document.body.scrollHeight); });
    await sleep(600);
    var s0 = await page.evaluate(function () { return { y: window.scrollY, n: eightRenderedCount }; });
    await page.evaluate(function () { return lfWrite('markOrganized', { id: 'M00014', organized: true }, 'scroll'); });
    await sleep(400);
    var s1 = await page.evaluate(function () { return { y: window.scrollY, n: eightRenderedCount }; });
    check('保存後の描き直しでスクロール位置・描画件数が保たれる（' + s0.y + '→' + s1.y + ' / ' + s0.n + '→' + s1.n + '）', s0.y > 1000 && Math.abs(s1.y - s0.y) < 5 && s1.n >= s0.n, J([s0, s1]));

    /* ---- 6. 失効（REVOKED） ---- */
    mock.st.revoked = true;
    await page.evaluate(function () { lfSync(); });
    await waitFor(function () { return page.evaluate(function () { return document.getElementById('login').style.display !== 'none' && !localStorage.getItem('msToken'); }); }, 20000, 'ログイン画面');
    var wiped = await page.evaluate(function () { return indexedDB.databases().then(function (dbs) { return caches.keys().then(function (ks) { return { dbs: dbs.map(function (d) { return d.name; }), caches: ks, ls: Object.keys(localStorage) }; }); }); });
    check('REVOKED: meishi2・meishi が消え、localStorage のトークンも消えてログイン画面に戻る（キャッシュは全削除後に SW がアプリ本体だけ入れ直す）', wiped.dbs.indexOf('meishi2') < 0 && wiped.dbs.indexOf('meishi') < 0 && wiped.caches.every(function (k) { return k === 'meishi-shell-v5'; }) && wiped.ls.filter(function (k) { return k === 'msToken' || k.indexOf('ms') === 0; }).length === 0, J(wiped));
    await context.close();

    /* ---- 7. ?mock=1 でエラーなく動く ---- */
    var ctx2 = await browser.newContext();
    await seedToken(ctx2);
    var p2 = await ctx2.newPage();
    var errs2 = [];
    p2.on('console', function (m) { if (m.type() === 'error') errs2.push(m.text()); });
    p2.on('pageerror', function (e) { errs2.push('pageerror: ' + e.message); });
    await p2.goto(base + '?mock=1');
    await waitFor(function () { return p2.evaluate(function () { return document.querySelectorAll('#eightList .erow').length === 5; }); }, 15000, 'mock 一覧5件');
    var m1 = await p2.evaluate(function () { return document.querySelectorAll('#eightList .erow').length; });
    // 詳細・保存・削除も通す
    await p2.evaluate(function () { location.hash = '#person/M00001'; });
    await waitFor(function () { return p2.evaluate(function () { return /田中太郎/.test(document.getElementById('personHead').textContent); }); }, 5000, 'mock 詳細');
    await p2.evaluate(function () { return lfWrite('savePerson', { id: 'M00001', crm: { memo: 'mock保存' } }, 'm'); });
    await p2.evaluate(function () { location.hash = '#home'; });
    await p2.evaluate(function () { return lfWrite('deleteCards', { ids: ['M00002'] }, 'm'); });
    await waitFor(function () { return p2.evaluate(function () { return document.querySelectorAll('#eightList .erow').length === 4; }); }, 5000, 'mock 削除');
    await sleep(2500); // 送信後の sync まで待つ
    var m2 = await p2.evaluate(function () { return document.querySelectorAll('#eightList .erow').length; });
    check('?mock=1: コンソールエラー 0 件で一覧 5 件 → 保存・削除後 4 件（sync 後も同じ）', m1 === 5 && m2 === 4 && errs2.length === 0, J({ m1: m1, m2: m2, errs: errs2 }));
    await ctx2.close();
    var ce = consoleErrors.filter(function (e) { return !/net::ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(e); });
    check('本番モードの E2E 中、想定外のコンソールエラー/ページエラーが無い', ce.length === 0, J(ce));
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
function J(x) { return JSON.stringify(x); }
