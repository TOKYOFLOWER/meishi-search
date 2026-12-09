// LF.qr.decodeImageData（jsQR 連携）の検証。qrcode パッケージの合成QR行列を RGBA に描画して読む（合成データのみ）。
// npm 版 jsqr と、同梱の vendor/jsQR.js の両方で同じ結果になることも確認する。実行: node tests/qr_decode_test.js
'use strict';
var path = require('path');
var LF = require('../lf-core.js');
var QRCode = require('qrcode');
var jsQRnpm = require('jsqr');
var jsQRvendor = require(path.join(__dirname, '..', 'vendor', 'jsQR.js'));

var fails = 0, n = 0;
function check(name, ok, detail) { n++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 300))); }

// text → ImageData 相当（RGBA）。invert=true で白黒反転、scale は1モジュールの画素数
function render(text, opts) {
  opts = opts || {};
  var qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  var size = qr.modules.size, scale = opts.scale || 6, margin = 4, w = (size + margin * 2) * scale;
  var data = new Uint8ClampedArray(w * w * 4);
  for (var y = 0; y < w; y++) for (var x = 0; x < w; x++) {
    var mx = Math.floor(x / scale) - margin, my = Math.floor(y / scale) - margin;
    var dark = mx >= 0 && my >= 0 && mx < size && my < size && qr.modules.data[my * size + mx];
    var v = (dark ? 0 : 255); if (opts.invert) v = 255 - v;
    var i = (y * w + x) * 4; data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255;
  }
  return { data: data, width: w, height: w };
}
var VCARD = 'BEGIN:VCARD\nVERSION:3.0\nFN:Test Taro\nTEL;TYPE=CELL:090-0000-0000\nEMAIL:taro@example.com\nURL:https://www.example.com/\nEND:VCARD';
var cases = [
  ['通常のURL', 'https://example.com/a?x=1', {}],
  ['LINE の友だち追加URL', 'https://line.me/ti/p/~example', {}],
  ['vCard（URL/EMAIL/TEL入り）', VCARD, { scale: 4 }],
  ['白黒反転', 'https://example.com/inverted', { invert: true }],
  ['小さめ（1モジュール2px）', 'https://example.com/s', { scale: 2 }]
];
[['jsqr(npm)', jsQRnpm], ['vendor/jsQR.js', jsQRvendor]].forEach(function (impl) {
  cases.forEach(function (c) {
    var out = LF.qr.decodeImageData(render(c[1], c[2]), impl[1]);
    check(impl[0] + ': ' + c[0], out.length === 1 && out[0] === c[1], JSON.stringify(out));
  });
  check(impl[0] + ': QRなしは []', LF.qr.decodeImageData({ data: new Uint8ClampedArray(100 * 100 * 4).fill(255), width: 100, height: 100 }, impl[1]).length === 0, '');
});
check('例外は []（jsQR が投げても落ちない）', LF.qr.decodeImageData({ data: [], width: 1, height: 1 }, function () { throw new Error('x'); }).length === 0, '');
check('vCard を parseQrPayload に渡すと URL/メール/電話に分かれる', (function () {
  var r = LF.qr.parseQrPayload(LF.qr.decodeImageData(render(VCARD, { scale: 4 }), jsQRvendor)[0]);
  return r.urls[0] === 'https://www.example.com/' && r.emails[0] === 'taro@example.com' && r.tels[0] === '090-0000-0000';
})(), '');
console.log('check 数: ' + n);
console.log(fails ? '\nFAILED: ' + fails : '\nALL PASS');
process.exit(fails ? 1 : 0);
