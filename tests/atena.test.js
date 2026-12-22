// atena-core.js の検証（Node のみ・架空データ）。実行: node tests/atena.test.js
'use strict';
var crypto = require('crypto');
var AC = require('../atena-core.js');

var fails = 0, nChecks = 0;
function check(name, ok, detail) { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 400))); }
function has(res, r) { return res.reasons.indexOf(r) >= 0; }
var base = { company: 'テスト商事株式会社', dept: '営業部', title: '部長', name: '山田 太郎', postal: '100-0001', pref: '東京都', city: '千代田区', address: '千代田1-2-3 テストビル5F' };
function mk(o) { var c = {}; Object.keys(base).forEach(function (k) { c[k] = base[k]; }); Object.keys(o || {}).forEach(function (k) { c[k] = o[k]; }); return AC.buildAtena(c); }
var map = AC.getCp932Map();

/* ===== HEADER ===== */
var hdr = AC.encodeCp932(AC.HEADER_TEXT + '\r\n', map);
check('HEADER: 35列', AC.HEADER.length === 35, AC.HEADER.length);
check('HEADER+CRLF は CP932 で 236 バイト', hdr.bytes.length === 236 && hdr.bad.length === 0, hdr.bytes.length);
check('HEADER SHA-256 一致', crypto.createHash('sha256').update(Buffer.from(hdr.bytes)).digest('hex') === 'd8c973b04f0feb71270065b075e156fdcfbea6a9e202d8957a9c9490705b3659', '');

