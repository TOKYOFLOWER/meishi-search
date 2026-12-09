// QR・URL 振り分けロジックの検証（Node のみ・合成データのみ）。
// tests/qr_links_cases.json の各ケースを、lf-core.js の LF.qr と src/Code.js（GAS 複製版）の両方で検証する。
// 実行: node tests/qr_links_test.js
'use strict';
var fs = require('fs');
var path = require('path');
var LF = require('../lf-core.js');
var createGasEnv = require('./gas_stub.js').createGasEnv;
var fx = require('./lf_fixture.js');

var fails = 0, nChecks = 0;
function check(name, ok, detail) { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 600))); }
function canon(x) {
  if (Array.isArray(x)) return '[' + x.map(canon).join(',') + ']';
  if (x && typeof x === 'object') return '{' + Object.keys(x).sort().map(function (k) { return JSON.stringify(k) + ':' + canon(x[k]); }).join(',') + '}';
  return JSON.stringify(x);
}
var cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'qr_links_cases.json'), 'utf8'));
var env = createGasEnv(fx.recordsToSheets(fx.genRecords(3)));
var gasName = { normalizeUrl: 'qrNormalizeUrl_', classifyUrl: 'qrClassifyUrl_', parseQrPayload: 'qrParsePayload_', mergeContactLinks: 'qrMergeContactLinks_', mergeQrIntoCard: 'qrMergeQrIntoCard_' };

var impls = [['lf-core', function (fn) { return LF.qr[fn]; }], ['Code.js', function (fn) { return env.g[gasName[fn]]; }]];
impls.forEach(function (im) {
  cases.forEach(function (c) {
    var f = im[1](c.fn), got, ok = false;
    try {
      var args = JSON.parse(JSON.stringify(c.args));
      got = f.apply(null, args);
      ok = canon(got) === canon(c.expected);
      if (ok && c.fn === 'mergeQrIntoCard') ok = canon(args[0]) === canon(c.args[0]); // 引数を変更しない
    } catch (e) { got = 'throw ' + e.message; }
    check(im[0] + ' ' + c.name, ok, canon(got) + ' != ' + canon(c.expected));
  });
});
check('ケース数', cases.length >= 40, cases.length);

console.log('check 数: ' + nChecks);
console.log(fails ? '\nFAILED: ' + fails : '\nALL PASS');
process.exit(fails ? 1 : 0);
