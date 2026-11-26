// E2E（ヘッドレス Chrome）: 名刺画像は端末に保存せず、サムネ → 軽量版(lite) → 拡大時だけ原寸(full)で取得する。
// 実行: node tests/e2e/images.spec.js
// mock_gas.js の cardImage は size ごとに先頭 6 バイトで識別できる合成データ（thumb 5KB < lite 60KB < full 200KB）を返す。
// ※ lite が full の 1/3 以下になるかは、実 Drive では GAS エディタの testLocalFirst()（liteRatio / liteOk）で別途確認する。
'use strict';
var C = require('./e2e_common.js');
var M = require('./mock_gas.js');
var sleep = C.sleep, waitFor = C.waitFor;

var fails = 0, nChecks = 0;
function check(name, ok, detail) { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 500))); }
function J(x) { return JSON.stringify(x); }
var b64p = function (tag) { return Buffer.from(tag).toString('base64').slice(0, 8); };
var P = { thumb: b64p('THUMB:'), lite: b64p('LITE::'), full: b64p('FULL::') };

(async function main() {
  var server = await C.startServer();
  var base = 'http://127.0.0.1:' + server.address().port + '/';
  var browser;
  try { browser = await C.launch(); } catch (e) { console.log('NG  ブラウザ起動: ' + e.message); console.log('\nFAILED(未実行)'); process.exit(1); }
  console.log('browser: ' + browser.version());
  try {
    var mock = M.createMock(4000);
    var state = { offline: false, imageDelay: 500, served: 0 };
    var context = await browser.newContext();
    await C.seedToken(context);
    await C.routeGas(context, mock, state);
    var page = await context.newPage();
    var errors = [];
    page.on('console', function (m) { if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) errors.push(m.text()); });
    page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });
    var ev = function (fn, arg) { return page.evaluate(fn, arg); };
    var imgReqs = function (from) { return mock.st.log.slice(from || 0).filter(function (x) { return x.action === 'cardImage'; }).map(function (x) { return x.body.contactId + '/' + x.body.side + '/' + x.body.size; }); };
    var imgSrcKind = function () { return ev(function (P) { var i = document.querySelector('#personImageBox img'); if (!i) return ''; var d = i.getAttribute('src') || ''; var b = d.split('base64,')[1] || ''; return b.slice(0, 8) === P.thumb ? 'thumb' : (b.slice(0, 8) === P.lite ? 'lite' : (b.slice(0, 8) === P.full ? 'full' : 'other')); }, P); };
    var openPerson = async function (id) { await ev(function (id) { location.hash = '#person/' + id; }, id); await waitFor(function () { return ev(function (id) { return document.getElementById('personHead').textContent.length > 0 && CURRENT_PERSON_ID === id && document.querySelector('#personInfo .row'); }, id); }, 8000, '詳細 ' + id); };
    var openApp = async function () {
      await page.goto(base);
      await waitFor(function () { return ev(function () { return LF.ready && document.querySelectorAll('#eightList .erow').length > 0; }); }, 30000, '一覧');
    };

    await openApp();

    /* ---- 画像ありの詳細: 文字 → サムネ → lite（→ 裏 lite を先読み）。full は呼ばない ---- */
    var mark = mock.st.log.length;
    await ev(function () { location.hash = '#person/M00006'; });
    await waitFor(function () { return ev(function () { return /テスト 太郎6/.test(document.getElementById('personHead').textContent) && /合成商事6/.test(document.getElementById('personInfo').textContent); }); }, 8000, '文字情報');
    var early = await ev(function () { return { img: !!document.querySelector('#personImageBox img'), reqDone: 0 }; });
    check('詳細: 文字情報（氏名・会社）が画像の応答（500ms遅延）より先に表示される', early.img === false, J(early));
    await waitFor(function () { return imgSrcKind().then(function (k) { return k === 'thumb'; }); }, 8000, 'サムネ表示');
    check('詳細: まずサムネが表示される', true, '');
    await waitFor(function () { return imgSrcKind().then(function (k) { return k === 'lite'; }); }, 8000, 'lite 表示');
    check('詳細: 表示中の画像がサムネ → 軽量版(lite)に差し替わる', true, '');
    await waitFor(function () { return imgReqs(mark).length >= 3; }, 8000, '裏の先読み');
    var order = imgReqs(mark);
    check('リクエスト順: front/thumb → front/lite → back/lite（full は呼ばれない）', J(order) === J(['M00006/front/thumb', 'M00006/front/lite', 'M00006/back/lite']), J(order));
    var pf = await ev(function () { return PERF.image; });
    check('PERF.image に ms・種別・KB が残る', pf && typeof pf.ms === 'number' && ['thumb', 'lite', 'full'].indexOf(pf.size) >= 0 && pf.kb > 0, J(pf));
    check('画像取得で全画面オーバーレイは出ない', await ev(function () { return document.getElementById('busyOverlay').hidden; }), '');
    // 裏チップ: 先読み済みなので追加リクエストなし
    var n0 = imgReqs().length;
    await ev(function () { document.querySelector('#personImageBox .chip[data-side="back"]').click(); });
    await sleep(200);
    var backShown = await ev(function (P) { var i = document.querySelector('#personImageBox img'); var b = ((i && i.getAttribute('src')) || '').split('base64,')[1] || ''; return b.slice(0, 8) === P.lite && atob(b.slice(0, 80)).indexOf(':back:') >= 0; }, P);
    check('「裏」を押すと先読み済みの裏 lite が表示される（追加リクエストなし）', backShown && imgReqs().length === n0, J([backShown, imgReqs().length, n0]));
    await ev(function () { document.querySelector('#personImageBox .chip[data-side="front"]').click(); });

    /* ---- 拡大して初めて full ---- */
    var m2 = mock.st.log.length;
    check('拡大前: full は一度も呼ばれていない', !mock.st.log.some(function (x) { return x.action === 'cardImage' && x.body.size === 'full'; }), '');
    await ev(function () { document.querySelector('#personImageBox .cardimg-thumb').click(); });
    await waitFor(function () { return ev(function (P) { var i = document.getElementById('imgViewImg'); return i && (i.getAttribute('src').split('base64,')[1] || '').slice(0, 8) === P.lite; }, P); }, 5000, '拡大: lite を先に表示');
    check('拡大: 手元の lite を先に表示する', true, '');
    await waitFor(function () { return ev(function (P) { var i = document.getElementById('imgViewImg'); return i && (i.getAttribute('src').split('base64,')[1] || '').slice(0, 8) === P.full; }, P); }, 8000, '拡大: full に差し替え');
    check('拡大: 原寸(full)が届いたら差し替わる・front/full のリクエストは1回', J(imgReqs(m2)) === J(['M00006/front/full']), J(imgReqs(m2)));
    await ev(function () { document.getElementById('imgViewClose').click(); });
    // ユーザーが操作を始めていたら full で差し替えない
    var mTouch = mock.st.log.length;
    await ev(function () { return Promise.resolve(); });
    await ev(function () { document.querySelector('#personImageBox .cardimg-thumb').click(); });
    await waitFor(function () { return ev(function () { return !!document.getElementById('imgViewImg'); }); }, 5000, '再拡大');
    check('再拡大: full は LRU にあるので追加リクエストなし', imgReqs(mTouch).length === 0, J(imgReqs(mTouch)));
    await ev(function () { document.getElementById('imgViewClose').click(); });

    /* ---- 画像なし（img=0）は cardImage を呼ばない ---- */
    var m3 = mock.st.log.length;
    await openPerson('M00001');
    await sleep(900);
    check('画像なしの人物（img=0）: 枠を出さず cardImage は1回も呼ばれない', imgReqs(m3).length === 0 && (await ev(function () { return document.getElementById('personImageBox').innerHTML === ''; })), J(imgReqs(m3)));

    /* ---- 12人分 → メモリ保持は 10 枚以下 ---- */
    state.imageDelay = 0;
    for (var k = 1; k <= 12; k++) {
      var pid = 'M' + ('00000' + (k * 3)).slice(-5);
      await openPerson(pid);
      await waitFor(function () { return imgSrcKind().then(function (x) { return x === 'lite'; }); }, 8000, pid + ' lite');
    }
    var held = await ev(function () { return { img: IMG_LRU.keys.length, thumb: THUMB_LRU.keys.length, keys: IMG_LRU.keys.slice() }; });
    check('12人分の詳細を開いた後、メモリの lite/full 保持数が 10 以下（' + held.img + '枚）・サムネは 30 以下（' + held.thumb + '枚）', held.img <= 10 && held.img > 0 && held.thumb <= 30, J(held));
    check('古いものから捨てられる（最初に見た人の lite は残っていない）', held.keys.indexOf('M00003|front|lite') < 0 && held.keys.indexOf('M00036|front|lite') >= 0, J(held.keys));
    var ratio = M.fakeImage('lite', 'M00003', 'front').length / M.fakeImage('full', 'M00003', 'front').length;
    check('合成データの確認: lite の応答サイズは full の 1/3 以下（' + ratio.toFixed(2) + '）・thumb < lite < full', ratio <= 1 / 3 && M.fakeImage('thumb', 'a', 'front').length < M.fakeImage('lite', 'a', 'front').length, ratio);

    /* ---- 端末のどこにも保存されない ---- */
    // 合成データの実際の応答（先頭 6 バイト + id 以降）を、保存先を走査して探す
    var needles = [P.lite, P.full, M.fakeImage('lite', 'M00036', 'front').slice(0, 48), M.fakeImage('full', 'M00006', 'front').slice(0, 48)];
    var found = await ev(async function (needles) {
      var hits = [];
      var scan = function (where, text) { needles.forEach(function (n) { if (text.indexOf(n) >= 0) hits.push(where + ' <- ' + n.slice(0, 12)); }); };
      var dbs = await indexedDB.databases();
      var names = dbs.map(function (d) { return d.name; });
      for (var i = 0; i < names.length; i++) {
        var db = await new Promise(function (res, rej) { var rq = indexedDB.open(names[i]); rq.onsuccess = function () { res(rq.result); }; rq.onerror = function () { rej(rq.error); }; });
        var stores = [].slice.call(db.objectStoreNames);
        for (var j = 0; j < stores.length; j++) {
          var all = await new Promise(function (res) { var tx = db.transaction(stores[j], 'readonly'); var rq = tx.objectStore(stores[j]).getAll(); rq.onsuccess = function () { res(rq.result); }; rq.onerror = function () { res([]); }; });
          scan('IDB ' + names[i] + '/' + stores[j] + '(' + all.length + ')', JSON.stringify(all));
        }
        db.close();
      }
      var cks = await caches.keys();
      for (var c = 0; c < cks.length; c++) {
        var cache = await caches.open(cks[c]);
        var reqs = await cache.keys();
        for (var r = 0; r < reqs.length; r++) { var resp = await cache.match(reqs[r]); scan('Cache ' + cks[c] + ' ' + new URL(reqs[r].url).pathname, await resp.text()); }
      }
      scan('localStorage', JSON.stringify(localStorage)); scan('sessionStorage', JSON.stringify(sessionStorage));
      return { hits: hits, dbs: names };
    }, needles);
    check('IndexedDB（meishi2 / meishi の全ストア）・Cache Storage・localStorage・sessionStorage のどこにも lite / full の画像データが無い（走査 DB: ' + found.dbs.join(',') + '）', found.hits.length === 0 && found.dbs.indexOf('meishi2') >= 0, J(found));

    /* ---- リロード後は lite を取り直す ---- */
    var m4 = mock.st.log.length;
    await page.reload();
    await waitFor(function () { return ev(function () { return LF.ready; }); }, 20000, '再起動');
    await openPerson('M00006');
    await waitFor(function () { return imgSrcKind().then(function (x) { return x === 'lite'; }); }, 8000, 'リロード後の lite');
    check('リロード後、同じ詳細を開くと lite を取り直す（永続化されていない）', imgReqs(m4).indexOf('M00006/front/lite') >= 0, J(imgReqs(m4)));

    /* ---- オフラインでは cardImage を呼ばない ---- */
    var m5 = mock.st.log.length, ab0 = state.aborted || 0;
    state.offline = true; await context.setOffline(true);
    await openPerson('M00039');
    await sleep(800);
    var offDom = await ev(function () { return { img: !!document.querySelector('#personImageBox img'), html: document.getElementById('personImageBox').innerHTML.slice(0, 80), err: /エラー|失敗/.test(document.getElementById('personImageBox').textContent) }; });
    check('オフライン: cardImage を呼ばず（通信の試行もなし）、エラー表示もしない', imgReqs(m5).length === 0 && (state.aborted || 0) === ab0 && !offDom.err, J([imgReqs(m5), state.aborted, offDom]));
    // 旧 DB の thumbs に一覧サムネがあれば、オフラインでもそれを表示する
    await ev(function () { return new Promise(function (res) { var rq = indexedDB.open('meishi', 3); rq.onsuccess = function () { var tx = rq.result.transaction('thumbs', 'readwrite'); tx.objectStore('thumbs').put('QUJD', 'T42'); tx.oncomplete = function () { rq.result.close(); res(); }; }; }); });
    await openPerson('M00042');
    await waitFor(function () { return ev(function () { var i = document.querySelector('#personImageBox img'); return i && (i.getAttribute('src') || '').indexOf('QUJD') >= 0; }); }, 5000, '手元のサムネ');
    check('オフライン: 旧 DB の thumbs にある一覧サムネだけを表示し、通信はしない', imgReqs(m5).length === 0, J(imgReqs(m5)));
    state.offline = false; await context.setOffline(false);
    check('本番モードの E2E 中にコンソールエラー・ページエラーが無い', errors.length === 0, J(errors));
    await context.close();

    /* ---- ?mock=1 の cardImage(lite) ---- */
    var ctx2 = await browser.newContext();
    await C.seedToken(ctx2);
    var p2 = await ctx2.newPage();
    var errs2 = [];
    p2.on('console', function (m) { if (m.type() === 'error') errs2.push(m.text()); });
    p2.on('pageerror', function (e) { errs2.push('pageerror: ' + e.message); });
    await p2.goto(base + '?mock=1');
    await waitFor(function () { return p2.evaluate(function () { return document.querySelectorAll('#eightList .erow').length === 5; }); }, 15000, 'mock 一覧');
    await p2.evaluate(function () { location.hash = '#person/M00002'; }); // 末尾 2: 表裏あり
    await waitFor(function () { return p2.evaluate(function () { return document.querySelector('#personImageBox img') && PERF.image && PERF.image.size === 'lite'; }); }, 8000, 'mock の画像（lite）');
    check('?mock=1: 画像(lite)が表示され、コンソールエラーは 0 件', errs2.length === 0, J(errs2));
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