/* ===== STEP4 ===== */
var r = mk();
check('通常: ok・氏名・敬称・郵便', r.status === 'ok' && r.row['姓１'] === '山田' && r.row['名１'] === '太郎' && r.row['敬称１'] === '様' && r.row['郵便番号'] === '1000001' && r.row['会社名'] === 'テスト商事株式会社' && r.row['部署１'] === '営業部' && r.row['役職名１'] === '部長', JSON.stringify(r));
check('通常: 住所の3分割・全角化', r.row['住所１'] === '東京都千代田区千代田' && r.row['住所２'] === '１－２－３' && r.row['住所３'] === 'テストビルＦ'.replace('Ｆ', '５Ｆ'), JSON.stringify(r.row));
var emptyCols = true;
['部署','役職名','姓','名','敬称'].forEach(function (p) { '２３４５６'.split('').forEach(function (d) { if (r.row[p + d] !== '') emptyCols = false; }); });
check('連名2〜6人目は全て空', emptyCols, '');
check('先頭0の郵便番号', mk({ postal: '〒０６０－０００１', pref: '北海道', city: '札幌市中央区', address: '北1条西2丁目' }).row['郵便番号'] === '0600001', '');
check('郵便番号 全角・ハイフンなし', mk({ postal: '１００００１１' }).row['郵便番号'] === '1000011', '');
check('郵便番号 POSTAL_HYPHEN 切替（opts）', AC.buildAtena(base, { postalHyphen: true }).row['郵便番号'] === '100-0001' && AC.POSTAL_HYPHEN === false, '');
check('郵便番号なし → review', has(mk({ postal: '' }), 'postal-invalid') && mk({ postal: '' }).status === 'review', '');
check('郵便番号 6桁 → review', has(mk({ postal: '100-001' }), 'postal-invalid'), '');
var nb = mk({ address: '千代田1-2-3' });
check('建物なし: 住所３空・ok', nb.row['住所３'] === '' && nb.status === 'ok' && nb.row['住所２'] === '１－２－３', JSON.stringify(nb.row));
check('address に pref/city 含む場合も重複しない', mk({ address: '東京都千代田区千代田1-2-3 テストビル' }).row['住所１'] === '東京都千代田区千代田', '');
check('丁目・番地・号', mk({ pref: '大阪府', city: '大阪市北区', address: '梅田3丁目1番1号 大阪ステーションビル' }).row['住所２'] === '３丁目１番１号', JSON.stringify(mk({ pref: '大阪府', city: '大阪市北区', address: '梅田3丁目1番1号 大阪ステーションビル' }).row));
check('漢数字丁目＋算用数字番地', mk({ address: '銀座七丁目12-3' }).row['住所２'] === '七丁目１２－３' && mk({ address: '銀座七丁目12-3' }).status === 'ok', '');
check('都道府県なし → review', has(mk({ pref: '', city: '千代田区', address: '千代田1-2-3' }), 'address-no-pref'), '');
check('番地なし → review', has(mk({ address: '千代田' }), 'address-no-number'), '');
check('漢数字のみの番地 → review', has(mk({ address: '銀座七丁目十二番三号' }), 'address-no-number'), '');
check('住所空 → review', has(mk({ pref: '', city: '', address: '' }), 'address-empty'), '');
check('番地直後に漢数字（確信なし）→ review', has(mk({ address: '千代田1-2-3二号館' }), 'address-ambiguous'), '');
['東京都千代田区千代田1-2-3 テストビル5F', '千代田1番2号 ＡＢＣ ビル 3階', '千代田1-2-3-A棟', '千代田1ー2'].forEach(function (a) {
  var s = AC.splitAddress('東京都', '千代田区', a);
  check('分割の連結が元住所と一致: ' + a, s.ok ? (s.a1 + s.a2 + s.a3).replace(/\s/g, '') === s.normalized : true, JSON.stringify(s));
});
check('ハイフン類・英数を全角化', AC.toFullWidthAddr('1-2‐3−4ａbＣ') === '１－２－３－４ａｂＣ', AC.toFullWidthAddr('1-2‐3−4ａbＣ'));
check('姓名未分割（区切りなし）→ review・姓１に全体', (function () { var x = mk({ name: '山田太郎' }); return x.status === 'review' && x.row['姓１'] === '山田太郎' && x.row['名１'] === '' && has(x, 'name-split-ambiguous'); })(), '');
check('姓名3分割以上 → review・候補あり', (function () { var x = mk({ name: 'テスト 山田 太郎' }); return x.status === 'review' && x.row['姓１'] === 'テスト' && x.row['名１'] === '山田 太郎'; })(), '');
check('全角空白で姓名分割', (function () { var x = mk({ name: '山田　太郎' }); return x.status === 'ok' && x.row['名１'] === '太郎'; })(), '');
var nn = mk({ name: '' });
check('氏名なし＋会社あり → 御中', nn.row['会社名'] === '' && nn.row['姓１'] === 'テスト商事株式会社' && nn.row['敬称１'] === '御中' && nn.row['部署１'] === '' && nn.row['役職名１'] === '' && nn.status === 'ok', JSON.stringify(nn.row));
check('氏名も会社もなし → review', has(mk({ name: '', company: '' }), 'no-name-no-company'), '');
var lw = mk({ company: 'あ'.repeat(21), dept: 'い'.repeat(16), title: 'う'.repeat(16), address: '千代田1-2-3 ' + 'え'.repeat(21) });
check('長さ警告（statusは変えない）', lw.warnings.length === 4 && lw.status === 'ok', JSON.stringify(lw.warnings));
check('長さ上限ちょうどは警告なし', mk({ company: 'あ'.repeat(20), dept: 'い'.repeat(15), title: 'う'.repeat(15) }).warnings.length === 0, '');
check('入力の card を変更しない', (function () { var c = { name: '髙橋 一郎', company: '', address: 'x' }; var s = JSON.stringify(c); AC.buildAtena(c); return JSON.stringify(c) === s; })(), '');

