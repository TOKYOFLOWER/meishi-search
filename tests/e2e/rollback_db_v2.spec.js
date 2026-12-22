// ロールバック検証（ヘッドレス Chrome・架空データのみ）:
//   1. 現在のコード(新)で起動 → 端末内DBが版2(atena ストア付き)になり、未送信キュー(outbox)と atena 修正データを持つ状態を作る
//   2. 同じオリジン・同じブラウザプロファイルのまま、配信ルートを「旧コード」に切り替えて開き直す
//   3. 旧画面が開く・既存データ(cards)・未送信キュー(outbox)・atena ストアが残る・コンソールエラーなし、を確認
// 実行: node tests/e2e/rollback_db_v2.spec.js <旧コードのルートディレクトリ>
//   旧コードの用意: git worktree add --detach <tmp> before-atena-csv-20261222（または rollback/atena-csv）
// 注意: Service Worker は無効化して検証する（SW のキャッシュ切替は別途、手順書に記載）。
'use strict';
var http = require('http');
var fs = require('fs');
var path = require('path');
var C = require('./e2e_common.js');
var createMock = require('./mock_gas.js').createMock;
var sleep = C.sleep, waitFor = C.waitFor;
var fails = 0, nChecks = 0;
function check(name, ok, detail) { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 500))); }

var NEW_ROOT = path.join(__dirname, '..', '..');
var OLD_ROOT = process.argv[2] ? path.resolve(process.argv[2]) : '';
if (!OLD_ROOT || !fs.existsSync(path.join(OLD_ROOT, 'index.html'))) { console.log('使い方: node tests/e2e/rollback_db_v2.spec.js <旧コードのルート>'); process.exit(2); }

var TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json' };
function startSwitchableServer(getRoot) {
  return new Promise(function (resolve) {
    var srv = http.createServer(function (req, res) {
      var root = getRoot();
      var u = decodeURIComponent(req.url.split('?')[0]);
      if (u === '/favicon.ico') { res.writeHead(204); res.end(); return; }
      if (u === '/') u = '/index.html';
      var f = path.join(root, u);
      if (f.indexOf(root) !== 0 || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      fs.createReadStream(f).pipe(res);
    });
    srv.listen(0, '127.0.0.1', function () { resolve(srv); });
  });
}

// IndexedDB の中身を要約（バージョン指定なしで開く＝アップグレードを起こさない）
function dumpDb() {
  return new Promise(function (resolve) {
    var req = indexedDB.open('meishi2');
    req.onerror = function () { resolve({ error: String(req.error) }); };
    req.onsuccess = function () {
      var db = req.result, out = { version: db.version, stores: Array.from(db.objectStoreNames) };
      var names = out.stores.slice();
      if (!names.length) { db.close(); resolve(out); return; }
      var tx = db.transaction(names, 'readonly'), pend = names.length;
      names.forEach(function (n) {
        var r = tx.objectStore(n).count();
        r.onsuccess = function () { out[n] = r.result; if (!--pend) { db.close(); resolve(out); } };
      });
    };
  });
}

(async function main() {
  var current = 'new';
  var server = await startSwitchableServer(function () { return current === 'new' ? NEW_ROOT : OLD_ROOT; });
  var base = 'http://127.0.0.1:' + server.address().port + '/';
  var browser;
  try { browser = await C.launch(); } catch (e) { console.log('NG  ブラウザ起動: ' + e.message); process.exit(1); }
  try {
    var mock = createMock(60);
    var state = { offline: false, abortWrites: true, delay: 0, served: 0 }; // 書き込みは通信失敗 → 未送信キューに残る
    var context = await browser.newContext({ serviceWorkers: 'block' });
    await C.seedToken(context);
    await C.routeGas(context, mock, state);

    /* ===== フェーズ1: 新コードで版2のDB・未送信キュー・atena データを作る ===== */
    var p1 = await context.newPage();
    var errs1 = [];
    p1.on('pageerror', function (e) { errs1.push('pageerror: ' + e.message); });
    await p1.goto(base);
    await waitFor(function () { return p1.evaluate(function () { return document.querySelectorAll('#eightList .erow').length > 0 && LF.ready; }); }, 30000, '新: 一覧');
    await p1.evaluate(function () { document.getElementById('eightSelBtn').click(); document.getElementById('eightSelAll').click(); document.getElementById('eightNengaAdd').click(); });
    await waitFor(function () { return p1.evaluate(function () { return LF.outbox.length > 0; }); }, 10000, '新: キューに積まれる');
    await sleep(800);
    // atena ストアに架空の修正データを1件入れる
    await p1.evaluate(function () {
      return new Promise(function (resolve, reject) {
        var r = indexedDB.open('meishi2');
        r.onsuccess = function () {
          var db = r.result; if (!db.objectStoreNames.contains('atena')) { db.close(); reject(new Error('atena ストアなし')); return; }
          var tx = db.transaction('atena', 'readwrite');
          tx.objectStore('atena').put({ id: 'ROLLBACK-TEST-1', edits: { '住所１': '架空県架空市' }, excluded: false });
          tx.oncomplete = function () { db.close(); resolve(); };
        };
        r.onerror = function () { reject(r.error); };
      });
    });
    var before = await p1.evaluate(dumpDb);
    var outboxN = await p1.evaluate(function () { return LF.outbox.length; });
    check('新コード: DB版2・atena ストアあり・cards と outbox を保持 ' + JSON.stringify(before), before.version === 2 && before.stores.indexOf('atena') >= 0 && before.cards > 0 && before.outbox > 0 && before.atena === 1, JSON.stringify(before));
    await p1.close();

    /* ===== フェーズ2: 旧コード（または rollback ブランチ）に切り替えて開き直す ===== */
    current = 'old';
    // 復元の確認が終わるまで書き込みは通信失敗のまま（abortWrites=true）
    var p2 = await context.newPage();
    var errs2 = [];
    p2.on('console', function (m) { if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) errs2.push(m.text()); });
    p2.on('pageerror', function (e) { errs2.push('pageerror: ' + e.message); });
    await p2.goto(base);
    var opened = true;
    try { await waitFor(function () { return p2.evaluate(function () { return document.querySelectorAll('#eightList .erow').length > 0; }); }, 30000, '旧: 一覧'); } catch (e) { opened = false; }
    check('旧コード: 一覧が開く', opened, '');
    check('旧コードの画面である（年賀状の入口が無い）', await p2.evaluate(function () { return !document.getElementById('entryAtena') && !document.getElementById('view-atena'); }), '');
    var hasLF = await p2.evaluate(function () { return typeof LF !== 'undefined' && !!LF.ready; });
    check('旧コード: ローカルファースト層が起動する(LF.ready)', hasLF, '');
    var restored = await p2.evaluate(function () { return typeof LF !== 'undefined' && LF.outbox ? LF.outbox.length : -1; });
    check('未送信キュー(outbox)が復元され画面側に載る: ' + restored + ' 件（新で積んだ ' + outboxN + ' 件）', restored === outboxN, restored);
    var cardsInMem = await p2.evaluate(function () { return typeof LF !== 'undefined' ? Object.keys(LF.recs || {}).length : -1; });
    check('端末内の名刺データが使える: ' + cardsInMem + ' 件', cardsInMem > 0, cardsInMem);
    // 本番ロールバック後は GAS も旧版(@34)＝一括タグを知らない: unknown_action を返す。旧クライアントは LF_REJECT として操作を取り消し端末内の変更を戻す
    var origHandle = mock.handle;
    mock.handle = function (body) { return body.action === 'bulkTags' ? { ok: false, error: 'unknown_action' } : origHandle.call(mock, body); };
    var tagged = function () { return p2.evaluate(function () { return Object.keys(LF.recs).filter(function (k) { return LF.recs[k].crm.tags.indexOf('年賀状2027') >= 0; }).length; }); };
    var taggedBefore = await tagged();
    state.abortWrites = false; // 通信が回復
    var drained = true;
    try { await waitFor(function () { return p2.evaluate(function () { return LF.outbox.length === 0; }); }, 25000, '旧: outbox 処理'); } catch (e) { drained = false; }
    check('旧GAS(unknown_action)でも未送信キューが詰まらず空になる', drained, '');
    await sleep(1500);
    var taggedAfter = await tagged();
    check('取り消された年賀状タグは端末内でも元に戻る（付与中 ' + taggedBefore + ' → ' + taggedAfter + '）', taggedBefore > 0 && taggedAfter === 0, taggedBefore + '/' + taggedAfter);
    var after = await p2.evaluate(dumpDb);
    console.log('INFO  旧コード起動後のDB: ' + JSON.stringify(after));
    check('DB版2と atena ストア・atena データが残る（旧コードがDBを壊さない）', after.version === 2 && after.stores.indexOf('atena') >= 0 && after.atena === 1, JSON.stringify(after));
    check('コンソールエラー 0 件', errs2.length === 0, errs2.join(' | '));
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
