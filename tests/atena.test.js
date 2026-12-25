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
check('通常: 住所の3分割・英数とハイフンは半角', r.row['住所１'] === '東京都千代田区千代田' && r.row['住所２'] === '1-2-3' && r.row['住所３'] === 'テストビル5F', JSON.stringify(r.row));
var emptyCols = true;
['部署','役職名','姓','名','敬称'].forEach(function (p) { '２３４５６'.split('').forEach(function (d) { if (r.row[p + d] !== '') emptyCols = false; }); });
check('連名2〜6人目は全て空', emptyCols, '');
check('先頭0の郵便番号', mk({ postal: '〒０６０－０００１', pref: '北海道', city: '札幌市中央区', address: '北1条西2丁目' }).row['郵便番号'] === '0600001', '');
check('郵便番号 全角・ハイフンなし', mk({ postal: '１００００１１' }).row['郵便番号'] === '1000011', '');
check('郵便番号 POSTAL_HYPHEN 切替（opts）', AC.buildAtena(base, { postalHyphen: true }).row['郵便番号'] === '100-0001' && AC.POSTAL_HYPHEN === false, '');
check('郵便番号なし → review', has(mk({ postal: '' }), 'postal-invalid') && mk({ postal: '' }).status === 'review', '');
check('郵便番号 6桁 → review', has(mk({ postal: '100-001' }), 'postal-invalid'), '');
var nb = mk({ address: '千代田1-2-3' });
check('建物なし: 住所３空・ok', nb.row['住所３'] === '' && nb.status === 'ok' && nb.row['住所２'] === '1-2-3', JSON.stringify(nb.row));
check('address に pref/city 含む場合も重複しない', mk({ address: '東京都千代田区千代田1-2-3 テストビル' }).row['住所１'] === '東京都千代田区千代田', '');
check('丁目・番地・号', mk({ pref: '大阪府', city: '大阪市北区', address: '梅田3丁目1番1号 大阪ステーションビル' }).row['住所２'] === '3丁目1番1号', JSON.stringify(mk({ pref: '大阪府', city: '大阪市北区', address: '梅田3丁目1番1号 大阪ステーションビル' }).row));
check('漢数字丁目＋算用数字番地', mk({ address: '銀座七丁目12-3' }).row['住所２'] === '七丁目12-3' && mk({ address: '銀座七丁目12-3' }).status === 'ok', '');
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
check('氏名なし＋会社あり → 会社名＋ご担当様', nn.row['会社名'] === 'テスト商事株式会社' && nn.row['姓１'] === 'ご担当' && nn.row['名１'] === '' && nn.row['敬称１'] === '様' && nn.row['部署１'] === '' && nn.row['役職名１'] === '' && nn.status === 'ok', JSON.stringify(nn.row));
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

