// E2E（ヘッドレス Chrome）: 年賀状 宛名CSV 画面（#atena）。GAS への POST は mock_gas.js（合成データ）。本番にはログインしない。
// 実行: node tests/e2e/atena_view.spec.js
'use strict';
var fs = require('fs');
var os = require('os');
var path = require('path');
var C = require('./e2e_common.js');
var createMock = require('./mock_gas.js').createMock;
var AC = require('../../atena-core.js');
var sleep = C.sleep, waitFor = C.waitFor;
var fails = 0, nChecks = 0;
function check(name, ok, detail) { nChecks++; if (!ok) fails++; console.log((ok ? 'OK  ' : 'NG  ') + name + (ok ? '' : ' -> ' + String(detail).slice(0, 600))); }

// 架空データ（実在の個人名・会社名は使わない）
var FIX = {
  M00001: { name: '山田 太郎', company: 'テスト商事株式会社', dept: '営業部', title: '部長', postal: '100-0001', pref: '東京都', city: '千代田区', address: '千代田1-2-3 テストビル5F' },       // 普通
  M00002: { name: '鈴木 花子', company: 'サンプル工業', dept: '', title: '', postal: '5300001', pref: '大阪府', city: '大阪市北区', address: '梅田' },                                     // 番地なし → 要確認
  M00003: { name: '喪中 一郎', company: 'ダミー社', dept: '', title: '', postal: '1500001', pref: '東京都', city: '渋谷区', address: '神宮前1-1-1' },                                  // 喪中
  M00004: { name: '佐藤 次郎', company: 'ＡＢＣ商会', dept: '', title: '', postal: '0600001', pref: '北海道', city: '札幌市中央区', address: '北1条西2-3-4 テストビル5F' },          // 重複（先頭0・北海道）
  M00005: { name: '佐藤　次郎', company: 'ABC商会', dept: '', title: '', postal: '060-0001', pref: '北海道', city: '札幌市中央区', address: '北1条西2-3-4' },                       // 重複
  M00006: { name: '', company: 'ナシ氏名株式会社', dept: '', title: '', postal: '4600001', pref: '愛知県', city: '名古屋市中区', address: '三の丸1-1-1' },                            // 氏名なし → ご担当様（建物なし17文字 → 組み替え）
  M00007: { name: '髙橋 一郎', company: '', dept: '', title: '', postal: '9800001', pref: '宮城県', city: '仙台市青葉区', address: '中央1-1-1' }                                       // 髙橋
};
var NO_API_WRITE = C.WRITES;

