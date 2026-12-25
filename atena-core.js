/* 年賀状 宛名CSV（プリントパック atena.csv 形式）用の純粋ロジック（DOM・IndexedDB・fetch には触れない）。
 * ブラウザでは window.AtenaCore、Node では module.exports。
 * 入力は端末内レコード rec.card（company,dept,title,name,postal,pref,city,address）。名刺DBの値は変更しない（出力用コピーだけ作る）。
 * 印刷用の体裁（住所の半角化、会社名のハイフン→ー、長い住所の組み替え、会社のみの宛名の「ご担当」様）は finishRow で最終行にだけ適用し、
 * 適用前の値は戻り値の src に残す（画面の編集・再計算と台帳用CSVで使う）。
 * 検証: tests/atena.test.js */
(function (root) {
  'use strict';
  var AC = {};

  // ---------- 定数 ----------
  AC.POSTAL_HYPHEN = false; // true なら NNN-NNNN。切替はここ1か所だけ
  AC.HEADER_TEXT = '郵便番号,住所１,住所２,住所３,会社名,部署１,役職名１,姓１,名１,敬称１,部署２,役職名２,姓２,名２,敬称２,部署３,役職名３,姓３,名３,敬称３,部署４,役職名４,姓４,名４,敬称４,部署５,役職名５,姓５,名５,敬称５,部署６,役職名６,姓６,名６,敬称６';
  AC.HEADER = AC.HEADER_TEXT.split(',');
  AC.MAX_ROWS_PER_FILE = 3000;
  AC.MOURNING_TAG = '喪中';
  // 長さの目安（プリントパックの公式上限ではない）。超えても status は変えず warnings に出す
  AC.LIMITS = { addr1: 20, addr2: 20, addr3: 20, company: 20, dept: 15, title: 15 };
  // 旧字体・異体字 → 新字体（常用漢字表で旧字体として対応が示されている字、および指示された字だけ）
  AC.VARIANT_MAP = {
    '髙': '高', '邉': '辺', '邊': '辺', '齊': '斉', '𠮷': '吉', '﨑': '崎', '濱': '浜',
    '齋': '斎', '澤': '沢', '廣': '広', '國': '国', '櫻': '桜', '眞': '真', '惠': '恵', '榮': '栄', '德': '徳', '瀨': '瀬',
    '條': '条', '屆': '届', '驛': '駅', '學': '学', '會': '会', '經': '経', '關': '関', '缺': '欠',
    '舊': '旧', '體': '体', '藏': '蔵', '豐': '豊', '實': '実', '當': '当', '萬': '万', '澁': '渋',
    '數': '数', '對': '対', '發': '発', '區': '区', '圖': '図', '營': '営', '圓': '円', '應': '応',
    '擔': '担', '單': '単', '變': '変', '讀': '読', '轉': '転', '鐵': '鉄', '鑛': '鉱', '點': '点',
    '專': '専', '傳': '伝', '價': '価', '號': '号'
  };
  // 別字として使われる／変換先が一つに決まらない字。変換せず、含む宛名を要確認にする
  AC.NO_CONVERT = ['嶋', '嶌', '龍', '藝', '瀧'];
  var PREFS = ['北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県', '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
    '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県',
    '鳥取県', '島根県', '岡山県', '広島県', '山口県', '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県', '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県'];

  function str(v) { return v == null ? '' : String(v); }
  function chars(s) { return Array.from(s); }
  function lenOf(s) { return chars(s).length; }
  function stripWs(s) { return s.replace(/[\s\u3000]+/g, ''); }

  // ---------- 異体字セレクタ・旧字体 ----------
  var VS_RE = /[\uFE00-\uFE0F]|\uDB40[\uDD00-\uDDEF]/g; // U+FE00-FE0F, U+E0100-E01EF
  function stripVS(s) { return s.replace(VS_RE, ''); }
  // 戻り値 {text, changes:['髙→高',...], ambiguous:['嶋',...]}
  function applyVariants(s) {
    s = stripVS(str(s));
    var out = '', changes = [], amb = [];
    chars(s).forEach(function (c) {
      if (Object.prototype.hasOwnProperty.call(AC.VARIANT_MAP, c)) {
        var to = AC.VARIANT_MAP[c];
        out += to;
        var k = c + '→' + to;
        if (changes.indexOf(k) < 0) changes.push(k);
      } else {
        if (AC.NO_CONVERT.indexOf(c) >= 0 && amb.indexOf(c) < 0) amb.push(c);
        out += c;
      }
    });
    return { text: out, changes: changes, ambiguous: amb };
  }

  // ---------- CP932 エンコーダー（検証済みコード。初回に1度だけ生成） ----------
  const buildCp932Map=()=>{
    const m=new Map(),d=new TextDecoder('shift_jis',{fatal:true});
    for(let i=0;i<0x80;i++)m.set(String.fromCharCode(i),[i]);
    for(let i=0xA1;i<=0xDF;i++)m.set(d.decode(new Uint8Array([i])),[i]);
    for(let h=0x81;h<=0xFC;h++){
      if((h>=0xA0&&h<=0xDF)||h===0xED||h===0xEE||(h>=0xF0&&h<=0xF9))continue;
      for(let l=0x40;l<=0xFC;l++){
        if(l===0x7F)continue;
        let c;try{c=d.decode(new Uint8Array([h,l]))}catch(e){continue}
        if([...c].length===1&&!m.has(c))m.set(c,[h,l]);
      }
    }
    return m;
  };
  const CP932_NORM={'\u301C':'\uFF5E','\u2212':'\uFF0D','\u2014':'\u2015','\u2016':'\u2225'};
  const encodeCp932=(s,map)=>{
    const out=[],bad=[];
    for(let c of s){c=CP932_NORM[c]||c;const b=map.get(c);if(b)out.push(...b);else bad.push(c)}
    return{bytes:new Uint8Array(out),bad};
  };
  var _cp932Map = null;
  function getCp932Map() { if (!_cp932Map) _cp932Map = buildCp932Map(); return _cp932Map; }
  AC.getCp932Map = getCp932Map; AC.encodeCp932 = function (s, map) { return encodeCp932(s, map || getCp932Map()); };

  // ---------- 全角化（住所用） ----------
  var HYPHENS = /[\-\u2010\u2011\u2012\u2013\u2014\u2015\u2212\uFF0D\uFF70]/g; // 半角-、各種ダッシュ、全角－、半角ｰ
  function toFullWidthAddr(s) {
    s = str(s).replace(/[\uFF61-\uFF9F]+/g, function (m) { return m.normalize('NFKC'); }); // 半角カナ→全角カナ
    s = s.replace(/[A-Za-z0-9]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) + 0xFEE0); });
    return s.replace(HYPHENS, '－');
  }

  // ---------- 印刷用の体裁（最終行） ----------
  var TANTOU = 'ご担当'; // 氏名のない会社宛の姓１（敬称は様）
  // 住所: 半角カナ→全角カナ、全角英数→半角、ハイフン類→'-'（長音ー U+30FC は変えない）
  function toPrintAddr(s) {
    s = str(s).replace(/[\uFF61-\uFF9F]+/g, function (m) { return m.normalize('NFKC'); });
    s = s.replace(/[Ａ-Ｚａ-ｚ０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); });
    return s.replace(/[\-\u2010-\u2015\u2212\uFF0D]/g, '-');
  }
  // 「御中」は印刷行に残さない（row を直接更新）
  function normalizeOnchu(row) {
    ['２', '３', '４', '５', '６'].forEach(function (d) { if (row['敬称' + d].indexOf('御中') >= 0) row['敬称' + d] = '様'; });
    if (row['敬称１'].indexOf('御中') < 0) return;
    row['敬称１'] = '様';
    if (!row['会社名']) {
      if (row['姓１'] && row['姓１'] !== TANTOU && !row['名１']) { row['会社名'] = row['姓１']; row['姓１'] = TANTOU; }
    } else if (row['姓１'] === row['会社名']) row['姓１'] = TANTOU;
  }

  // ---------- 郵便番号 ----------
  function normalizePostal(v, hyphen) {
    var d = str(v).replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }).replace(/\D/g, '');
    if (d.length !== 7) return { value: d, ok: false };
    return { value: hyphen ? d.slice(0, 3) + '-' + d.slice(3) : d, ok: true };
  }

  // ---------- 住所分割 ----------
  function findPref(s) {
    for (var i = 0; i < PREFS.length; i++) if (s.indexOf(PREFS[i]) === 0) return PREFS[i];
    return '';
  }
  // 元の住所文字列（pref+city+address。address が pref/city を含む場合は重複させない）
  function joinAddress(pref, city, address) {
    pref = str(pref).trim(); city = str(city).trim(); address = str(address).trim();
    var rest = address;
    if (!pref) { var p0 = findPref(rest); if (p0) pref = p0; }
    if (pref && rest.indexOf(pref) === 0) rest = rest.slice(pref.length).replace(/^[\s\u3000]+/, '');
    if (city && rest.indexOf(city) === 0) rest = rest.slice(city.length);
    return pref + city + rest;
  }
  // 戻り値 {a1,a2,a3, ok, reason, normalized}
  function splitAddress(pref, city, address) {
    var joined = joinAddress(pref, city, address);
    var full = toFullWidthAddr(joined);
    var normalized = stripWs(full);
    if (!normalized) return { a1: '', a2: '', a3: '', ok: false, reason: 'address-empty', normalized: '' };
    var p = findPref(full);
    if (!p) return { a1: '', a2: '', a3: '', ok: false, reason: 'address-no-pref', normalized: normalized, full: full };
    var rest = full.slice(p.length);
    // 町名の一部になる数字（北１条西、第２地割、３番街、２号線 など）を読み飛ばす
    var pos = 0, m = null, mm;
    while (true) {
      mm = rest.slice(pos).match(/[０-９]+/);
      if (!mm) { m = null; break; }
      var di = pos + mm.index, dEnd = di + mm[0].length, nx = rest.slice(dEnd);
      var tk = nx.match(/^(条[東西南北]?|番町|番街|区|号線)/);
      if (tk) { pos = dEnd + tk[0].length; continue; }
      if (di > 0 && rest[di - 1] === '第') { pos = dEnd + nx.match(/^[^０-９－\s\u3000]*/)[0].length; continue; }
      m = { index: di, len: mm[0].length }; break;
    }
    if (!m) return { a1: '', a2: '', a3: '', ok: false, reason: 'address-no-number', normalized: normalized, full: full };
    var town = rest.slice(0, m.index), after = rest.slice(m.index);
    var num = '';
    var kj = town.match(/[一二三四五六七八九十〇]+丁目$/); // 漢数字の丁目は番地側へ
    if (kj) { num = kj[0]; town = town.slice(0, town.length - kj[0].length); }
    // 安全弁: 最初の数字の塊の直後が 丁・－・番・の・空白・末尾 以外なら確信なし
    var after1 = after.slice(m.len);
    var safe = after1 === '' || /^[丁－番の\s\u3000]/.test(after1);
    var nm = after.match(/^[０-９－丁目番地号の]+/);
    var chunk = nm[0];
    var trail = chunk.match(/[－の]+$/); // 末尾の区切りは建物側へ戻す
    if (trail) chunk = chunk.slice(0, chunk.length - trail[0].length);
    num += chunk;
    var bld = after.slice(chunk.length);
    var a1 = stripWs(p + town), a2 = stripWs(num), a3 = bld.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
    var res = { a1: a1, a2: a2, a3: a3, ok: true, reason: '', normalized: normalized, full: full };
    if (!safe || !stripWs(town)) { res.ok = false; res.reason = 'address-ambiguous'; return res; }
    if (/^[一二三四五六七八九十〇]/.test(bld)) { res.ok = false; res.reason = 'address-ambiguous'; return res; } // 番地の続きに漢数字
    if (stripWs(a1 + a2 + a3) !== normalized) { res.ok = false; res.reason = 'address-mismatch'; return res; }
    return res;
  }

  // ---------- 宛名 ----------
  function emptyRow() { var r = {}; AC.HEADER.forEach(function (h) { r[h] = ''; }); return r; }

  // 最終行の仕上げ（row を直接更新）。御中の正規化 → 旧字体・異体字変換 → 住所の半角化 → ここで src を控える →
  // 会社名のハイフン→ー → 長い住所の組み替え → 住所チェック・注意 → CP932 変換不能チェック → 長さ警告。戻り値 {changes, src}
  function finishRow(row, reasons, warnings, cp932Map) {
    var changes = [];
    normalizeOnchu(row);
    AC.HEADER.forEach(function (h) {
      var v = applyVariants(row[h]);
      row[h] = v.text;
      v.changes.forEach(function (c) { if (changes.indexOf(c) < 0) changes.push(c); });
      v.ambiguous.forEach(function (c) { var r = 'variant-ambiguous:' + c; if (reasons.indexOf(r) < 0) reasons.push(r); });
    });
    ['住所１', '住所２', '住所３'].forEach(function (h) { row[h] = toPrintAddr(row[h]); });
    var src = {};
    AC.HEADER.forEach(function (h) { src[h] = row[h]; });
    // 縦書きで横棒にするため、会社名のハイフンは長音にする
    row['会社名'] = row['会社名'].replace(/[\-\u2010-\u2015\u2212\uFF0D\uFF70]/g, 'ー');
    // 建物なしで住所１＋住所２が17文字以上 → 住所１=都道府県、住所２=市区町村と町名、住所３=番地
    var pref = findPref(row['住所１']);
    if (!row['住所３'] && row['住所２'] && pref && lenOf(row['住所１'] + row['住所２']) >= 17) {
      var town = row['住所１'].slice(pref.length).replace(/^[\s\u3000]+/, '');
      if (town) { row['住所３'] = row['住所２']; row['住所２'] = town; row['住所１'] = pref; }
    }
    // 敬称以外の列に手入力された「御中」は自動では直さず要確認にする
    if (AC.HEADER.some(function (h) { return !/^住所/.test(h) && row[h].indexOf('御中') >= 0; }) && reasons.indexOf('onchu-remains') < 0) reasons.push('onchu-remains');
    if (row['住所３'] && !row['住所２'] && reasons.indexOf('address-line2-empty') < 0) reasons.push('address-line2-empty');
    if (/[A-Za-z]{10,}/.test(row['住所３'])) warnings.push('kana:住所３');
    var map = cp932Map || getCp932Map();
    AC.HEADER.forEach(function (h) {
      var e = encodeCp932(row[h], map);
      e.bad.forEach(function (c) { var r = 'unencodable:' + c; if (reasons.indexOf(r) < 0) reasons.push(r); });
    });
    var L = AC.LIMITS;
    [['住所１', L.addr1], ['住所２', L.addr2], ['住所３', L.addr3], ['会社名', L.company], ['部署１', L.dept], ['役職名１', L.title]].forEach(function (p) {
      if (lenOf(row[p[0]]) > p[1]) warnings.push('long:' + p[0] + ':' + lenOf(row[p[0]]) + '>' + p[1]);
    });
    return { changes: changes, src: src };
  }

  // 画面で修正された35列行（見出し名→値）を再検証する。戻り値 {row(印刷用), src(組み替え前), status, reasons, warnings, changes}
  function checkRow(input, opts) {
    opts = opts || {};
    var hyphen = opts.postalHyphen !== undefined ? opts.postalHyphen : AC.POSTAL_HYPHEN;
    var row = emptyRow();
    AC.HEADER.forEach(function (h) { row[h] = str(input && input[h]).replace(/\r\n|[\r\n\t]/g, ' ').trim(); });
    var reasons = [], warnings = [];
    var pc = normalizePostal(row['郵便番号'], hyphen);
    if (pc.ok) row['郵便番号'] = pc.value; else reasons.push('postal-invalid');
    var fin = finishRow(row, reasons, warnings, opts.cp932Map);
    // 住所・氏名の検査は最終行に対して行う（番地の数字は住所２か住所３のどちらかにあればよい）
    var a1 = stripWs(row['住所１']);
    if (!a1) reasons.push('address-empty');
    else if (!findPref(a1)) reasons.push('address-no-pref');
    if (a1 && !/[0-9０-９]/.test(row['住所２'] + row['住所３'])) reasons.push('address-no-number');
    if (!row['姓１'] || (row['姓１'] === TANTOU && !row['会社名'])) reasons.push('no-name-no-company');
    else if (row['姓１'] !== TANTOU && !row['名１'] && row['敬称１'] === '様') reasons.push('name-split-ambiguous');
    return { row: row, src: fin.src, status: reasons.length ? 'review' : 'ok', reasons: reasons, warnings: warnings, changes: fin.changes };
  }

  // 副作用なし。戻り値 {row, src, status:'ok'|'review', reasons, warnings, changes}
  function buildAtena(card, opts) {
    opts = opts || {};
    card = card || {};
    var hyphen = opts.postalHyphen !== undefined ? opts.postalHyphen : AC.POSTAL_HYPHEN;
    var reasons = [], warnings = [];
    var row = emptyRow();
    var company = str(card.company).trim(), dept = str(card.dept).trim(), title = str(card.title).trim(), name = str(card.name).trim();

    var pc = normalizePostal(card.postal, hyphen);
    row['郵便番号'] = pc.value;
    if (!pc.ok) reasons.push('postal-invalid');

    var ad = splitAddress(card.pref, card.city, card.address);
    if (ad.ok) { row['住所１'] = ad.a1; row['住所２'] = ad.a2; row['住所３'] = ad.a3; }
    else {
      reasons.push(ad.reason);
      // 参考として全体を住所１に入れておく（確定はしない・要確認）
      row['住所１'] = ad.a1 || ad.full || ''; row['住所２'] = ad.a2; row['住所３'] = ad.a3;
      if (ad.reason !== 'address-empty' && !ad.a1) row['住所１'] = stripWs(ad.full || '');
    }

    if (name) {
      row['会社名'] = company; row['部署１'] = dept; row['役職名１'] = title;
      var parts = name.split(/[\s\u3000]+/).filter(function (x) { return x; });
      if (parts.length === 2) { row['姓１'] = parts[0]; row['名１'] = parts[1]; }
      else if (parts.length > 2) { row['姓１'] = parts[0]; row['名１'] = parts.slice(1).join(' '); reasons.push('name-split-ambiguous'); }
      else { row['姓１'] = name; reasons.push('name-split-ambiguous'); }
      row['敬称１'] = '様';
    } else if (company) {
      row['会社名'] = company; row['姓１'] = TANTOU; row['敬称１'] = '様';
    } else {
      reasons.push('no-name-no-company');
    }

    var fin = finishRow(row, reasons, warnings, opts.cp932Map);

    return { row: row, src: fin.src, status: reasons.length ? 'review' : 'ok', reasons: reasons, warnings: warnings, changes: fin.changes };
  }

  // ---------- 照合用の正規化 ----------
  function matchNorm(s) {
    s = applyVariants(s).text;
    try { s = s.normalize('NFKC'); } catch (e) { /* noop */ }
    s = s.toLowerCase().replace(/[ァ-ヶ]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0x60); });
    return s.replace(/[\s\u3000()\[\]{}<>「」『』【】〔〕\-\u2010-\u2015\u2212\uFF0D]/g, '');
  }
  function digitsOnly(s) {
    return str(s).replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }).replace(/\D/g, '');
  }

  // 重複: 氏名＋会社名 / 氏名＋郵便番号 が一致する名刺グループ。items=[{id, card}]（card だけ持つ要素も可）
  // 戻り値 [{key, ids, by}]
  function findDuplicates(items) {
    var maps = { 'name+company': {}, 'name+postal': {} };
    (items || []).forEach(function (it, i) {
      var c = it.card || it, id = it.id !== undefined ? it.id : i;
      var n = matchNorm(c.name);
      if (!n) return;
      var co = matchNorm(c.company), po = digitsOnly(c.postal);
      if (co) (maps['name+company'][n + '|' + co] = maps['name+company'][n + '|' + co] || []).push(id);
      if (po.length === 7) (maps['name+postal'][n + '|' + po] = maps['name+postal'][n + '|' + po] || []).push(id);
    });
    var out = [];
    Object.keys(maps).forEach(function (by) {
      Object.keys(maps[by]).forEach(function (k) {
        var ids = maps[by][k];
        if (ids.length > 1) out.push({ key: by + ':' + k, by: by, ids: ids });
      });
    });
    return out;
  }
  // entries=[{id, result}]（result は buildAtena の戻り値）。グループに入る宛名を review（'duplicate'）にする（result を直接更新）
  function markDuplicates(entries, groups) {
    var inGroup = {};
    (groups || []).forEach(function (g) { g.ids.forEach(function (id) { inGroup[id] = true; }); });
    (entries || []).forEach(function (e) {
      if (inGroup[e.id] && e.result.reasons.indexOf('duplicate') < 0) { e.result.reasons.push('duplicate'); e.result.status = 'review'; }
    });
    return entries;
  }

  // 喪中タグ判定（rec.crm.tags）
  function hasTag(rec, tag) {
    var t = rec && rec.crm && rec.crm.tags;
    return Array.isArray(t) && t.indexOf(tag) >= 0;
  }
  function isMourning(rec) { return hasTag(rec, AC.MOURNING_TAG); }

  // ---------- CSV ----------
  function csvCell(v) {
    v = str(v).replace(/\r\n|[\r\n\t]/g, ' ');
    return /[,"]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }
  function csvLine(row) { return AC.HEADER.map(function (h) { return csvCell(row[h]); }).join(','); }
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function stamp(now) {
    return now.getFullYear() + p2(now.getMonth() + 1) + p2(now.getDate()) + '_' + p2(now.getHours()) + p2(now.getMinutes());
  }
  // rows=[{見出し名:値,...}]（buildAtena().row）。戻り値 [{name, bytes, bad, count}]。bad は CP932 で表せなかった文字（空であること）
  function buildCsvFiles(rows, now) {
    now = now || new Date();
    rows = rows || [];
    var map = getCp932Map(), files = [], n = AC.MAX_ROWS_PER_FILE;
    var chunks = [];
    for (var i = 0; i < rows.length; i += n) chunks.push(rows.slice(i, i + n));
    if (!chunks.length) chunks.push([]);
    chunks.forEach(function (ch, idx) {
      var text = AC.HEADER_TEXT + '\r\n' + ch.map(function (r) { return csvLine(r) + '\r\n'; }).join('');
      var e = encodeCp932(text, map);
      files.push({
        name: 'atena_' + stamp(now) + (chunks.length > 1 ? '_' + (idx + 1) : '') + '.csv',
        bytes: e.bytes, bad: e.bad, count: ch.length
      });
    });
    return files;
  }

  // ---------- 台帳用CSV（UTF-8 BOM付き・CRLF） ----------
  AC.DAICHO_HEADER = 'ID,区分,状態,会社名,部署,役職,姓,名,敬称,連名,連名敬称,郵便番号,住所,建物名,印刷用建物名,2027送付,2027受取,2028送付予定,喪中年,データ元,freee取引先ID,名刺ID,住所確認日,備考'.split(',');
  // 画面で手入力した3分割（住所１=都道府県から、住所２=町名まで、住所３=番地だけ）は建物名ではない
  function isManualSplit(a1, a2, a3) {
    a1 = stripWs(a1);
    return !!findPref(a1) && !/([0-9０-９]|丁目|番地|番|号)$/.test(stripWs(a2)) &&
      /^[0-9０-９〇一二三四五六七八九十丁目番地号の\-－]+$/.test(stripWs(a3));
  }
  function daichoRow(e) {
    var s = e.src || {}, g = function (k) { return str(s[k]); };
    var tantou = g('姓１') === TANTOU;
    var names = [], honors = [];
    ['２', '３', '４', '５', '６'].forEach(function (d) {
      var n = (g('姓' + d) + ' ' + g('名' + d)).trim();
      if (n) { names.push(n); honors.push(g('敬称' + d)); }
    });
    var pc = normalizePostal(g('郵便番号'), true);
    var addr = g('住所１') + g('住所２'), bld = g('住所３');
    if (isManualSplit(g('住所１'), g('住所２'), bld)) { addr += bld; bld = ''; }
    return {
      '状態': e.status === 'ok' ? '送る' : '確認中', '会社名': g('会社名'), '部署': g('部署１'), '役職': g('役職名１'),
      '姓': tantou ? '' : g('姓１'), '名': tantou ? '' : g('名１'), '敬称': tantou ? '' : g('敬称１'),
      '連名': names.join('、'), '連名敬称': honors.join('、'), '郵便番号': pc.ok ? pc.value : g('郵便番号'),
      '住所': addr, '建物名': bld, 'データ元': '名刺アプリ', '名刺ID': str(e.id), '備考': str(e.note)
    };
  }
  // entries=[{id, src, status, note}]（除外は呼び出し側で除く）。戻り値 {name, bytes, count}
  function buildDaichoCsv(entries, now) {
    now = now || new Date();
    entries = entries || [];
    var text = '\uFEFF' + AC.DAICHO_HEADER.join(',') + '\r\n' + entries.map(function (e) {
      var r = daichoRow(e);
      return AC.DAICHO_HEADER.map(function (h) { return csvCell(r[h]); }).join(',') + '\r\n';
    }).join('');
    return { name: 'daicho_' + stamp(now) + '.csv', bytes: new TextEncoder().encode(text), count: entries.length };
  }

  // ---------- 既存リスト照合（端末内のみ・保存/送信しない） ----------
  // 戻り値 {text, encoding:'utf-8'|'shift_jis'}
  function decodeAuto(bytes) {
    try {
      var t = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1);
      return { text: t, encoding: 'utf-8' };
    } catch (e) {
      return { text: new TextDecoder('shift_jis').decode(bytes), encoding: 'shift_jis' };
    }
  }
  // 引用符・埋め込み改行・CRLF 対応。戻り値 string[][]（末尾の空行は除く）
  function parseCsv(text) {
    text = str(text);
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    var rows = [], row = [], cell = '', q = false, i = 0, n = text.length, c;
    while (i < n) {
      c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i += 2; continue; } q = false; i++; continue; }
        cell += c; i++; continue;
      }
      if (c === '"') { q = true; i++; continue; }
      if (c === ',') { row.push(cell); cell = ''; i++; continue; }
      if (c === '\r' || c === '\n') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); cell = ''; rows.push(row); row = []; i++; continue;
      }
      cell += c; i++;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(function (r) { return !(r.length === 1 && r[0] === ''); });
  }
  // 戻り値 {format:'atena'|'custom', needsMapping, columns:{name:[idx],company:[idx],postal:[idx],address:[idx]}|null, candidates:[{index,label}], suggest}
  function guessColumns(headerRow) {
    var h = (headerRow || []).map(function (x) { return str(x).replace(/^\uFEFF/, '').trim(); });
    var same = h.length === AC.HEADER.length && AC.HEADER.every(function (x, i) { return x === h[i]; });
    var cand = h.map(function (label, index) { return { index: index, label: label }; });
    if (same) {
      var ix = function (k) { return AC.HEADER.indexOf(k); };
      return { format: 'atena', needsMapping: false, candidates: cand,
        columns: { name: [ix('姓１'), ix('名１')], company: [ix('会社名')], postal: [ix('郵便番号')], address: [ix('住所１'), ix('住所２'), ix('住所３')] } };
    }
    var find = function (re) { for (var i = 0; i < h.length; i++) if (re.test(h[i])) return [i]; return []; };
    return { format: 'custom', needsMapping: true, columns: null, candidates: cand,
      suggest: { name: find(/氏名|名前|宛名|お名前/), company: find(/会社|社名|法人|団体/), postal: find(/郵便|〒|ZIP/i), address: find(/住所|所在地/) } };
  }
  // atenaRows=[{id,row}]（または row だけ）、existingRows=string[][]（データ行のみ）、columns=guessColumns().columns
  // 氏名＋郵便番号 または 氏名＋会社名 が一致する重複候補 [{id, atenaIndex, existingIndex, by}]
  // 印刷行は会社名のハイフンが「ー」になるため、比較では「ー」も無視する。氏名のない会社宛は会社名を氏名として扱う
  function matchExisting(atenaRows, existingRows, columns) {
    var cell = function (r, idxs) { return (idxs || []).map(function (i) { return str(r[i]); }).join(''); };
    var byPostal = {}, byCompany = {};
    var norm = function (s) { return matchNorm(s).replace(/ー/g, ''); };
    (existingRows || []).forEach(function (r, ei) {
      var name = stripWs(cell(r, columns.name)), company = cell(r, columns.company);
      var n = norm((!name || name === TANTOU) && stripWs(company) ? company : name);
      if (!n) return;
      var po = digitsOnly(cell(r, columns.postal)), co = norm(company);
      if (po.length === 7) (byPostal[n + '|' + po] = byPostal[n + '|' + po] || []).push(ei);
      if (co) (byCompany[n + '|' + co] = byCompany[n + '|' + co] || []).push(ei);
    });
    var out = [];
    (atenaRows || []).forEach(function (it, ai) {
      var row = it.row || it, id = it.id !== undefined ? it.id : ai;
      var n = norm(row['姓１'] === TANTOU ? row['会社名'] : str(row['姓１']) + str(row['名１']));
      if (!n) return;
      var po = digitsOnly(row['郵便番号']), co = norm(row['会社名']);
      var seen = {};
      var add = function (list, by) { (list || []).forEach(function (ei) { var k = ei + by; if (!seen[k]) { seen[k] = 1; out.push({ id: id, atenaIndex: ai, existingIndex: ei, by: by }); } }); };
      if (po.length === 7) add(byPostal[n + '|' + po], 'name+postal');
      if (co) add(byCompany[n + '|' + co], 'name+company');
    });
    return out;
  }

  AC.buildAtena = buildAtena; AC.checkRow = checkRow; AC.splitAddress = splitAddress; AC.joinAddress = joinAddress; AC.normalizePostal = normalizePostal;
  AC.applyVariants = applyVariants; AC.toFullWidthAddr = toFullWidthAddr; AC.matchNorm = matchNorm;
  AC.findDuplicates = findDuplicates; AC.markDuplicates = markDuplicates; AC.hasTag = hasTag; AC.isMourning = isMourning;
  AC.csvCell = csvCell; AC.buildCsvFiles = buildCsvFiles; AC.buildDaichoCsv = buildDaichoCsv;
  AC.decodeAuto = decodeAuto; AC.parseCsv = parseCsv; AC.guessColumns = guessColumns; AC.matchExisting = matchExisting;

  if (typeof module !== 'undefined' && module.exports) module.exports = AC; else root.AtenaCore = AC;
})(typeof self !== 'undefined' ? self : this);