/* ===== 北海道式の町名内数字・安全弁・checkRow ===== */
var hk = AC.buildAtena({ company: 'テスト商事', name: '山田 太郎', postal: '0600001', pref: '北海道', city: '札幌市中央区', address: '北1条西2-3-4 テストビル5F' });
check('北1条西2-3-4: 3分割・ok', hk.status === 'ok' && hk.row['住所１'] === '北海道札幌市中央区北1条西' && hk.row['住所２'] === '2-3-4' && hk.row['住所３'] === 'テストビル5F', JSON.stringify(hk.row));
var hk2 = AC.splitAddress('北海道', '札幌市中央区', '南3条東1丁目2番3号');
check('南3条東1丁目2番3号', hk2.ok && hk2.a1 === '北海道札幌市中央区南３条東' && hk2.a2 === '１丁目２番３号' && hk2.a3 === '', JSON.stringify(hk2));
var hk3 = AC.splitAddress('北海道', '札幌市北区', '北24条西5丁目1-1');
check('北24条西5丁目1-1（2桁）', hk3.ok && hk3.a1 === '北海道札幌市北区北２４条西' && hk3.a2 === '５丁目１－１', JSON.stringify(hk3));
var hk4 = AC.splitAddress('北海道', '旭川市', '2条通8丁目 ビル');
check('2条通8丁目（条の後ろの通は町名側）', hk4.ok ? hk4.a1.indexOf('２条') > 0 : hk4.reason === 'address-ambiguous', JSON.stringify(hk4));
var dai = AC.splitAddress('岩手県', '盛岡市', '第2地割5番地');
check('第N: 第2地割5番地', dai.ok && dai.a1 === '岩手県盛岡市第２地割' && dai.a2 === '５番地', JSON.stringify(dai));
var bn = AC.splitAddress('東京都', '千代田区', '3番街1-2');
check('N番街は町名側', bn.ok && bn.a1 === '東京都千代田区３番街' && bn.a2 === '１－２', JSON.stringify(bn));
var gs = AC.splitAddress('東京都', '千代田区', '国道246号線1-2');
check('N号線は町名側', gs.ok && gs.a1 === '東京都千代田区国道２４６号線' && gs.a2 === '１－２', JSON.stringify(gs));
['千代田5区1-2', '千代田2階 1-2', '千代田3F', '千代田5ビル1-2'].forEach(function (a) {
  var q = AC.splitAddress('東京都', '千代田区', a);
  check('安全弁: ' + a + ' は ok にならない', !q.ok || (q.a1 + q.a2 + q.a3) === q.normalized && /[０-９]/.test(q.a2), JSON.stringify(q));
});
check('安全弁: 数字直後が条/区以外の文字 → address-ambiguous', AC.splitAddress('東京都', '千代田区', '千代田3F').reason === 'address-ambiguous' && AC.splitAddress('東京都', '千代田区', '千代田5ビル1-2').reason === 'address-ambiguous', '');
check('安全弁: 空白・末尾・番・の・丁の直後は ok', AC.splitAddress('東京都', '千代田区', '千代田1 ビル').ok && AC.splitAddress('東京都', '千代田区', '千代田3').ok && AC.splitAddress('東京都', '千代田区', '千代田1の2の3').ok, '');
var hkRev = mk({ pref: '東京都', city: '千代田区', address: '千代田3F' });
check('安全弁: buildAtena は review', hkRev.status === 'review' && has(hkRev, 'address-ambiguous'), JSON.stringify(hkRev.reasons));
[ '北海道札幌市中央区北１条西２－３－４ テストビル５Ｆ' ].forEach(function (a) { var q = AC.splitAddress('', '', a); check('連結一致（pref空・全住所）', q.ok && q.a1 + q.a2 + q.a3 === q.normalized, JSON.stringify(q)); });