/* ===== STEP5 ===== */
var must = [['髙橋 一郎', '高橋'], ['渡邉 一郎', '渡辺'], ['渡邊 一郎', '渡辺'], ['齊藤 一郎', '斉藤'], ['𠮷田 一郎', '吉田'], ['山﨑 一郎', '山崎'], ['濱田 一郎', '浜田']];
must.forEach(function (m) {
  var x = mk({ name: m[0] });
  var ok = x.row['姓１'] === m[1] && x.status === 'ok' && x.changes.length === 1;
  check('旧字体変換: ' + m[0] + '→' + m[1] + '・changes=' + x.changes.join(','), ok, JSON.stringify(x));
});
check('changes の表記「髙→高」', mk({ name: '髙橋 髙' }).changes.join('|') === '髙→高', mk({ name: '髙橋 髙' }).changes.join('|'));
check('追加旧字体', ['齋→斎', '澤→沢', '廣→広', '國→国', '櫻→桜', '眞→真', '惠→恵', '榮→栄', '德→徳', '瀨→瀬'].every(function (p) { var a = p.split('→'); return AC.applyVariants(a[0]).text === a[1]; }), '');
check('会社名など全項目に適用', (function () { var x = mk({ company: '髙橋商事', dept: '濱課', title: '齋役', address: '千代田1-2-3 﨑ビル' }); return x.row['会社名'] === '高橋商事' && x.row['部署１'] === '浜課' && x.row['役職名１'] === '斎役' && x.row['住所３'] === '崎ビル'; })(), '');
check('嶋 → 変換せず review', (function () { var x = mk({ name: '嶋田 一郎' }); return x.status === 'review' && x.row['姓１'] === '嶋田' && has(x, 'variant-ambiguous:嶋'); })(), '');
check('龍 → 変換せず review', (function () { var x = mk({ name: '龍 一郎' }); return x.status === 'review' && has(x, 'variant-ambiguous:龍') && x.row['姓１'] === '龍'; })(), '');
check('藝 → review', has(mk({ company: '藝術社' }), 'variant-ambiguous:藝'), '');
check('異体字セレクタ除去', AC.applyVariants('齋\uFE00藤\uDB40\uDD00').text === '斎藤', JSON.stringify(AC.applyVariants('齋\uFE00藤\uDB40\uDD00').text));
check('髙・﨑は Shift-JIS で表せるが変換表を通る', AC.encodeCp932('髙﨑', map).bad.length === 0 && mk({ name: '髙﨑 一郎' }).row['姓１'] === '高崎', '');
var em = mk({ name: '山田 太郎😀' });
check('変換不能文字（絵文字）→ review・ok に入らない', em.status === 'review' && has(em, 'unencodable:😀'), JSON.stringify(em));
check('変換不能文字を「?」に置換しない', em.row['名１'].indexOf('?') < 0 && em.row['名１'] === '太郎😀', em.row['名１']);

/* ===== 重複・喪中 ===== */
var items = [
  { id: 'a', card: { name: '山田 太郎', company: 'テスト商事', postal: '1000001' } },
  { id: 'b', card: { name: '山田　太郎', company: '（株）別社', postal: '100-0001' } },
  { id: 'c', card: { name: '山田 太郎', company: 'テスト商事', postal: '5300001' } },
  { id: 'd', card: { name: '鈴木 花子', company: 'テスト商事', postal: '1000001' } },
  { id: 'e', card: { name: '', company: 'テスト商事', postal: '1000001' } },
  { id: 'f', card: { name: '髙橋 一郎', company: 'X社', postal: '' } },
  { id: 'g', card: { name: '高橋 一郎', company: 'X社', postal: '' } }
];
var groups = AC.findDuplicates(items);
var byKey = {}; groups.forEach(function (g) { byKey[g.by] = (byKey[g.by] || []).concat([g.ids.join(',')]); });
check('重複: 氏名＋会社名（a,c）・旧字体正規化（f,g）', byKey['name+company'].indexOf('a,c') >= 0 && byKey['name+company'].indexOf('f,g') >= 0, JSON.stringify(groups));
check('重複: 氏名＋郵便番号（a,b）・氏名なしは対象外', byKey['name+postal'].indexOf('a,b') >= 0 && JSON.stringify(groups).indexOf('"e"') < 0 && JSON.stringify(groups).indexOf('"d"') < 0, JSON.stringify(groups));
var ents = items.map(function (it) { return { id: it.id, result: mk(it.card) }; });
AC.markDuplicates(ents, groups);
check('重複の宛名は review（duplicate）', ents[0].result.status === 'review' && has(ents[0].result, 'duplicate') && !has(ents[3].result, 'duplicate'), '');
check('isMourning', AC.isMourning({ crm: { tags: ['年賀状2027', '喪中'] } }) && !AC.isMourning({ crm: { tags: ['年賀状2027'] } }) && !AC.isMourning({ crm: {} }) && !AC.isMourning({}), '');

