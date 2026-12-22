// index.html 内の各 <script> を抜き出し、new Function で構文だけチェックする（実行はしない）。実行: node tests/syntax_check.js
'use strict';
var fs = require('fs');
var path = require('path');
var html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
var re = /<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi, m, n = 0, fails = 0;
while ((m = re.exec(html))) {
  var attrs = m[1] || '';
  if (/\ssrc\s*=/.test(attrs)) continue;                 // 外部読込は対象外
  if (/type\s*=\s*["'](?!text\/javascript|module)/.test(attrs)) continue; // JSON 等は対象外
  n++;
  var line = html.slice(0, m.index).split('\n').length;
  try { new Function(m[2]); console.log('OK   script #' + n + '（行 ' + line + '〜）'); }
  catch (e) { fails++; console.log('NG   script #' + n + '（行 ' + line + '〜）: ' + e.message); }
}
['lf-core.js', 'atena-core.js', 'sw.js'].forEach(function (f) {
  try { new Function(fs.readFileSync(path.join(__dirname, '..', f), 'utf8')); console.log('OK   ' + f); }
  catch (e) { fails++; console.log('NG   ' + f + ': ' + e.message); }
});
console.log(fails ? '\nFAILED: ' + fails : '\nALL PASS（script ' + n + ' 個）');
process.exit(fails ? 1 : 0);