(async function main() {
  var server = await C.startServer();
  var base = 'http://127.0.0.1:' + server.address().port + '/';
  var browser;
  try { browser = await C.launch(); } catch (e) { console.log('NG  ブラウザ起動: ' + e.message); process.exit(1); }
  var tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atena-e2e-'));
  try {
    var mock = createMock(300);
    Object.keys(FIX).forEach(function (id) {
      Object.assign(mock.st.recs[id].card, FIX[id]);
      mock.st.recs[id].crm.tags = ['年賀状' + (new Date().getFullYear() + 1)].concat(id === 'M00003' ? ['喪中'] : []);
    });
    var state = { offline: false, abortWrites: false, delay: 0, served: 0 };
    var context = await browser.newContext({ viewport: { width: 375, height: 800 }, acceptDownloads: true });
    await C.seedToken(context);
    await C.routeGas(context, mock, state);
    var page = await context.newPage();
    var errors = [];
    page.on('console', function (m) { if (m.type() === 'error' && !/Failed to load resource|ERR_/.test(m.text())) errors.push(m.text()); });
    page.on('pageerror', function (e) { errors.push('pageerror: ' + e.message); });
    var ev = function (fn, arg) { return page.evaluate(fn, arg); };
    var openAtena = async function () {
      await ev(function () { location.hash = '#atena'; });
      await waitFor(function () { return ev(function () { return document.querySelectorAll('#atList .at-item').length > 0; }); }, 15000, '宛名一覧');
    };
    var counts = function () { return ev(function () { return ['atCntOk', 'atCntReview', 'atCntEx'].map(function (i) { return +document.getElementById(i).textContent; }); }); };
    await page.goto(base);
    await waitFor(function () { return ev(function () { return document.querySelectorAll('#eightList .erow').length > 0 && LF.ready; }); }, 30000, '一覧');

    // 入口カード
    check('ホームに「年賀状 宛名CSV」の入口がある', await ev(function () { return /年賀状 宛名CSV/.test(document.getElementById('entryAtena').textContent); }), '');
    await ev(function () { document.getElementById('entryAtena').click(); });
    await waitFor(function () { return ev(function () { return location.hash === '#atena' && !document.getElementById('view-atena').hidden; }); }, 5000, '入口から遷移');
    await waitFor(function () { return ev(function () { return document.querySelectorAll('#atList .at-item').length > 0; }); }, 15000, '宛名一覧');
    var mark = mock.st.log.length; // これ以降の通信を監視する

    // (a) 件数
    var c = await counts();
    check('(a) 件数 出力OK/要確認/除外 = 3/3/1 : ' + c.join('/'), c.join('/') === '3/3/1', c.join('/'));
    check('(a) 喪中は除外件数と名前が画面に出る', await ev(function () { var t = document.getElementById('atMourn').textContent; return !document.getElementById('atMourn').hidden && /1件/.test(t) && /喪中 一郎/.test(t); }), '');
    check('(a) 要確認が先頭に並ぶ', await ev(function () { var k = [].map.call(document.querySelectorAll('#atList .at-item'), function (e) { return e.className.replace('at-item ', ''); }); var firstOk = k.indexOf('ok'); return firstOk > 0 && k.slice(0, firstOk).every(function (x) { return x === 'review'; }) && k.slice(0, firstOk).length === 3; }), '');
    var heads = await ev(function () { return [].map.call(document.querySelectorAll('#atList .at-item'), function (e) { return e.getAttribute('data-id') + ':' + e.className.replace('at-item ', '') + ':' + e.querySelector('.at-head').textContent; }); });
    var h = function (id) { return heads.filter(function (x) { return x.indexOf(id + ':') === 0; })[0] || ''; };
    check('(a) 髙橋 は「髙→高」変換が表示され出力OK', /ok:/.test(h('M00007')) && /髙→高/.test(h('M00007')) && /高橋/.test(h('M00007')), h('M00007'));
    check('(a) 番地なしは要確認・理由が日本語', /review:/.test(h('M00002')) && /番地（数字）が見つかりません/.test(h('M00002')), h('M00002'));
    check('(a) 氏名なしは会社名＋ご担当様で出力OK', /ok:/.test(h('M00006')) && /ご担当 様/.test(h('M00006')) && !/御中/.test(h('M00006')), h('M00006'));
    check('(a) 建物なしで長い住所は 1行目=都道府県＋町名・2行目=番地', /1行目: 愛知県名古屋市中区三の丸（12文字）/.test(h('M00006')) && /2行目: 1-1-1/.test(h('M00006')), h('M00006'));
    check('(a) 年の初期値は今日の年+1', await ev(function () { var y = String(new Date().getFullYear() + 1); return document.getElementById('atYear').value === y && document.getElementById('eightNengaYear').value === y; }), '');
    check('(a) 北海道 N条 は住所を正しく分けて表示（〒先頭0）', /〒0600001/.test(h('M00004')) && /1行目: 北海道札幌市中央区北1条西2-3-4/.test(h('M00004')) && /2行目: テストビル5F/.test(h('M00004')), h('M00004'));
    check('(a) 重複は要確認＋重複グループが表示される', /review:/.test(h('M00004')) && /重複の可能性/.test(h('M00004')) && (await ev(function () { return document.querySelectorAll('#atDup .at-dup').length >= 1; })), h('M00004'));
    check('(a) スマホ幅(375px)で横スクロールが出ない', await ev(function () { return document.documentElement.scrollWidth <= window.innerWidth + 1; }), await ev(function () { return document.documentElement.scrollWidth; }));

    // 重複で残す方を選ぶ
    await ev(function () { document.querySelector('#atDup input[type=radio][value="M00004"]').click(); });
    c = await counts();
    check('重複: 一方を選ぶと他方が除外・件数 OK4/要確認1/除外2: ' + c.join('/'), c.join('/') === '4/1/2', c.join('/'));
    await sleep(100);

    // 組み替えが起きる行を画面で編集しても町名が残る（入力欄は組み替え前の値）
    var row6 = '#atList .at-item[data-id="M00006"]';
    await ev(function () { document.querySelector('#atList .at-item[data-id="M00006"] button[data-act=edit]').click(); });
    check('組み替え行の入力欄は組み替え前の値', (await page.inputValue(row6 + ' input[data-col="住所１"]')) === '愛知県名古屋市中区三の丸' && (await page.inputValue(row6 + ' input[data-col="住所２"]')) === '1-1-1' && (await page.inputValue(row6 + ' input[data-col="住所３"]')) === '', '');
    await page.fill(row6 + ' input[data-col="住所２"]', '1-1-2');
    var head6 = await ev(function () { return document.querySelector('#atList .at-item[data-id="M00006"] .at-head').textContent; });
    check('組み替え行を編集しても町名が残る', /1行目: 愛知県名古屋市中区三の丸（12文字）/.test(head6) && /2行目: 1-1-2/.test(head6), head6);
    await ev(function () { document.querySelector('#atList .at-item[data-id="M00006"] button[data-act=reset]').click(); });
    await ev(function () { document.querySelector('#atList .at-item[data-id="M00006"] button[data-act=edit]').click(); });

    // (b) 編集 → リロード後も保持
    await ev(function () { document.querySelector('#atList .at-item[data-id="M00002"] button[data-act=edit]').click(); });
    check('編集: 主要10列＋折りたたみ25列＝全35列の入力欄', await ev(function () { return document.querySelectorAll('#atList .at-item[data-id="M00002"] input[data-col]').length === 35 && document.querySelectorAll('#atList .at-item[data-id="M00002"] details input').length === 25; }), '');
    await page.fill('#atList .at-item[data-id="M00002"] input[data-col="住所２"]', '１－２－３');
    await page.fill('#atList .at-item[data-id="M00002"] input[data-col="住所１"]', '大阪府大阪市北区梅田');
    c = await counts();
    check('(b) 修正すると入力のたびに再判定され 要確認→出力OK: ' + c.join('/'), c.join('/') === '5/0/2', c.join('/'));
    await page.fill('#atList .at-item[data-id="M00002"] input[data-col="会社名"]', '髙島屋サンプル');
    check('修正行の旧字体も再変換して表示（髙→高）', await ev(function () { return /髙→高/.test(document.querySelector('#atList .at-item[data-id="M00002"] .at-head').textContent); }), '');
    await page.fill('#atList .at-item[data-id="M00002"] input[data-col="会社名"]', 'サンプル工業');
    await ev(function () { document.querySelector('#atList .at-item[data-id="M00005"] button[data-act=ex]').click(); }); // 個別除外の切替（解除→戻す）
    await ev(function () { document.querySelector('#atList .at-item[data-id="M00005"] button[data-act=ex]').click(); });
    await waitFor(function () { return ev(function () {
      return new Promise(function (resolve) {
        lf2Open().then(function (db) { var rq = db.transaction('atena', 'readonly').objectStore('atena').getAll(); rq.onsuccess = function () { var m = {}; rq.result.forEach(function (r) { m[r.id] = r; }); resolve(m.M00002 && m.M00002.edits['住所２'] === '１－２－３' && m.M00005 && m.M00005.excluded === true && m.M00004 && m.M00004.keepChoice === true); }; });
      }); }); }, 8000, 'IndexedDB atena に保存');
    check('(b) IndexedDB「atena」に {id, edits, excluded, keepChoice} で保存された', true, '');
    await page.reload();
    await waitFor(function () { return ev(function () { return LF.ready; }); }, 30000, '再読込');
    await openAtena();
    c = await counts();
    check('(b) リロード後も修正・除外・重複の選択が残る: ' + c.join('/'), c.join('/') === '5/0/2', c.join('/'));
    await ev(function () { document.querySelector('#atList .at-item[data-id="M00002"] button[data-act=edit]').click(); });
    check('(b) 修正した入力値が復元される', await ev(function () { return document.querySelector('#atList .at-item[data-id="M00002"] input[data-col="住所２"]').value === '１－２－３'; }), '');
    check('名刺DB(端末内レコード)の住所は書き換わっていない', await ev(function () { return LF.recs.M00002.card.address === '梅田'; }), '');
    check('サーバー側の名刺も未変更', mock.st.recs.M00002.card.address === '梅田', '');

    // 既存リスト照合（Shift-JIS・独自見出し）
    var exCsv = Buffer.from(AC.encodeCp932('氏名,会社,〒,所在地\r\n"山田 太郎",テスト商事株式会社,100-0001,東京都\r\n高橋　一郎,,980-0001,宮城県\r\n', AC.getCp932Map()).bytes);
    await page.setInputFiles('#atFile', { name: 'list2026.csv', mimeType: 'text/csv', buffer: exCsv });
    await waitFor(function () { return ev(function () { return !!document.querySelector('#atMap select[data-k=name]'); }); }, 5000, '列選択');
    await ev(function () { document.getElementById('atRunMatch').click(); });
    var nm = await ev(function () { return document.querySelectorAll('#atMatch .at-mrow').length; });
    check('照合: 見出しが違うと列を選ばせ、旧字体を同一視して重複候補2件: ' + nm, nm === 2, nm);
    check('照合: 初期は除外しない（チェックなし）', await ev(function () { return [].every.call(document.querySelectorAll('#atMatch input[type=checkbox]'), function (x) { return !x.checked; }); }), '');
    await ev(function () { document.querySelector('#atMatch input[data-mid="M00001"]').click(); });
    c = await counts();
    check('照合: チェックした宛名が除外に入る: ' + c.join('/'), c.join('/') === '4/0/3', c.join('/'));
    await ev(function () { document.querySelector('#atMatch input[data-mid="M00001"]').click(); });

    // (d) 先頭1件だけテスト出力
    var dl = page.waitForEvent('download', { timeout: 10000 });
    await ev(function () { document.getElementById('atOutTest').click(); });
    var d = await dl, tmpFile = path.join(tmpDir, 'dl.csv');
    await d.saveAs(tmpFile);
    var bytes = fs.readFileSync(tmpFile);
    fs.unlinkSync(tmpFile);
    var text = new TextDecoder('shift_jis').decode(bytes);
    var parsed = AC.parseCsv(text);
    check('(d) ファイル名 atena_YYYYMMDD_HHmm.csv: ' + d.suggestedFilename(), /^atena_\d{8}_\d{4}\.csv$/.test(d.suggestedFilename()), d.suggestedFilename());
    check('(d) BOMなし・CRLF・見出し236バイト', !(bytes[0] === 0xEF && bytes[1] === 0xBB) && bytes[bytes.length - 2] === 13 && bytes[bytes.length - 1] === 10 && Buffer.from(AC.encodeCp932(AC.HEADER_TEXT + '\r\n').bytes).equals(bytes.slice(0, 236)), '');
    check('(d) CP932で読み直すと全行35列・見出し＋1件', parsed.length === 2 && parsed.every(function (r) { return r.length === 35; }), parsed.map(function (r) { return r.length; }).join());
    check('(d) UTF-8として解釈すると失敗する（CP932で保存）', (function () { try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return false; } catch (e) { return true; } })(), '');
    check('(d) 出力後の案内文「Excelで開いて保存し直さず、そのままアップロード」', await ev(function () { return /Excelで開いて保存し直さず、そのままアップロードしてください/.test(document.getElementById('atOutMsg').textContent); }), '');
    // OK分すべて
    dl = page.waitForEvent('download', { timeout: 10000 });
    await ev(function () { document.getElementById('atOutAll').click(); });
    d = await dl; await d.saveAs(tmpFile);
    var all = AC.parseCsv(new TextDecoder('shift_jis').decode(fs.readFileSync(tmpFile)));
    fs.unlinkSync(tmpFile);
    check('OK分出力: 見出し＋OK件数(5)・全行35列・郵便番号の先頭0が残る・旧字体が残らない', all.length === 6 && all.every(function (r) { return r.length === 35; }) && all.some(function (r) { return r[0] === '0600001'; }) && !/[髙﨑]/.test(all.join(',')), all.length);

    // 台帳用CSV（除外以外の OK と要確認）
    dl = page.waitForEvent('download', { timeout: 10000 });
    await ev(function () { document.getElementById('atOutDaicho').click(); });
    d = await dl; await d.saveAs(tmpFile);
    var db = fs.readFileSync(tmpFile);
    fs.unlinkSync(tmpFile);
    var daicho = AC.parseCsv(new TextDecoder('utf-8', { fatal: true }).decode(db));
    check('台帳: ファイル名 daicho_YYYYMMDD_HHmm.csv: ' + d.suggestedFilename(), /^daicho_\d{8}_\d{4}\.csv$/.test(d.suggestedFilename()), d.suggestedFilename());
    check('台帳: UTF-8 BOM・CRLF・全行24列・見出し＋5件', db[0] === 0xEF && db[1] === 0xBB && db[2] === 0xBF && db[db.length - 2] === 13 && db[db.length - 1] === 10 && daicho.length === 6 && daicho.every(function (r) { return r.length === 24; }), daicho.map(function (r) { return r.length; }).join());
    check('台帳: 出力後の案内', await ev(function () { return /台帳用CSV: 5件/.test(document.getElementById('atOutMsg').textContent); }), '');

    // (c) 書き込み系の通信が無いこと
    var writes = mock.st.log.slice(mark).filter(function (x) { return NO_API_WRITE.indexOf(x.action) >= 0; });
    check('(c) 年賀状画面の操作中に名刺DB更新系の通信が0件（全通信 ' + (mock.st.log.length - mark) + ' 件中）', writes.length === 0, JSON.stringify(writes.map(function (x) { return x.action; })));
    check('(c) 出力用データは localStorage に保存されていない', await ev(function () { var s = ''; for (var i = 0; i < localStorage.length; i++) s += localStorage.key(i) + '=' + localStorage.getItem(localStorage.key(i)); return s.indexOf('佐藤') < 0 && s.indexOf('1-2-3') < 0; }), '');

    // (e) 他画面
    var views = [['一覧', '#home'], ['検索結果', '#search'], ['詳細', '#person/M00001'], ['新着', '#new'], ['確認トレイ', '#tray'], ['設定', '#settings']];
    for (var i = 0; i < views.length; i++) {
      await ev(function (hh) { location.hash = hh; }, views[i][1]);
      await sleep(400);
      var vis = await ev(function () { return [].filter.call(document.querySelectorAll('section[data-view]'), function (s) { return !s.hidden; }).map(function (s) { return s.getAttribute('data-view'); }).join(); });
      check('(e) ' + views[i][0] + ' が開く（' + vis + '）', !!vis, vis);
    }
    await ev(function () { location.hash = '#person/M00001'; });
    await sleep(300);
    check('(e) 詳細にタグ編集欄がある', await ev(function () { return !!document.querySelector('#view-person .taginput'); }), '');
    await ev(function () { location.hash = '#home'; });
    await sleep(200);
    await ev(function () { document.getElementById('scanFab').click(); });
    await waitFor(function () { return ev(function () { return !!document.getElementById('scStart'); }); }, 5000, '撮影設定');
    await ev(function () { document.getElementById('scStart').click(); });
    await sleep(800);
    check('(e) 名刺撮影(#scan)画面が開く', await ev(function () { return location.hash === '#scan' && !document.getElementById('view-scan').hidden; }), await ev(function () { return location.hash; }));
    await ev(function () { location.hash = '#home'; });
    await sleep(300);
    check('(e) 全画面でコンソールエラー 0 件', errors.length === 0, errors.join(' | '));

    // (f) 既存データ消去（ログアウト・失効時の消去対象）
    var before = await ev(function () { return new Promise(function (res) { lf2Open().then(function (db) { var r = db.transaction('atena', 'readonly').objectStore('atena').count(); r.onsuccess = function () { res(r.result); }; }); }); });
    await ev(function () { return lf2ClearData_(); });
    var after = await ev(function () { return new Promise(function (res) { lf2Open().then(function (db) { var r = db.transaction('atena', 'readonly').objectStore('atena').count(); r.onsuccess = function () { res(r.result); }; }); }); });
    check('(f) lf2ClearData_ 後に atena ストアが空（前 ' + before + ' 件 → 後 ' + after + ' 件）', before > 0 && after === 0, before + '/' + after);
    await context.close();
  } catch (e) {
    check('E2E の実行', false, e && e.stack ? e.stack : e);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    await browser.close(); server.close();
  }
  console.log('check 数: ' + nChecks);
  console.log(fails ? '\nFAILED: ' + fails : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})();