/* ===== STEP6 CSV ===== */
function decodeSjis(b) { return new TextDecoder('shift_jis').decode(b); }
var rows = [mk().row, mk({ postal: '0600001', pref: '北海道', city: '札幌市中央区', address: '北1条西2丁目' }).row, mk({ company: 'A,B "社"', dept: '開発\n部\t一', name: '山田 太郎' }).row];
var f = AC.buildCsvFiles(rows, new Date(2026, 11, 22, 9, 5));
check('CSV: 1ファイル・名前', f.length === 1 && f[0].name === 'atena_20261222_0905.csv', f.map(function (x) { return x.name; }).join());
var bytes = f[0].bytes;
check('CSV: BOMなし・CRLF', !(bytes[0] === 0xEF && bytes[1] === 0xBB) && bytes[bytes.length - 2] === 13 && bytes[bytes.length - 1] === 10, '');
check('CSV: 先頭が見出し 236バイト', Buffer.from(bytes.slice(0, 236)).equals(Buffer.from(hdr.bytes)), '');
var parsed = AC.parseCsv(decodeSjis(bytes));
check('CSV: CP932で読み直すと全行35列（見出し＋3行）', parsed.length === 4 && parsed.every(function (x) { return x.length === 35; }), parsed.map(function (x) { return x.length; }).join());
check('CSV: 郵便番号の先頭0が残る', parsed[2][0] === '0600001', parsed[2][0]);
check('CSV: カンマ・引用符・改行・タブ', parsed[3][4] === 'A,B "社"' && parsed[3][5] === '開発 部 一', JSON.stringify(parsed[3].slice(4, 6)));
check('CSV: 引用符エスケープ形式', AC.csvCell('a"b,c') === '"a""b,c"' && AC.csvCell('x\r\ny') === 'x y', AC.csvCell('a"b,c'));
check('CSV: bad なし', f[0].bad.length === 0 && f[0].count === 3, '');
var big = []; for (var i = 0; i < 3001; i++) big.push(rows[0]);
var bf = AC.buildCsvFiles(big, new Date(2026, 0, 2, 3, 4));
check('3,001件 → 2ファイル _1/_2・3000件+1件', bf.length === 2 && bf[0].name === 'atena_20260102_0304_1.csv' && bf[1].name === 'atena_20260102_0304_2.csv' && bf[0].count === 3000 && bf[1].count === 1, bf.map(function (x) { return x.name + ':' + x.count; }).join());
check('3,000件ちょうどは分割なし', AC.buildCsvFiles(big.slice(0, 3000), new Date(2026, 0, 2, 3, 4)).length === 1, '');
check('各分割ファイルとも見出し付き全行35列', bf.every(function (x) { var p = AC.parseCsv(decodeSjis(x.bytes)); return p.length === x.count + 1 && p.every(function (q) { return q.length === 35; }); }), '');
check('先頭1件テスト出力（同じ関数）', (function () { var t = AC.buildCsvFiles(big.slice(0, 1), new Date(2026, 0, 2, 3, 4)); return t.length === 1 && AC.parseCsv(decodeSjis(t[0].bytes)).length === 2; })(), '');
check('0件でも見出しだけのファイル', AC.buildCsvFiles([], new Date(2026, 0, 2, 3, 4))[0].bytes.length === 236, '');
check('変換不能文字は bad に出る（「?」にしない）', (function () { var rr = mk({ name: '山田 😀' }).row; var t = AC.buildCsvFiles([rr], new Date(2026, 0, 2, 3, 4))[0]; return t.bad.join('') === '😀' && decodeSjis(t.bytes).indexOf('?') < 0; })(), '');
check('髙/﨑 などはそのままだと出力されないよう変換済み（行に旧字体が残らない）', (function () { var rr = mk({ name: '髙﨑 濱' }).row; return !/[髙﨑濱]/.test(AC.HEADER.map(function (h) { return rr[h]; }).join('')); })(), '');

