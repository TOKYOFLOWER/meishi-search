/* Service Worker: アプリ本体（./ index.html lf-core.js atena-core.js vendor/jsQR.js）だけをキャッシュして、オフラインでも起動できるようにする。
 * キャッシュがあれば即それを返し、裏で取り直してキャッシュを更新（更新は次回起動時に反映）。
 * それ以外のリクエスト（GAS への POST を含む）には一切関与しない。個人データはキャッシュに入れない。 */
'use strict';
var CACHE = 'meishi-shell-v5';
var SHELL = ['./', 'index.html', 'lf-core.js', 'atena-core.js', 'vendor/jsQR.js'];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      return Promise.all(SHELL.map(function (u) {
        return fetch(new Request(u, { cache: 'reload' })).then(function (res) {
          if (!res.ok) throw new Error('shell fetch failed: ' + u);
          return c.put(u, res);
        });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k.indexOf('meishi-shell-') === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

// 対象のキャッシュキー（ナビゲーションは ./ として扱う。クエリは無視）。対象外は null
function shellKey(req) {
  if (req.method !== 'GET') return null;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return null;
  var base = new URL('./', self.registration.scope).pathname;
  var p = url.pathname;
  if (p === base) return './';
  if (p === base + 'index.html') return 'index.html';
  if (p === base + 'lf-core.js') return 'lf-core.js';
  if (p === base + 'atena-core.js') return 'atena-core.js';
  if (p === base + 'vendor/jsQR.js') return 'vendor/jsQR.js';
  return null;
}

self.addEventListener('fetch', function (e) {
  var key = shellKey(e.request);
  if (!key) return; // respondWith しない（GAS への通信などはそのまま）
  e.respondWith(
    caches.open(CACHE).then(function (c) {
      return c.match(key).then(function (hit) {
        var refresh = fetch(new Request(key, { cache: 'no-cache' })).then(function (res) {
          if (res.ok) c.put(key, res.clone());
          return res;
        });
        if (hit) { e.waitUntil(refresh.catch(function () {})); return hit; }
        return refresh;
      });
    })
  );
});