var okRow = mk().row;
var cr = AC.checkRow(okRow);
check('checkRow: 正常行は ok', cr.status === 'ok' && cr.reasons.length === 0 && cr.row['郵便番号'] === '1000001', JSON.stringify(cr));
check('checkRow: 入力を変更しない', (function () { var o = {}; AC.HEADER.forEach(function (h) { o[h] = okRow[h]; }); o['姓１'] = '髙橋'; var s0 = JSON.stringify(o); AC.checkRow(o); return JSON.stringify(o) === s0; })(), '');
function mod(o) { var r = {}; AC.HEADER.forEach(function (h) { r[h] = okRow[h]; }); Object.keys(o).forEach(function (k) { r[k] = o[k]; }); return AC.checkRow(r); }
check('checkRow: 郵便番号7桁でない', has(mod({ '郵便番号': '100001' }), 'postal-invalid') && has(mod({ '郵便番号': '' }), 'postal-invalid'), '');
check('checkRow: 郵便番号 全角・ハイフン付きを正規化', mod({ '郵便番号': '１００－０００１' }).row['郵便番号'] === '1000001' && mod({ '郵便番号': '１００－０００１' }).status === 'ok', '');
check('checkRow: 住所１空', has(mod({ '住所１': '' }), 'address-empty'), '');
check('checkRow: 住所１が都道府県で始まらない', has(mod({ '住所１': '千代田区千代田' }), 'address-no-pref'), '');
check('checkRow: 住所２・住所３に数字なし', has(mod({ '住所２': 'ＡＢ', '住所３': '' }), 'address-no-number') && !has(mod({ '住所２': '1-2', '住所３': '' }), 'address-no-number') && !has(mod({ '住所２': 'ＡＢ' }), 'address-no-number'), '');
check('checkRow: 姓１なし → 氏名なし', has(mod({ '姓１': '' }), 'no-name-no-company'), '');
check('checkRow: 姓１のみ＋様 → 姓名未分割（ご担当は対象外）', has(mod({ '名１': '' }), 'name-split-ambiguous') && !has(mod({ '姓１': 'ご担当', '名１': '' }), 'name-split-ambiguous'), '');
check('checkRow: ご担当で会社名なし → 氏名なし', has(mod({ '会社名': '', '姓１': 'ご担当', '名１': '' }), 'no-name-no-company'), '');
check('checkRow: 変換不能文字', has(mod({ '名１': '太郎😀' }), 'unencodable:😀') && mod({ '名１': '太郎😀' }).status === 'review', '');
check('checkRow: 旧字体を再変換し changes を返す', (function () { var x = mod({ '姓１': '髙橋', '住所３': '﨑ビル' }); return x.row['姓１'] === '高橋' && x.row['住所３'] === '崎ビル' && x.changes.indexOf('髙→高') >= 0 && x.changes.indexOf('﨑→崎') >= 0 && x.status === 'ok'; })(), '');
check('checkRow: NO_CONVERT字は review', has(mod({ '姓１': '嶋田' }), 'variant-ambiguous:嶋'), '');
check('checkRow: 長さ警告（statusは変えない）', (function () { var x = mod({ '会社名': 'あ'.repeat(21) }); return x.status === 'ok' && x.warnings.length === 1; })(), '');
check('checkRow: 欠けた列は空扱い', AC.checkRow({}).status === 'review' && AC.checkRow({}).row['敬称６'] === '', '');

