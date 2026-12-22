/* ローカルファースト用の純粋ロジック（DOM・IndexedDB・fetch には触れない）。
 * ブラウザでは window.LFCore、Node では module.exports。
 * 端末内レコード(rec) = sync のレコードを既定値で埋めたもの＋検索用の正規化文字列 s / m。
 * 各関数は src/Code.js の対応する関数と同じ結果になるように作っている（tests/lf_core_test.js で突き合わせ）。 */
(function (root) {
  'use strict';
  var LF = {};

  LF.QUICK_TAGS = ['守成クラブ', '経営者', '要フォロー', '花需要', '法人ギフト', 'EC', 'IT', 'AI', '業務効率化', '販売代理店候補', '協業候補', '紹介者'];
  LF.CRM_FIELDS = ['importance', 'relationship', 'tags', 'needs', 'canIntroduce', 'wantIntroduce', 'nextAction', 'nextActionDate', 'memo'];
  LF.SNS_PLATFORM_COL = { facebook: 'facebookUrl', instagram: 'instagramUrl', linkedin: 'linkedinUrl', x: 'xUrl', youtube: 'youtubeUrl', other: 'otherSnsUrl' };
  LF.FOLLOW_TAG = '要フォロー';
  LF.NICKNAME_MAX = 50;
  LF.BULK_TAGS_MAX = 100;
  var SNS_DOMAIN_RULES = {
    facebook: /(^|\.)facebook\.com$|(^|\.)fb\.com$/i,
    instagram: /(^|\.)instagram\.com$/i,
    linkedin: /(^|\.)linkedin\.com$/i,
    x: /(^|\.)x\.com$|(^|\.)twitter\.com$/i,
    youtube: /(^|\.)youtube\.com$|(^|\.)youtu\.be$/i
  };
  var CARD_KEYS = ['company', 'dept', 'title', 'roleLevel', 'name', 'industry', 'email', 'postal', 'pref', 'city', 'address',
    'telCompany', 'mobile', 'fax', 'url', 'exchanged', 'importedAt', 'batchId', 'biko'];
  var SNS_KEYS = ['facebookUrl', 'instagramUrl', 'linkedinUrl', 'xUrl', 'youtubeUrl', 'otherSnsUrl', 'lineUrl', 'snsCheckedAt'];
  var RESULT_LIMIT = 200;

  function str(v) { return v == null ? '' : String(v); }

  // ---------- 正規化・日付 ----------
  // NFKC → 小文字化 → カタカナをひらがなに → 空白・ハイフン・括弧を除去（index.html の eightNormalize と同一）
  var STRIP_RE = /[\s　()\[\]{}<>「」『』【】〔〕〈〉《》\-‐-―−－]/g;
  function normalize(s) {
    s = str(s);
    try { s = s.normalize('NFKC'); } catch (e) { /* noop */ }
    s = s.toLowerCase().replace(/[ァ-ヶ]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0x60); });
    return s.replace(STRIP_RE, '');
  }
  function queryWords(q) {
    return str(q).split(/[\s　]+/).map(normalize).filter(function (w) { return w; });
  }
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  // Date / 区切り文字つき文字列 → 'yyyy-MM-dd'。不正は ''（isoDate_ の文字列部分）
  function isoDate(v) {
    if (v instanceof Date) {
      var t = v.getTime();
      if (isNaN(t)) return '';
      var j = new Date(t + 9 * 3600000);
      return j.getUTCFullYear() + '-' + p2(j.getUTCMonth() + 1) + '-' + p2(j.getUTCDate());
    }
    var s = str(v).trim();
    if (!s) return '';
    var m = s.match(/^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})$/);
    if (!m) return '';
    var y = parseInt(m[1], 10), mo = parseInt(m[2], 10), da = parseInt(m[3], 10);
    if (mo < 1 || mo > 12 || da < 1 || da > 31) return '';
    var dt = new Date(Date.UTC(y, mo - 1, da));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== da) return '';
    return y + '-' + p2(mo) + '-' + p2(da);
  }
  function addDaysIso(iso, days) {
    var a = iso.split('-');
    var d = new Date(Date.UTC(parseInt(a[0], 10), parseInt(a[1], 10) - 1, parseInt(a[2], 10)));
    d.setUTCDate(d.getUTCDate() + days);
    return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate());
  }
  function formatContactLabel(eventName, iso) {
    var ymd = '';
    var parts = str(iso).split('-');
    if (parts.length === 3 && parts[0].length === 4) ymd = parts[0].slice(2) + parts[1] + parts[2];
    var name = str(eventName).trim();
    return name ? (name + ' ' + ymd) : ymd;
  }
  // 区切りを「、」に統一。NICKNAME_MAX 超は null
  function normalizeNickname(v) {
    var s = str(v).replace(/[，､,]/g, '、').trim();
    s = s.replace(/\s*、\s*/g, '、').replace(/、{2,}/g, '、').replace(/^、|、$/g, '').trim();
    return s.length > LF.NICKNAME_MAX ? null : s;
  }
  function parseTags(v) {
    var arr = Array.isArray(v) ? v : str(v).split(',');
    return arr.map(function (x) { return str(x).trim(); }).filter(function (x) { return x; });
  }
  function normalizeTags(v) {
    var seen = {}, out = [];
    parseTags(v).forEach(function (t) { if (!seen[t]) { seen[t] = true; out.push(t); } });
    return out;
  }
  // bulkTags の一括タグ: 配列でもカンマ区切りでも、カンマで分けて trim・空除去・重複除去した配列にする（サーバーの bulkTagsList_ と同じ）
  function bulkTagList(v) { return normalizeTags(Array.isArray(v) ? v.join(',') : v); }
  // 集合演算: 既存タグの順を保ち、remove は所持分だけ削除、add は未所持だけ末尾に追加。add と remove に同じタグがあれば残す。再適用しても結果は同じ
  function bulkTagsApply(cur, add, remove) {
    var a = {}, rm = {}, have = {};
    add.forEach(function (t) { a[t] = true; });
    remove.forEach(function (t) { rm[t] = true; });
    var out = cur.filter(function (t) { return !rm[t] || a[t]; });
    out.forEach(function (t) { have[t] = true; });
    add.forEach(function (t) { if (!have[t]) { have[t] = true; out.push(t); } });
    return out;
  }
  function digits(v) { return str(v).replace(/\D/g, ''); }
  function pad2s(n) { return p2(n); }

  // ---------- レコード ----------
  function defaultCrm() {
    return { organized: false, importance: '', relationship: '', tags: [], needs: '', canIntroduce: '', wantIntroduce: '', nextAction: '', nextActionDate: '', memo: '', nickname: '' };
  }
  function expandRec(srv) {
    var rec = { id: srv.id, rev: srv.rev || 0 };
    var card = { id: srv.id };
    CARD_KEYS.forEach(function (k) { card[k] = str(srv.card && srv.card[k]); });
    rec.card = card;
    var crm = defaultCrm(), sc = srv.crm || {};
    Object.keys(crm).forEach(function (k) {
      if (!(k in sc)) return;
      if (k === 'organized') crm.organized = !!sc.organized;
      else if (k === 'tags') crm.tags = Array.isArray(sc.tags) ? sc.tags.slice() : [];
      else crm[k] = str(sc[k]);
    });
    rec.crm = crm;
    var sns = {};
    SNS_KEYS.forEach(function (k) { sns[k] = str(srv.sns && srv.sns[k]); });
    rec.sns = sns;
    rec.histories = (srv.histories || []).map(function (h) {
      var o = { contactDate: str(h.contactDate), eventName: str(h.eventName), contactType: str(h.contactType), memo: str(h.memo),
        followUp: !!h.followUp, followDate: str(h.followDate), createdAt: str(h.createdAt) };
      o.label = formatContactLabel(o.eventName, o.contactDate);
      if (h.id) o.id = str(h.id); // 接触履歴の行 id（サーバーが採番済みのものだけ。無ければ match の組で特定する）
      return o;
    });
    rec.th = str(srv.th);
    rec.img = srv.img || 0;
    var km = card.biko.match(/かな:(.*)$/);
    rec.kana = km ? km[1].trim() : '';
    return indexRec(rec);
  }
  function uniqueEvents(rec) {
    var seen = {}, names = [];
    rec.histories.forEach(function (h) {
      var en = str(h.eventName).trim();
      if (en && !seen[en]) { seen[en] = true; names.push(en); }
    });
    return names;
  }
  // 検索用の正規化文字列。同期時・変更時に1回だけ作って保存する（検索のたびには作らない）
  function indexRec(rec) {
    var c = rec.card, crm = rec.crm;
    var parts = [c.name, c.company, c.title, rec.kana, c.email, c.pref + c.city, c.industry];
    parts.push(digits(c.telCompany), digits(c.mobile));
    uniqueEvents(rec).join(' ').split(' ').forEach(function (x) { parts.push(x); });
    crm.tags.forEach(function (t) { parts.push(t); });
    if (crm.nickname) crm.nickname.split('、').forEach(function (x) { parts.push(x); });
    rec.s = parts.map(normalize).join(' ');
    var m = [];
    rec.histories.forEach(function (h) { m.push(normalize(h.memo + ' ' + h.eventName)); });
    ['memo', 'needs', 'nextAction', 'nickname'].forEach(function (f) { if (crm[f]) m.push(normalize(crm[f])); });
    rec.m = m.join(' ');
    return rec;
  }
  // 一覧の1行（eightAllItems の要素）
  function listItem(rec) {
    var c = rec.card;
    return {
      id: rec.id, name: c.name, company: c.company, title: c.title, exchangedAt: c.exchanged, thumbFileId: rec.th,
      kana: rec.kana, email: c.email, tel: (digits(c.telCompany) + ' ' + digits(c.mobile)).trim(), addr: c.pref + c.city,
      industry: c.industry, events: uniqueEvents(rec).join(' '), tags: rec.crm.tags, nickname: rec.crm.nickname, _s: rec.s
    };
  }
  function matchItems(items, words, tag, memoSet) {
    if (!words.length && !tag) return items;
    var n = words.length;
    return items.filter(function (it) {
      if (tag && !(it.tags && it.tags.indexOf(tag) >= 0)) return false;
      if (!n) return true;
      var s = it._s || '', i = 0;
      for (; i < n; i++) { if (s.indexOf(words[i]) < 0) break; }
      return i === n || !!(memoSet && memoSet[it.id]);
    });
  }
  function searchMemo(recs, q, limit) {
    limit = limit || RESULT_LIMIT;
    var words = queryWords(q);
    if (!words.length) return { ids: [], limited: false };
    var ids = [], limited = false;
    for (var i = 0; i < recs.length; i++) {
      var r = recs[i];
      if (r.deleted || !r.m) continue;
      var ok = true;
      for (var k = 0; k < words.length; k++) { if (r.m.indexOf(words[k]) < 0) { ok = false; break; } }
      if (!ok) continue;
      if (ids.length >= limit) { limited = true; break; }
      ids.push(r.id);
    }
    return { ids: ids, limited: limited };
  }
  function personData(rec) {
    return { card: rec.card, crm: rec.crm, sns: rec.sns, histories: rec.histories };
  }

  // ---------- 集計・検索 ----------
  function followDue(rec, today) {
    var crm = rec.crm;
    var nd = isoDate(crm.nextActionDate);
    if (nd && nd <= today) return true;
    if (crm.tags.indexOf(LF.FOLLOW_TAG) >= 0) return true;
    return rec.histories.some(function (h) {
      if (!h.followUp) return false;
      var fd = isoDate(h.followDate);
      return !!fd && fd <= today;
    });
  }
  function live(recs) { return recs.filter(function (r) { return !r.deleted; }); }
  function stats(recs, today) {
    var days = 7, windowStart = addDaysIso(today, -(days - 1));
    var total = 0, newCount = 0, unorg = 0, follow = 0;
    recs.forEach(function (r) {
      if (r.deleted) return;
      total++;
      var iso = isoDate(r.card.importedAt);
      if (iso && iso >= windowStart && iso <= today) { newCount++; if (!r.crm.organized) unorg++; }
      if (followDue(r, today)) follow++;
    });
    return { total: total, newCount: newCount, unorganizedCount: unorg, followCount: follow, days: days };
  }
  function lastEvent(rec) { return rec.histories.length ? rec.histories[0].label : ''; }
  function newCards(recs, opts, today) {
    opts = opts || {};
    var days = parseInt(opts.days, 10);
    if ([1, 3, 7, 30].indexOf(days) < 0) days = 7;
    var onlyUnorg = !!opts.onlyUnorganized;
    var windowStart = addDaysIso(today, -(days - 1));
    var matched = [];
    recs.forEach(function (r) {
      if (r.deleted) return;
      var iso = isoDate(r.card.importedAt);
      if (!iso || iso < windowStart || iso > today) return;
      var organized = !!r.crm.organized;
      if (onlyUnorg && organized) return;
      var c = r.card;
      matched.push({ iso: iso, id: r.id, summary: {
        id: r.id, name: c.name, company: c.company, dept: c.dept, title: c.title, roleLevel: c.roleLevel, industry: c.industry,
        importedAt: iso, exchanged: c.exchanged, batchId: c.batchId, organized: organized, tags: r.crm.tags,
        snsChecked: !!r.sns.snsCheckedAt.trim(), lastEvent: lastEvent(r)
      } });
    });
    matched.sort(function (a, b) {
      if (a.iso !== b.iso) return a.iso < b.iso ? 1 : -1;
      return a.id < b.id ? 1 : (a.id > b.id ? -1 : 0);
    });
    return { count: matched.length, days: days, items: matched.map(function (m) { return m.summary; }) };
  }
  function searchCards(recs, q, today, limit) {
    q = q || {};
    limit = limit || RESULT_LIMIT;
    var kw = str(q.keyword).trim().toLowerCase();
    var pref = q.pref || '', ind = q.industry || '', role = q.roleLevel || '';
    var eventName = str(q.eventName).trim().toLowerCase();
    var from = str(q.contactFrom).trim(), to = str(q.contactTo).trim();
    var tag = str(q.tag).trim();
    var fdue = !!q.followDue;
    var hits = [];
    for (var i = 0; i < recs.length; i++) {
      var r = recs[i];
      if (r.deleted) continue;
      var c = r.card;
      if (pref && c.pref !== pref) continue;
      if (ind && c.industry !== ind) continue;
      if (role && c.roleLevel !== role) continue;
      if (kw) {
        var blob = [c.company, c.name, c.address, c.email, c.dept, c.title].join(' ').toLowerCase();
        if (blob.indexOf(kw) < 0) continue;
      }
      if (eventName || from || to) {
        var any = r.histories.some(function (h) {
          if (eventName && h.eventName.toLowerCase().indexOf(eventName) < 0) return false;
          if (from && h.contactDate < from) return false;
          if (to && h.contactDate > to) return false;
          return true;
        });
        if (!any) continue;
      }
      if (tag && r.crm.tags.indexOf(tag) < 0) continue;
      if (fdue && !followDue(r, today)) continue;
      hits.push(r);
      if (hits.length >= limit) break;
    }
    var items = hits.map(function (r) {
      var c = r.card;
      return { id: r.id, company: c.company, dept: c.dept, title: c.title, roleLevel: c.roleLevel, name: c.name, industry: c.industry,
        email: c.email, pref: c.pref, address: c.address, telCompany: c.telCompany, mobile: c.mobile, url: c.url, exchanged: c.exchanged,
        tags: r.crm.tags, lastEvent: lastEvent(r) };
    });
    return { count: items.length, limited: hits.length >= limit, items: items };
  }
  function sortByCount(o) {
    return Object.keys(o).sort(function (a, b) { return o[b] - o[a]; }).map(function (k) { return { name: k, count: o[k] }; });
  }
  function filters(recs) {
    var prefs = {}, inds = {}, roles = {}, total = 0;
    recs.forEach(function (r) {
      if (r.deleted) return;
      total++;
      var c = r.card;
      if (c.pref) prefs[c.pref] = (prefs[c.pref] || 0) + 1;
      if (c.industry) inds[c.industry] = (inds[c.industry] || 0) + 1;
      if (c.roleLevel) roles[c.roleLevel] = (roles[c.roleLevel] || 0) + 1;
    });
    return { total: total, prefs: sortByCount(prefs), industries: sortByCount(inds), roles: sortByCount(roles) };
  }
  function tags(recs, quickTags) {
    quickTags = quickTags || LF.QUICK_TAGS;
    var counts = {};
    recs.forEach(function (r) { if (!r.deleted) r.crm.tags.forEach(function (t) { counts[t] = (counts[t] || 0) + 1; }); });
    var items = quickTags.map(function (t) { return { name: t, count: counts[t] || 0, quick: true }; });
    var extra = Object.keys(counts).filter(function (t) { return quickTags.indexOf(t) < 0; });
    extra.sort(function (a, b) { return counts[b] - counts[a] || (a < b ? -1 : 1); });
    extra.forEach(function (t) { items.push({ name: t, count: counts[t], quick: false }); });
    return { items: items };
  }
  function eventNames(recs) {
    var counts = {}, latest = {};
    recs.forEach(function (r) {
      if (r.deleted) return;
      r.histories.forEach(function (h) {
        var name = h.eventName.trim();
        if (!name) return;
        counts[name] = (counts[name] || 0) + 1;
        if (!latest[name] || h.contactDate > latest[name]) latest[name] = h.contactDate;
      });
    });
    var items = Object.keys(counts).map(function (name) { return { name: name, count: counts[name] }; });
    items.sort(function (a, b) {
      if (a.count !== b.count) return b.count - a.count;
      var la = latest[a.name] || '', lb = latest[b.name] || '';
      if (la !== lb) return la < lb ? 1 : -1;
      return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
    });
    return { items: items.slice(0, 30) };
  }

  // ---------- 一括設定 ----------
  function bulkTargets(recs, opts, today) {
    opts = opts || {};
    var days = parseInt(opts.days, 10);
    if (!(days > 0)) days = 7;
    var windowStart = addDaysIso(today, -(days - 1));
    var batchId = opts.batchId ? str(opts.batchId).trim() : '';
    var inWindow = function (r) {
      if (r.deleted) return false;
      if (batchId) return r.card.batchId === batchId;
      var iso = isoDate(r.card.importedAt);
      return !!iso && iso >= windowStart && iso <= today;
    };
    if (opts.scope === 'ids') {
      var idSet = {};
      (opts.ids || []).forEach(function (x) { idSet[str(x)] = true; });
      return recs.filter(function (r) { return idSet[r.id] && !r.deleted; });
    }
    if (opts.scope === 'unset') {
      return recs.filter(function (r) { return inWindow(r) && r.card.exchanged.trim() === ''; });
    }
    return recs.filter(inWindow);
  }
  function hasHistory(rec, iso, eventName, type) {
    return rec.histories.some(function (h) { return h.contactDate === iso && h.eventName === eventName && h.contactType === type; });
  }
  function bulkPreview(targets, opts) {
    opts = opts || {};
    var iso = isoDate(opts.date), eventName = str(opts.eventName).trim();
    var will = 0, already = 0;
    targets.forEach(function (r) {
      var raw = r.card.exchanged.trim();
      if (raw !== '' && isoDate(r.card.exchanged) !== iso) will++;
      if (hasHistory(r, iso, eventName, '名刺交換')) already++;
    });
    return { targetCount: targets.length, willOverwriteCount: will, alreadyHistoryCount: already, targetIds: targets.map(function (r) { return r.id; }) };
  }
  function snsSearchLinks(rec) {
    var query = (rec.card.name.trim() + ' ' + rec.card.company.trim()).trim();
    var defs = [
      { platform: 'facebook', label: 'Facebook', native: 'https://www.facebook.com/search/top?q=' },
      { platform: 'instagram', label: 'Instagram', native: null },
      { platform: 'linkedin', label: 'LinkedIn', native: 'https://www.linkedin.com/search/results/all/?keywords=' },
      { platform: 'x', label: 'X', native: 'https://x.com/search?q=' }
    ];
    return { query: query, links: defs.map(function (d) {
      return { platform: d.platform, label: d.label, google: 'https://www.google.com/search?q=' + encodeURIComponent(query + ' ' + d.label),
        native: d.native === null ? null : (d.native + encodeURIComponent(query)) };
    }) };
  }

  // ---------- 書き込み操作 ----------
  // 送信前に端末側で弾く（サーバーと同じ規則）。OK なら null
  function validateOp(action, body) {
    body = body || {};
    if (action === 'savePerson') {
      var nd = body.crm && body.crm.nextActionDate != null ? str(body.crm.nextActionDate).trim() : '';
      if (nd && !isoDate(nd)) return 'bad_date';
      return null;
    }
    if (action === 'updateNickname') return normalizeNickname(body.nickname) === null ? 'too_long' : null;
    if (action === 'addContact') return isoDate(body.contactDate) ? null : 'bad_date';
    if (action === 'updateHistory') {
      if (!str(body.contactId || body.id).trim()) return 'missing_id';
      return histFields(body.fields).error || null;
    }
    if (action === 'updateExchange') return isoDate(body.exchanged) ? null : 'bad_date';
    if (action === 'snsSave') {
      var platform = str(body.platform).trim(), url = str(body.url).trim();
      if (LF.SNS_PLATFORM_COL[platform] === undefined) return 'bad_platform';
      if (!/^https:\/\//i.test(url)) return 'bad_url';
      if (platform !== 'other') {
        var hm = url.match(/^https:\/\/([^\/]+)/i);
        var host = hm ? hm[1].toLowerCase() : '';
        if (!SNS_DOMAIN_RULES[platform].test(host)) return 'bad_domain';
      }
      return null;
    }
    if (action === 'bulkContactApply') {
      if (!isoDate(body.date)) return 'bad_date';
      if (!str(body.eventName).trim()) return 'bad_event';
      if (!Array.isArray(body.ids) || !body.ids.length) return 'missing_ids';
      return null;
    }
    if (action === 'deleteCards' || action === 'restoreCards') {
      return Array.isArray(body.ids) && body.ids.length ? null : 'missing_ids';
    }
    if (action === 'bulkTags') {
      if (!Array.isArray(body.ids) || !body.ids.length) return 'missing_ids';
      if (body.ids.length > LF.BULK_TAGS_MAX) return 'too_many';
      if (!bulkTagList(body.add).length && !bulkTagList(body.remove).length) return 'no_tags';
      return null;
    }
    return null;
  }
  // updateHistory の fields の検証・正規化（サーバーの updateHistory_ と同じ規則）。{error} か {upd}
  var HIST_EVENT_MAX = 100, HIST_TYPE_MAX = 50, HIST_MEMO_MAX = 2000;
  function histFields(f) {
    if (!f || typeof f !== 'object') return { error: 'no_fields' };
    var has = function (k) { return Object.prototype.hasOwnProperty.call(f, k); };
    var upd = {}, v;
    if (has('contactDate')) { v = isoDate(f.contactDate); if (!v) return { error: 'bad_date' }; upd.contactDate = v; }
    if (has('eventName')) { v = str(f.eventName).trim(); if (v.length > HIST_EVENT_MAX) return { error: 'too_long' }; upd.eventName = v; }
    if (has('contactType')) { v = str(f.contactType).trim() || 'その他'; if (v.length > HIST_TYPE_MAX) return { error: 'too_long' }; upd.contactType = v; }
    if (has('memo')) { v = str(f.memo).trim(); if (v.length > HIST_MEMO_MAX) return { error: 'too_long' }; upd.memo = v; }
    if (has('followUp')) upd.followUp = !!f.followUp;
    if (has('followDate')) { v = f.followDate ? isoDate(f.followDate) : ''; if (f.followDate && !v) return { error: 'bad_date' }; upd.followDate = v; }
    if (!Object.keys(upd).length) return { error: 'no_fields' };
    return { upd: upd };
  }
  // 対象の履歴（rec.histories の要素）。hid 一致 → 無ければ match の組（contactDate + eventName + contactType + createdAt）。サーバーと同じ
  function findHistory(rec, hid, match) {
    var i, hs = rec.histories;
    if (hid) { for (i = 0; i < hs.length; i++) { if (hs[i].id === hid) return hs[i]; } }
    if (!match || typeof match !== 'object') return null;
    var md = isoDate(match.contactDate) || str(match.contactDate);
    for (i = 0; i < hs.length; i++) {
      var h = hs[i];
      if (h.contactDate === md && h.eventName === str(match.eventName) && h.contactType === str(match.contactType) && h.createdAt === str(match.createdAt)) return h;
    }
    return null;
  }
  function sortHistories(rec) {
    rec.histories.sort(function (a, b) {
      if (a.contactDate !== b.contactDate) return a.contactDate < b.contactDate ? 1 : -1;
      return a.createdAt < b.createdAt ? 1 : (a.createdAt > b.createdAt ? -1 : 0);
    });
  }
  // map: id → 端末内レコード。サーバーの各 action と同じ変更を端末内レコードに行う。変更したレコードは indexRec し直す
  function applyOp(map, action, body, now) {
    body = body || {};
    var changed = [];
    var touch = function (rec) { indexRec(rec); changed.push(rec.id); };
    var one = function (id) { var r = map[id]; return r && !r.deleted ? r : null; };
    var id, rec;
    if (action === 'savePerson') {
      id = str(body.id).trim(); rec = one(id);
      if (!rec) return { ids: [], error: 'not_found' };
      var ci = body.crm || {};
      LF.CRM_FIELDS.forEach(function (k) {
        if (!Object.prototype.hasOwnProperty.call(ci, k)) return;
        if (k === 'tags') rec.crm.tags = normalizeTags(ci.tags);
        else if (k === 'nextActionDate') { var v = str(ci.nextActionDate).trim(); rec.crm.nextActionDate = v ? isoDate(v) : ''; }
        else rec.crm[k] = str(ci[k]);
      });
      rec.crm.organized = Object.prototype.hasOwnProperty.call(body, 'organized') ? !!body.organized : true;
      touch(rec); return { ids: changed };
    }
    if (action === 'updateNickname') {
      id = str(body.contactId || body.id).trim(); rec = one(id);
      if (!rec) return { ids: [], error: 'not_found' };
      var nick = normalizeNickname(body.nickname);
      if (nick === null) return { ids: [], error: 'too_long' };
      rec.crm.nickname = nick; touch(rec); return { ids: changed };
    }
    if (action === 'markOrganized') {
      id = str(body.id).trim(); rec = one(id);
      if (!rec) return { ids: [], error: 'not_found' };
      rec.crm.organized = !!body.organized; touch(rec); return { ids: changed };
    }
    if (action === 'snsMarkChecked') {
      id = str(body.id).trim(); rec = one(id);
      if (!rec) return { ids: [], error: 'not_found' };
      rec.sns.snsCheckedAt = now; touch(rec); return { ids: changed };
    }
    if (action === 'snsSave' || action === 'snsRemove') {
      id = str(body.id).trim(); rec = one(id);
      if (!rec) return { ids: [], error: 'not_found' };
      var col = LF.SNS_PLATFORM_COL[str(body.platform).trim()];
      if (col === undefined) return { ids: [], error: 'bad_platform' };
      if (action === 'snsSave') { rec.sns[col] = str(body.url).trim(); rec.sns.snsCheckedAt = now; }
      else rec.sns[col] = '';
      touch(rec); return { ids: changed };
    }
    if (action === 'addContact') {
      id = str(body.id).trim(); rec = one(id);
      if (!rec) return { ids: [], error: 'not_found' };
      var iso = isoDate(body.contactDate);
      if (!iso) return { ids: [], error: 'bad_date' };
      var ev = str(body.eventName).trim(), type = str(body.contactType).trim() || 'その他';
      if (hasHistory(rec, iso, ev, type)) return { ids: [], duplicate: true };
      rec.histories.push({ contactDate: iso, eventName: ev, contactType: type, memo: str(body.memo).trim(), followUp: !!body.followUp,
        followDate: body.followDate ? isoDate(body.followDate) : '', createdAt: now, label: formatContactLabel(ev, iso) });
      sortHistories(rec);
      touch(rec); return { ids: changed, label: formatContactLabel(ev, iso) };
    }
    if (action === 'updateHistory') {
      id = str(body.contactId || body.id).trim(); rec = one(id);
      if (!rec) return { ids: [], error: 'not_found' };
      var hf = histFields(body.fields);
      if (hf.error) return { ids: [], error: hf.error };
      var h0 = findHistory(rec, str(body.hid).trim(), body.match);
      if (!h0) return { ids: [], error: 'history_not_found' };
      var origDate = h0.contactDate, origType = h0.contactType;
      Object.keys(hf.upd).forEach(function (k) { h0[k] = hf.upd[k]; });
      h0.label = formatContactLabel(h0.eventName, h0.contactDate);
      var exchangedUpdated = false;
      if (body.alsoExchanged && hf.upd.contactDate && hf.upd.contactDate !== origDate && origType === '名刺交換' && origDate && isoDate(rec.card.exchanged) === origDate) {
        rec.card.exchanged = hf.upd.contactDate; exchangedUpdated = true;
      }
      sortHistories(rec);
      touch(rec); return { ids: changed, exchangedUpdated: exchangedUpdated };
    }
    if (action === 'updateExchange') {
      id = str(body.id).trim(); rec = one(id);
      if (!rec) return { ids: [], error: 'not_found' };
      var xiso = isoDate(body.exchanged);
      if (!xiso) return { ids: [], error: 'bad_date' };
      rec.card.exchanged = xiso;
      touch(rec); return { ids: changed };
    }
    if (action === 'bulkContactApply') {
      var diso = isoDate(body.date), dev = str(body.eventName).trim();
      var counts = { updatedDateCount: 0, createdHistoryCount: 0, skippedDupCount: 0, organizedCount: 0 };
      (body.ids || []).forEach(function (x) {
        var r = one(str(x));
        if (!r) return;
        var raw = r.card.exchanged.trim();
        if (raw === '' || (body.overwrite && isoDate(r.card.exchanged) !== diso)) { r.card.exchanged = diso; counts.updatedDateCount++; }
        if (hasHistory(r, diso, dev, '名刺交換')) counts.skippedDupCount++;
        else {
          r.histories.push({ contactDate: diso, eventName: dev, contactType: '名刺交換', memo: '', followUp: false, followDate: '', createdAt: now, label: formatContactLabel(dev, diso) });
          sortHistories(r); counts.createdHistoryCount++;
        }
        if (body.markOrganized) { r.crm.organized = true; counts.organizedCount++; }
        touch(r);
      });
      return { ids: changed, counts: counts, label: formatContactLabel(dev, diso) };
    }
    if (action === 'bulkTags') {
      var badd = bulkTagList(body.add), brm = bulkTagList(body.remove);
      var bseen = {}, bn = 0, bchanged = 0, bskipped = 0;
      (Array.isArray(body.ids) ? body.ids : []).forEach(function (x) {
        var bid = str(x).trim();
        if (!bid || bseen[bid]) return;
        bseen[bid] = true; bn++;
        var r = one(bid);
        if (!r) { bskipped++; return; }
        var cur = normalizeTags(r.crm.tags), nxt = bulkTagsApply(cur, badd, brm);
        if (nxt.join(',') === cur.join(',')) return;
        r.crm.tags = nxt; bchanged++; touch(r);
      });
      return { ids: changed, counts: { requested: bn, changed: bchanged, skipped: bskipped } };
    }
    if (action === 'deleteCards' || action === 'restoreCards') {
      var del = action === 'deleteCards';
      (body.ids || []).forEach(function (x) {
        var r = map[str(x)];
        if (!r) return;
        if (!!r.deleted === del) return;
        r.deleted = del; changed.push(r.id);
      });
      return { ids: changed };
    }
    return { ids: [], error: 'unknown_action' };
  }

  /* ===== QR・URL の振り分け（Python ingest/qr_links.py と同一仕様。tests/qr_links_cases.json で検証） ===== */
  var QR_DOMAINS = [
    ['line', ['line.me', 'lin.ee']],
    ['instagram', ['instagram.com']],
    ['x', ['x.com', 'twitter.com']],
    ['facebook', ['facebook.com', 'fb.com', 'fb.me']],
    ['youtube', ['youtube.com', 'youtu.be']],
    ['linkedin', ['linkedin.com']],
    ['other', ['tiktok.com', 'threads.net', 'threads.com', 'pinterest.com', 'note.com', 'ameblo.jp', 'lit.link', 'linktr.ee']]
  ];
  var QR_SLOT_LABEL = { line: 'LINE', instagram: 'Instagram', x: 'X', facebook: 'Facebook', youtube: 'YouTube', linkedin: 'LinkedIn', hp: 'HP', other: 'その他URL', email: 'メール', tel: '電話', mobile: '電話' };
  var QR_SLOT_ORDER = ['line', 'instagram', 'x', 'facebook', 'youtube', 'linkedin', 'hp', 'other', 'email', 'tel', 'mobile'];
  var QR_CARD_KEY = { line: 'line', instagram: 'instagram', x: 'x', facebook: 'facebook', youtube: 'otherUrls', linkedin: 'otherUrls', hp: 'url', other: 'otherUrls', email: 'email', tel: 'tel', mobile: 'mobile' };

  function qrStr(v) { return v == null ? '' : String(v); }
  function qrNormalizeUrl(s) {
    s = qrStr(s).trim();
    if (/^https?:\/\/[^\s\/?#]/i.test(s)) return s;
    if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(s)) return 'https://' + s;
    return '';
  }
  function qrHost(url) {
    var h = url.replace(/^https?:\/\//i, '').split(/[\/?#]/)[0];
    h = h.replace(/^.*@/, '').replace(/:\d*$/, '').toLowerCase();
    return h.replace(/^www\./, '');
  }
  function qrClassifyUrl(url) {
    var u = qrNormalizeUrl(url);
    if (!u) return '';
    var host = qrHost(u);
    for (var i = 0; i < QR_DOMAINS.length; i++) {
      var ds = QR_DOMAINS[i][1];
      for (var j = 0; j < ds.length; j++) {
        var d = ds[j];
        if (host === d || host.length > d.length && host.slice(host.length - d.length - 1) === '.' + d) return QR_DOMAINS[i][0];
      }
    }
    return 'web';
  }
  function qrUnescape(v) { return v.replace(/\\(.)/g, '$1'); }
  function qrSplitUnescaped(s, sep) {
    var out = [], cur = '';
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (c === '\\' && i + 1 < s.length) { cur += c + s.charAt(i + 1); i++; }
      else if (c === sep) { out.push(cur); cur = ''; }
      else cur += c;
    }
    out.push(cur);
    return out;
  }
  function qrParsePayload(text) {
    var res = { urls: [], emails: [], tels: [] };
    var seenU = {}, seenE = {}, seenT = {};
    function addUrl(v) {
      var u = qrNormalizeUrl(qrStr(v).trim());
      if (u && !seenU[u]) { seenU[u] = 1; res.urls.push(u); }
    }
    function addEmail(v) {
      v = qrStr(v).trim();
      if (v && !seenE[v.toLowerCase()]) { seenE[v.toLowerCase()] = 1; res.emails.push(v); }
    }
    function addTel(v) {
      v = qrStr(v).trim().replace(/^tel:/i, '');
      var d = v.replace(/\D/g, '');
      if (d && !seenT[d]) { seenT[d] = 1; res.tels.push(v); }
    }
    var t = qrStr(text).trim();
    if (!t) return res;
    var m;
    if (/^MECARD:/i.test(t)) {
      var parts = qrSplitUnescaped(t.slice(7), ';');
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i], k = p.indexOf(':');
        if (k < 0) continue;
        var key = p.slice(0, k).trim().toUpperCase(), val = qrUnescape(p.slice(k + 1));
        if (key === 'TEL') addTel(val); else if (key === 'EMAIL') addEmail(val); else if (key === 'URL') addUrl(val);
      }
    } else if (/^BEGIN:VCARD/i.test(t)) {
      var lines = t.replace(/\r?\n[ \t]/g, '').split(/\r\n|\n|\r/);
      for (var n = 0; n < lines.length; n++) {
        m = /^(?:[A-Za-z0-9-]+\.)?([A-Za-z0-9-]+)(?:;[^:]*)?:(.*)$/.exec(lines[n]);
        if (!m) continue;
        var nm = m[1].toUpperCase(), vv = m[2].replace(/\\([,;:\\])/g, '$1');
        if (nm === 'TEL') addTel(vv); else if (nm === 'EMAIL') addEmail(vv); else if (nm === 'URL') addUrl(vv);
      }
    } else if (/^mailto:/i.test(t)) {
      var addr = t.slice(7).split('?')[0];
      try { addr = decodeURIComponent(addr); } catch (e) { /* そのまま */ }
      addEmail(addr);
    } else if (/^tel:/i.test(t)) {
      addTel(t.slice(4));
    } else {
      addUrl(t);
    }
    return res;
  }
  function qrUrlKey(u) { return qrStr(u).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, ''); }
  function qrDigits(s) { return qrStr(s).replace(/\D/g, ''); }
  function qrLines(s) { return qrStr(s).split(/\r?\n/).map(function (x) { return x.trim(); }).filter(function (x) { return x; }); }
  // 候補文字列を memo 末尾へ追記（memo に同じ行があれば追加しない）。{ memo, added }
  function qrAppendCandidates(memo, cands) {
    var have = {}, added = [];
    qrLines(memo).forEach(function (l) { have[l] = 1; });
    cands.forEach(function (c) { if (!have[c]) { have[c] = 1; added.push(c); } });
    if (!added.length) return { memo: memo, added: [] };
    return { memo: memo + (memo ? '\n' : '') + added.join('\n'), added: added };
  }
  function qrMergeContactLinks(existing, found, label) {
    label = label == null ? '[QR候補]' : label;
    var ex = {};
    QR_SLOT_ORDER.concat(['memo']).forEach(function (k) { ex[k] = qrStr(existing && existing[k]); });
    found = found || {};
    var updates = {}, cands = [], otherList = [];
    var exOther = qrLines(ex.other), exOtherKeys = {};
    exOther.forEach(function (l) { exOtherKeys[qrUrlKey(l)] = 1; });
    function cand(slot, v) { cands.push(label + ' ' + QR_SLOT_LABEL[slot] + ': ' + v); }
    function putSingle(slot, v, same) {
      var cur = updates[slot] || ex[slot];
      if (!cur) updates[slot] = v;
      else if (!same(cur, v)) cand(slot, v);
    }
    function putOther(u) {
      if (exOther.length) { if (!exOtherKeys[qrUrlKey(u)]) cand('other', u); return; }
      for (var i = 0; i < otherList.length; i++) if (qrUrlKey(otherList[i]) === qrUrlKey(u)) return;
      otherList.push(u);
    }
    var urlSame = function (a, b) { return qrUrlKey(a) === qrUrlKey(b); };
    (found.urls || []).forEach(function (u) {
      var kind = qrClassifyUrl(u);
      if (kind === 'line' || kind === 'instagram' || kind === 'x' || kind === 'facebook' || kind === 'youtube' || kind === 'linkedin') putSingle(kind, u, urlSame);
      else if (kind === 'web') {
        var cur = updates.hp || ex.hp;
        if (!cur) updates.hp = u; else if (!urlSame(cur, u)) putOther(u);
      } else if (kind === 'other') putOther(u);
    });
    (found.emails || []).forEach(function (e) {
      e = qrStr(e).trim();
      if (e) putSingle('email', e, function (a, b) { return a.trim().toLowerCase() === b.trim().toLowerCase(); });
    });
    (found.tels || []).forEach(function (t) {
      t = qrStr(t).trim();
      var d = qrDigits(t);
      if (!d) return;
      if (d === qrDigits(ex.tel) || d === qrDigits(ex.mobile) || d === qrDigits(updates.tel) || d === qrDigits(updates.mobile)) return;
      putSingle(/^0[789]0/.test(d) ? 'mobile' : 'tel', t, function (a, b) { return qrDigits(a) === qrDigits(b); });
    });
    if (otherList.length) updates.other = otherList.join('\n');
    var ap = qrAppendCandidates(ex.memo, cands);
    return { updates: updates, candidates: ap.added, memo: ap.memo, changed: Object.keys(updates).length > 0 || ap.added.length > 0 };
  }
  function qrMergeQrIntoCard(card, payloads) {
    var out = {};
    Object.keys(card || {}).forEach(function (k) { out[k] = card[k]; });
    if (!payloads || !payloads.length) return out;
    var found = { urls: [], emails: [], tels: [] };
    payloads.forEach(function (p) {
      var r = qrParsePayload(p);
      found.urls = found.urls.concat(r.urls); found.emails = found.emails.concat(r.emails); found.tels = found.tels.concat(r.tels);
    });
    var qr = qrMergeContactLinks({}, found);
    var cands = qr.candidates.slice();
    QR_SLOT_ORDER.forEach(function (slot) {
      if (qr.updates[slot] === undefined) return;
      var nv = qr.updates[slot], key = QR_CARD_KEY[slot], cur = qrStr(card[key]).trim();
      if (slot === 'other' || slot === 'youtube' || slot === 'linkedin') {   // 専用キーが無いので otherUrls へ（取込側で再分類される）
        var list = qrLines(out[key]), seen = {};
        list.forEach(function (l) { seen[qrUrlKey(l)] = 1; });
        qrLines(nv).forEach(function (l) { if (!seen[qrUrlKey(l)]) { seen[qrUrlKey(l)] = 1; list.push(l); } });
        out[key] = list.join('\n');
        return;
      }
      var same = slot === 'email' ? cur.toLowerCase() === nv.toLowerCase()
        : (slot === 'tel' || slot === 'mobile') ? qrDigits(cur) === qrDigits(nv) : qrUrlKey(cur) === qrUrlKey(nv);
      if (!cur) out[key] = nv;
      else if (!same) { out[key] = nv; cands.push('[AI候補] ' + QR_SLOT_LABEL[slot] + ': ' + cur); }
    });
    var ap = qrAppendCandidates(qrStr(card.memo), cands);
    if (ap.added.length) out.memo = ap.memo;
    return out;
  }
  // 画面側で取り込んだ画像(ImageData)から jsQR でQRを読む。jsQR は1枚につき1コードなので結果は 0〜1 件の配列
  function qrDecodeImageData(imageData, jsQRFn) {
    try {
      var r = jsQRFn(imageData.data, imageData.width, imageData.height, { inversionAttempts: 'attemptBoth' });
      return r && r.data ? [String(r.data)] : [];
    } catch (e) { return []; }
  }
  LF.qr = { normalizeUrl: qrNormalizeUrl, classifyUrl: qrClassifyUrl, parseQrPayload: qrParsePayload, mergeContactLinks: qrMergeContactLinks, mergeQrIntoCard: qrMergeQrIntoCard, decodeImageData: qrDecodeImageData };

  LF.normalize = normalize; LF.queryWords = queryWords; LF.isoDate = isoDate; LF.addDaysIso = addDaysIso;
  LF.formatContactLabel = formatContactLabel; LF.normalizeNickname = normalizeNickname; LF.normalizeTags = normalizeTags;
  LF.expandRec = expandRec; LF.indexRec = indexRec; LF.listItem = listItem; LF.matchItems = matchItems; LF.searchMemo = searchMemo;
  LF.personData = personData; LF.followDue = followDue; LF.stats = stats; LF.newCards = newCards; LF.searchCards = searchCards;
  LF.filters = filters; LF.tags = tags; LF.eventNames = eventNames; LF.bulkTargets = bulkTargets; LF.bulkPreview = bulkPreview;
  LF.snsSearchLinks = snsSearchLinks; LF.validateOp = validateOp; LF.applyOp = applyOp; LF.defaultCrm = defaultCrm;
  LF.live = live; LF.pad2 = pad2s;

  if (typeof module !== 'undefined' && module.exports) module.exports = LF; else root.LFCore = LF;
})(typeof self !== 'undefined' ? self : this);
