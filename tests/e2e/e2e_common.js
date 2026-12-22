// E2E 共通部品（outbox.spec.js 用）: 静的配信・ブラウザ起動・GAS モックへの中継・待機
'use strict';
var http = require('http');
var fs = require('fs');
var path = require('path');
var pw = require('playwright-core');

var ROOT = path.join(__dirname, '..', '..');
var TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json' };
var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
async function waitFor(fn, ms, what) {
  var t0 = Date.now(), last;
  while (Date.now() - t0 < (ms || 15000)) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(50); }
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
    try { return await pw.chromium.launch({ channel: ch, headless: true }); } catch (e) { errs.push(ch + ': ' + String(e.message).split('\n')[0]); }
  }
  throw new Error('Chrome / Edge を起動できません: ' + errs.join(' | '));
}
// state: { offline, abortWrites(書き込み系だけ通信失敗), delay(ms), served }
var WRITES = ['savePerson', 'updateNickname', 'markOrganized', 'addContact', 'snsSave', 'snsRemove', 'snsMarkChecked', 'bulkContactApply', 'deleteCards', 'restoreCards', 'updateHistory', 'updateExchange', 'bulkTags'];
async function routeGas(context, mock, state) {
  await context.route(/script\.google\.com\/macros\//, async function (route) {
    var body = JSON.parse(route.request().postData() || '{}');
    if (state.offline || (state.abortWrites && WRITES.indexOf(body.action) >= 0)) { state.aborted = (state.aborted || 0) + 1; await route.abort('connectionfailed'); return; }
    if (state.delay) await sleep(state.delay);
    if (state.imageDelay && body.action === 'cardImage') await sleep(state.imageDelay);
    var out = mock.handle(body);
    state.served = (state.served || 0) + 1;
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(out) });
  });
}
function seedToken(context) {
  return context.addInitScript(function () {
    try { if (!localStorage.getItem('e2eSeeded')) { localStorage.setItem('e2eSeeded', '1'); localStorage.setItem('msToken', 'e2e-token'); } } catch (e) {}
  });
}
module.exports = { startServer: startServer, launch: launch, routeGas: routeGas, seedToken: seedToken, waitFor: waitFor, sleep: sleep, WRITES: WRITES };