/* ===== 印刷用の体裁 ===== */
function copy(o) { var x = {}; AC.HEADER.forEach(function (h) { x[h] = o[h]; }); return x; }
function lines(x) { return [x.row['住所１'], x.row['住所２'], x.row['住所３']].join('|'); }
var withBld = mk({ address: '千代田1-23-45 テストビル' });
check('建物あり: 17文字以上でも組み替えない', lines(withBld) === '東京都千代田区千代田|1-23-45|テストビル', lines(withBld));
var c16 = mk({ address: '千代田1-2-34' }), c17 = mk({ address: '千代田1-23-45' });
check('建物なし16文字: 組み替えなし', (c16.row['住所１'] + c16.row['住所２']).length === 16 && lines(c16) === '東京都千代田区千代田|1-2-34|' && c16.status === 'ok', lines(c16));
check('建物なし17文字: 都道府県／市区町村と町名／番地', lines(c17) === '東京都|千代田区千代田|1-23-45' && c17.status === 'ok', lines(c17));
check('組み替えた行の src は組み替え前', c17.src['住所１'] === '東京都千代田区千代田' && c17.src['住所２'] === '1-23-45' && c17.src['住所３'] === '', JSON.stringify(c17.src));
var co = mk({ name: '' });
check('会社のみ: 部署・役職は空・ok', co.status === 'ok' && co.row['会社名'] === 'テスト商事株式会社' && co.row['姓１'] === 'ご担当' && co.row['部署１'] === '' && co.row['役職名１'] === '', JSON.stringify(co.row));
var hy = mk({ company: 'テスト-サンプル－ラボ‐社' });
check('会社名のハイフンは「ー」（src は元のまま）', hy.row['会社名'] === 'テストーサンプルーラボー社' && hy.src['会社名'] === 'テスト-サンプル－ラボ‐社', hy.row['会社名']);
check('長音「ー」は住所で変えない', mk({ address: '千代田1-2-3 サンプルタワー' }).row['住所３'] === 'サンプルタワー', '');
var lb = mk({ address: '千代田1-2-3 SAMPLEBUILDINGTOWER' });
check('長い英字ビル名: 注意は出すが要確認にしない', lb.status === 'ok' && lb.warnings.indexOf('kana:住所３') >= 0, JSON.stringify(lb));
check('英字9文字は注意なし', mk({ address: '千代田1-2-3 ABCDEFGHI' }).warnings.indexOf('kana:住所３') < 0, '');
var samples = [mk(), withBld, c16, c17, co, hy, lb, hk, mk({ name: '', pref: '愛知県', city: '名古屋市中区', address: '三の丸1-1-1' })];
check('再計算は冪等: checkRow(row) が同じ行になる', samples.every(function (x) { var y = AC.checkRow(x.row); return AC.HEADER.every(function (h) { return y.row[h] === x.row[h]; }); }), '');
check('checkRow(base.src).row が base.row と一致・状態も同じ', samples.every(function (x) { var y = AC.checkRow(x.src); return y.status === x.status && AC.HEADER.every(function (h) { return y.row[h] === x.row[h]; }); }), '');
function mergeEdit(baseRes, edits) { var m = copy(baseRes.src); Object.keys(edits).forEach(function (k) { m[k] = edits[k]; }); return AC.checkRow(m); }
check('旧形式の全角 edits（住所２だけ）でも町名と番地が残る', lines(mergeEdit(c17, { '住所２': '１－２３－４６' })) === '東京都|千代田区千代田|1-23-46', lines(mergeEdit(c17, { '住所２': '１－２３－４６' })));
check('旧形式の全角 edits（住所１だけ）でも番地が残る', lines(mergeEdit(c17, { '住所１': '東京都千代田区丸の内' })) === '東京都|千代田区丸の内|1-23-45', lines(mergeEdit(c17, { '住所１': '東京都千代田区丸の内' })));
check('旧形式の全角 edits（住所３だけ）でも町名と番地が残る', lines(mergeEdit(c17, { '住所３': 'テストビル５Ｆ' })) === '東京都千代田区千代田|1-23-45|テストビル5F', lines(mergeEdit(c17, { '住所３': 'テストビル５Ｆ' })));
var l2 = mod({ '住所２': '' });
check('住所３あり・住所２なし → 要確認', l2.status === 'review' && has(l2, 'address-line2-empty'), JSON.stringify(l2.reasons));
var on1 = mod({ '会社名': '', '姓１': 'テスト商事', '名１': '', '敬称１': '御中' });
check('御中（会社名が空）→ 会社名へ移して ご担当様', on1.status === 'ok' && on1.row['会社名'] === 'テスト商事' && on1.row['姓１'] === 'ご担当' && on1.row['敬称１'] === '様', JSON.stringify(on1.row));
var on2 = mod({ '会社名': 'テスト-商事', '姓１': 'テスト-商事', '名１': '', '敬称１': '御中' });
check('御中（姓１が会社名と同じ）→ ご担当様', on2.status === 'ok' && on2.row['会社名'] === 'テストー商事' && on2.row['姓１'] === 'ご担当' && on2.row['敬称１'] === '様', JSON.stringify(on2.row));
var on3 = mod({ '会社名': '', '敬称１': '御中', '姓２': '佐藤', '敬称２': '御中' });
check('御中（名１あり）は敬称だけ様・敬称２も様', on3.row['姓１'] === '山田' && on3.row['名１'] === '太郎' && on3.row['会社名'] === '' && on3.row['敬称１'] === '様' && on3.row['敬称２'] === '様', JSON.stringify(on3.row));
var kn = mod({ '住所３': 'ﾃｽﾄﾀﾜｰ３Ｆ－Ａ' });
check('半角カナの建物名は全角カナ・英数とハイフンは半角', kn.row['住所３'] === 'テストタワー3F-A', kn.row['住所３']);
var printRows = samples.concat([on1, on2, on3, kn]).filter(function (x) { return x.status === 'ok'; });
var pf = AC.buildCsvFiles(printRows.map(function (x) { return x.row; }), new Date(2026, 0, 2, 3, 4))[0];
var pp = AC.parseCsv(decodeSjis(pf.bytes));
check('印刷CSV: 35列・CP932・CRLF のまま', pf.bad.length === 0 && pf.bytes[pf.bytes.length - 2] === 13 && pf.bytes[pf.bytes.length - 1] === 10 && pp.length === printRows.length + 1 && pp.every(function (q) { return q.length === 35; }), '');
check('印刷CSV: 「住所３あり・住所２なし」と「御中」が0件', printRows.length > 0 && pp.slice(1).every(function (q) { return !(q[3] && !q[2]); }) && decodeSjis(pf.bytes).indexOf('御中') < 0, '');