/* ===== 既存リスト照合 ===== */
check('decodeAuto: UTF-8（BOMあり）', (function () { var d = AC.decodeAuto(Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('姓,名\r\n山田,太郎', 'utf8')])); return d.encoding === 'utf-8' && d.text.indexOf('山田') === 5 && d.text.charCodeAt(0) !== 0xFEFF; })(), '');
var sjisBytes = AC.encodeCp932('氏名,会社名,郵便番号,住所\r\n"山田 太郎",テスト商事株式会社,100-0001,東京都千代田区\r\n鈴木 花子,別社,5300001,大阪府\r\n', map).bytes;
check('decodeAuto: Shift-JIS', AC.decodeAuto(sjisBytes).encoding === 'shift_jis' && AC.decodeAuto(sjisBytes).text.indexOf('山田 太郎') > 0, '');
check('parseCsv: 引用符内の改行・""・CRLF', (function () { var p = AC.parseCsv('a,"b\r\nc","d""e"\r\nf,g,h\r\n'); return p.length === 2 && p[0][1] === 'b\r\nc' && p[0][2] === 'd"e' && p[1][2] === 'h'; })(), '');
var gcA = AC.guessColumns(AC.HEADER);
check('guessColumns: atena 形式は自動対応', gcA.format === 'atena' && !gcA.needsMapping && gcA.columns.name.join() === '7,8' && gcA.columns.address.join() === '1,2,3', JSON.stringify(gcA.columns));
var exRows = AC.parseCsv(AC.decodeAuto(sjisBytes).text);
var gcC = AC.guessColumns(exRows[0]);
check('guessColumns: 独自見出しは needsMapping・候補列と推測', gcC.needsMapping && gcC.columns === null && gcC.candidates.length === 4 && gcC.suggest.name[0] === 0 && gcC.suggest.postal[0] === 2, JSON.stringify(gcC));
var cols = { name: [0], company: [1], postal: [2], address: [3] };
var atenaRows = [{ id: 'a', row: mk({ name: '山田 太郎' }).row }, { id: 'z', row: mk({ name: '佐藤 次郎', company: '無関係社', postal: '9999999' }).row }, { id: 'k', row: mk({ name: '山田 太郎', company: '他社', postal: '1111111' }).row }];
var mt = AC.matchExisting(atenaRows, exRows.slice(1), cols);
check('照合（Shift-JIS）: 重複候補が出る（name+postal と name+company）', mt.some(function (x) { return x.id === 'a' && x.by === 'name+postal'; }) && mt.some(function (x) { return x.id === 'a' && x.by === 'name+company'; }) && !mt.some(function (x) { return x.id === 'z'; }) && !mt.some(function (x) { return x.id === 'k'; }), JSON.stringify(mt));
var u8 = Buffer.from('\uFEFF"氏名","会社名","郵便番号","住所"\r\n"ＹＡＭＡＤＡ　髙橋","テスト商事","","x"\r\n"高橋　一郎","","〒１００－０００１","x"\r\n', 'utf8');
var exU = AC.parseCsv(AC.decodeAuto(u8).text);
var mt2 = AC.matchExisting([{ id: 'p', row: mk({ name: '高橋 一郎' }).row }, { id: 'q', row: mk({ name: '髙橋 一郎', postal: '100-0001' }).row }], exU.slice(1), { name: [0], company: [1], postal: [2], address: [3] });
check('照合（UTF-8）: 旧字体・全角半角・ハイフンを正規化して一致', mt2.some(function (x) { return x.id === 'p' && x.by === 'name+postal'; }) && mt2.some(function (x) { return x.id === 'q' && x.by === 'name+postal'; }), JSON.stringify(mt2));
var atenaFileRows = AC.parseCsv(decodeSjis(f[0].bytes));
var recs = atenaFileRows.slice(1).map(function (rw, i) { var o = {}; AC.HEADER.forEach(function (h, j) { o[h] = rw[j]; }); return { id: i, row: o }; });
var mt3 = AC.matchExisting(recs, atenaFileRows.slice(1), AC.guessColumns(atenaFileRows[0]).columns);
check('照合（atena形式で自己照合）で全行ヒット', [0, 1, 2].every(function (i) { return mt3.some(function (x) { return x.id === i; }); }), JSON.stringify(mt3));

console.log('\n' + (fails ? 'FAILED: ' + fails + ' / ' + nChecks : 'ALL PASS（' + nChecks + ' 件）'));
process.exit(fails ? 1 : 0);
