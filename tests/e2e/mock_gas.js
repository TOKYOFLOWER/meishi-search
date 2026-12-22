// E2E 用の GAS モック（合成 4,000 件・in-memory。本番には一切通信しない）。
// sync の full / 差分 / ids、各書き込み action、rev 管理、失敗スイッチ、cardImage（size ごとに識別できる画像）を扱う。
'use strict';
var zlib = require('zlib');
var LF = require('../../lf-core.js');
var fx = require('../lf_fixture.js');

function crc32(buf) {
  var t = crc32.t || (crc32.t = (function () { var a = []; for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; a[n] = c >>> 0; } return a; })());
  var c = 0xFFFFFFFF;
  for (var i = 0; i < buf.length; i++) c = t[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
// 1x1 の PNG（色で size を識別: thumb=赤 / lite=緑 / full=青）
function png1x1(r, g, b) {
  var chunk = function (type, data) {
    var len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    var td = Buffer.concat([Buffer.from(type), data]);
    var crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  var ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  var raw = Buffer.from([0, r, g, b]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
// cardImage の合成データ: size ごとに先頭の6バイトで識別でき、サイズは thumb(5KB) < lite(60KB) < full(200KB)。画像としては表示できなくてよい
var IMG_TAG = { thumb: 'THUMB:', lite: 'LITE::', full: 'FULL::' }, IMG_BYTES = { thumb: 5 * 1024, lite: 60 * 1024, full: 200 * 1024 };
function fakeImage(size, id, side) {
  var b = Buffer.alloc(IMG_BYTES[size], 0x41);
  b.write(IMG_TAG[size] + id + ':' + side + ':', 0);
  return b.toString('base64');
}
var IMG = { thumb: png1x1(255, 0, 0).toString('base64'), lite: png1x1(0, 255, 0).toString('base64'), full: png1x1(0, 0, 255).toString('base64') };

// 端末内レコード → sync の形式（空の項目・既定値はキーごと省略）
function toSync(rec) {
  var card = {};
  Object.keys(rec.card).forEach(function (k) { if (k !== 'id' && rec.card[k]) card[k] = rec.card[k]; });
  var o = { id: rec.id, rev: rec.rev, card: card };
  if (rec.th) o.th = rec.th;
  if (rec.img) o.img = rec.img;
  var crm = {};
  if (rec.crm.organized) crm.organized = true;
  Object.keys(rec.crm).forEach(function (k) { if (k !== 'organized' && k !== 'tags' && rec.crm[k]) crm[k] = rec.crm[k]; });
  if (rec.crm.tags.length) crm.tags = rec.crm.tags.slice();
  if (Object.keys(crm).length) o.crm = crm;
  var sns = {};
  Object.keys(rec.sns).forEach(function (k) { if (rec.sns[k]) sns[k] = rec.sns[k]; });
  if (Object.keys(sns).length) o.sns = sns;
  if (rec.histories.length) o.histories = rec.histories.map(function (h) {
    var x = {}; ['id', 'contactDate', 'eventName', 'contactType', 'memo', 'followDate', 'createdAt'].forEach(function (k) { if (h[k]) x[k] = h[k]; });
    if (h.followUp) x.followUp = true; return x;
  });
  return o;
}

function createMock(n) {
  var st = { rev: 0, fullRev: 0, recs: {}, deleted: {}, trashAt: {}, failWrites: false, alwaysFail: false, failNext: 0, reject: null, applied: [], revoked: false, log: [], token: 'e2e-token' };
  fx.genRecords(n || 4000).forEach(function (srv) { var r = LF.expandRec(srv); r.histories.forEach(function (h, i) { h.id = 'h' + srv.id + '_' + i; }); st.recs[srv.id] = r; }); // 移行済み（履歴 id あり）の状態
  var now = function () { var d = new Date(), p = function (x) { return (x < 10 ? '0' : '') + x; }; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); };
  var WRITE = ['savePerson', 'updateNickname', 'markOrganized', 'addContact', 'snsSave', 'snsRemove', 'snsMarkChecked', 'bulkContactApply', 'deleteCards', 'restoreCards', 'updateHistory', 'updateExchange', 'bulkTags'];
  var opDone = {};
  function handle(body) {
    st.log.push({ action: body.action, body: body });
    if (st.revoked && body.action !== 'login') return { ok: false, error: 'REVOKED' };
    if (body.action !== 'login' && body.token !== st.token) return { ok: false, error: 'AUTH' };
    var a = body.action;
    if (a === 'login') return { ok: true, data: { token: st.token } };
    if (a === 'ping') return { ok: true };
    if (a === 'sync') {
      var live = function (id) { return !st.recs[id].deleted; };
      if (Array.isArray(body.ids)) {
        var items = [], del = [], miss = [];
        body.ids.forEach(function (id) { var r = st.recs[id]; if (!r) miss.push(id); else if (r.deleted) del.push(id); else items.push(toSync(r)); });
        return { ok: true, data: { changed: true, partial: true, items: items, deletedIds: del, missingIds: miss, draftCount: 0 } };
      }
      var since = body.rev == null || body.rev === '' ? NaN : Number(body.rev);
      var full = body.full === true || isNaN(since) || since < st.fullRev || since > st.rev;
      if (!full && since === st.rev) return { ok: true, data: { changed: false, rev: st.rev, draftCount: 0 } };
      var its = [], dels = [];
      Object.keys(st.recs).sort().forEach(function (id) {
        var r = st.recs[id];
        if (!full && r.rev <= since) return;
        if (!live(id)) { if (!full) dels.push(id); return; }
        its.push(toSync(r));
      });
      return { ok: true, data: { changed: true, full: full, rev: st.rev, items: its, deletedIds: dels, draftCount: 0 } };
    }
    if (WRITE.indexOf(a) >= 0) {
      if (st.failWrites || st.alwaysFail) return { ok: false, error: 'server_error' };
      if (st.failNext > 0) { st.failNext--; return { ok: false, error: 'server_error' }; }
      if (st.reject && st.reject[a]) return { ok: false, error: st.reject[a] };
      if (body.opId && opDone[body.opId]) return Object.assign({}, opDone[body.opId], { replayed: true });
      if (body.opId) st.applied.push({ opId: body.opId, action: a, body: body });
      var res = LF.applyOp(st.recs, a, body, now());
      var out;
      if (res.error) out = { ok: false, error: res.error };
      else {
        if (res.ids.length) { st.rev++; res.ids.forEach(function (id) { st.recs[id].rev = st.rev; }); }
        out = { ok: true, data: { ids: res.ids } };
      }
      if (body.opId && out.ok) opDone[body.opId] = out;
      return out;
    }
    if (a === 'cardImage') {
      var r = st.recs[body.contactId];
      if (!r) return { ok: false, error: 'not_found' };
      var size = body.size === 'lite' ? 'lite' : (body.size === 'full' ? 'full' : 'thumb');
      var side = body.side === 'back' ? 'back' : 'front';
      var hasF = !!(r.img & 1), hasB = !!(r.img & 2);
      var has = side === 'front' ? hasF : hasB;
      return { ok: true, data: { image: has ? fakeImage(size, r.id, side) : null, mime: 'image/jpeg', hasFront: hasF, hasBack: hasB, lite: size === 'lite' ? true : undefined } };
    }
    if (a === 'getThumbs') return { ok: true, data: {} };
    if (a === 'listDrafts') return { ok: true, data: { items: [], setup: true } };
    if (a === 'listTrash') return { ok: true, data: { items: Object.keys(st.recs).filter(function (id) { return st.recs[id].deleted; }).map(function (id) { var c = st.recs[id].card; return { id: id, n: c.name, c: c.company, t: c.title, deletedAt: now() }; }) } };
    if (a === 'snsDetectFromSite') return { ok: true, data: { siteUrl: '', candidates: [] } };
    if (a === 'logout') return { ok: true };
    return { ok: false, error: 'unknown_action' };
  }
  return { st: st, handle: handle, IMG: IMG, toSync: toSync };
}
module.exports = { createMock: createMock, IMG: IMG, toSync: toSync, fakeImage: fakeImage, IMG_TAG: IMG_TAG };