/* ===== 照合（ハイフン社名・旧御中形式） ===== */
var exHy = [['テスト-サンプル社', '山田 太郎', ''], ['', 'ご担当', ''], ['', 'テスト商事株式会社', '100-0001'], ['テストーサンプル社', 'ご担当', '']];
var exCols = { company: [0], name: [1], postal: [2] };
var mh = AC.matchExisting([{ id: 'h', row: mk({ company: 'テスト-サンプル社' }).row }, { id: 't', row: co.row }, { id: 'u', row: mk({ company: 'テスト-サンプル社', name: '' }).row }], exHy, exCols);
var hit = function (id, ei, by) { return mh.some(function (x) { return x.id === id && x.existingIndex === ei && x.by === by; }); };
check('照合: ハイフン入り社名が一致する', hit('h', 0, 'name+company'), JSON.stringify(mh));
check('照合: 旧御中形式（姓１が会社名）と ご担当 の行が一致する', hit('t', 2, 'name+postal'), JSON.stringify(mh));
check('照合: ご担当 の行同士は会社名で一致する', hit('u', 3, 'name+company') && !hit('t', 3, 'name+company'), JSON.stringify(mh));

/* ===== 台帳用CSV ===== */
function daicho(entries) {
  var d = AC.buildDaichoCsv(entries, new Date(2026, 11, 26, 9, 5));
  var text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(d.bytes);
  var p = AC.parseCsv(text);
  var objs = p.slice(1).map(function (rw) { var o = {}; p[0].forEach(function (h, i) { o[h] = rw[i]; }); return o; });
  return { d: d, text: text, rows: p, objs: objs };
}
var DH = 'ID,区分,状態,会社名,部署,役職,姓,名,敬称,連名,連名敬称,郵便番号,住所,建物名,印刷用建物名,2027送付,2027受取,2028送付予定,喪中年,データ元,freee取引先ID,名刺ID,住所確認日,備考';
var renmei = mod({ '姓２': '山田', '名２': '花子', '敬称２': '様', '姓３': '山田', '名３': '一郎', '敬称３': 'くん' });
var manual = mod({ '住所１': '東京都', '住所２': '千代田区千代田', '住所３': '１－２－３' });
var badPost = mod({ '郵便番号': '123' });
var da = daicho([
  { id: 'M1', src: hy.src, status: 'ok', note: '' },
  { id: 'M2', src: co.src, status: 'ok', note: '' },
  { id: 'M3', src: renmei.src, status: 'review', note: '理由A；理由B, "C"' },
  { id: 'M4', src: manual.src, status: 'ok', note: '' },
  { id: 'M5', src: c17.src, status: 'ok', note: '' },
  { id: 'M6', src: badPost.src, status: 'review', note: 'x' },
  { id: 'M7', src: withBld.src, status: 'ok', note: '' }
]);
check('台帳: ファイル名と件数', da.d.name === 'daicho_20261226_0905.csv' && da.d.count === 7, da.d.name);
check('台帳: UTF-8 BOM・CRLF', da.d.bytes[0] === 0xEF && da.d.bytes[1] === 0xBB && da.d.bytes[2] === 0xBF && da.d.bytes[da.d.bytes.length - 2] === 13 && da.d.bytes[da.d.bytes.length - 1] === 10 && da.text.split('\r\n').length === 9, '');
check('台帳: 見出し24列・全行24列', da.rows[0].join(',') === DH && da.rows.length === 8 && da.rows.every(function (q) { return q.length === 24; }), da.rows[0].join(','));
var D = da.objs;
check('台帳: 状態・名刺ID・データ元・空欄の列', D[0]['状態'] === '送る' && D[2]['状態'] === '確認中' && D[0]['名刺ID'] === 'M1' && D[0]['データ元'] === '名刺アプリ' && ['ID', '区分', '印刷用建物名', '2027送付', '2027受取', '2028送付予定', '喪中年', 'freee取引先ID', '住所確認日'].every(function (k) { return D[0][k] === ''; }), JSON.stringify(D[0]));
check('台帳: 会社名はハイフン置換前・部署・役職', D[0]['会社名'] === 'テスト-サンプル－ラボ‐社' && D[0]['部署'] === '営業部' && D[0]['役職'] === '部長', JSON.stringify(D[0]));
check('台帳: 郵便番号は 123-4567・不正な値はそのまま', D[0]['郵便番号'] === '100-0001' && D[5]['郵便番号'] === '123', D[0]['郵便番号'] + ' ' + D[5]['郵便番号']);
check('台帳: 会社のみは姓・名・敬称が空欄', D[1]['姓'] === '' && D[1]['名'] === '' && D[1]['敬称'] === '' && D[1]['会社名'] === 'テスト商事株式会社', JSON.stringify(D[1]));
check('台帳: 連名と備考（エスケープ）', D[2]['連名'] === '山田 花子、山田 一郎' && D[2]['連名敬称'] === '様、くん' && D[2]['備考'] === '理由A；理由B, "C"', JSON.stringify(D[2]));
check('台帳: 住所は番地まで・建物名は別の列', D[6]['住所'] === '東京都千代田区千代田1-23-45' && D[6]['建物名'] === 'テストビル', JSON.stringify(D[6]));
check('台帳: 組み替え行と手入力の3分割は住所に番地まで入る', D[4]['住所'] === '東京都千代田区千代田1-23-45' && D[4]['建物名'] === '' && D[3]['住所'] === '東京都千代田区千代田1-2-3' && D[3]['建物名'] === '', JSON.stringify([D[3], D[4]]));

/* ===== 手入力の3分割の判定・御中の残り ===== */
function daichoAddr(a1, a2, a3) { var o = daicho([{ id: 'S', src: mod({ '住所１': a1, '住所２': a2, '住所３': a3 }).src, status: 'ok', note: '' }]).objs[0]; return o['住所'] + '|' + o['建物名']; }
check('台帳: 住所１=都道府県+市区・住所２=町名・住所３=番地 は住所にまとめる', daichoAddr('東京都千代田区', '千代田', '1-2-3') === '東京都千代田区千代田1-2-3|', daichoAddr('東京都千代田区', '千代田', '1-2-3'));
check('台帳: 住所２が「番」で終わるときは住所３を建物名に残す', daichoAddr('東京都千代田区千代田', '1番', '101') === '東京都千代田区千代田1番|101', daichoAddr('東京都千代田区千代田', '1番', '101'));
check('台帳: 住所２が番地なら部屋番号は建物名に残る', daichoAddr('東京都千代田区千代田', '1-2-3', '101') === '東京都千代田区千代田1-2-3|101', daichoAddr('東京都千代田区千代田', '1-2-3', '101'));
var oc = mod({ '会社名': '', '姓１': 'テスト商事御中', '名１': '', '敬称１': '' });
check('敬称以外の列に「御中」が残る → 要確認', oc.status === 'review' && has(oc, 'onchu-remains'), JSON.stringify(oc.reasons));
check('会社名・連名の列の「御中」も要確認', has(mod({ '会社名': 'テスト商事 御中' }), 'onchu-remains') && has(mod({ '姓２': 'テスト御中' }), 'onchu-remains'), '');
check('敬称の「御中」は正規化されるので理由は出ない', !has(on1, 'onchu-remains') && !has(on3, 'onchu-remains'), '');

console.log('\n' + (fails ? 'FAILED: ' + fails + ' / ' + nChecks : 'ALL PASS（' + nChecks + ' 件）'));
process.exit(fails ? 1 : 0);
