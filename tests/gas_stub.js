// src/Code.js をメモリ上のスタブ（シート・Properties・Cache・Lock）で読み込む共通ヘルパー（合成データ専用）。
// createGasEnv(sheetsData) → { g, sheets, props }。sheetsData は tests/lf_fixture.js の recordsToSheets の結果。
'use strict';
var fs = require('fs');
var path = require('path');

function createGasEnv(data, opts) {
  opts = opts || {};
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var Utilities = {
    formatDate: function (d, tz, fmt) {
      return fmt.replace('yyyy', d.getFullYear()).replace('MM', pad(d.getMonth() + 1)).replace('dd', pad(d.getDate()))
        .replace('HH', pad(d.getHours())).replace('mm', pad(d.getMinutes())).replace('ss', pad(d.getSeconds()));
    },
    sleep: function () {},
    getUuid: function () { return require('crypto').randomUUID(); }
  };
  var Logger = { log: function () {} };
  var props = {};
  var PropertiesService = { getScriptProperties: function () { return {
    getProperty: function (k) { return k in props ? props[k] : null; },
    setProperty: function (k, v) { props[k] = String(v); },
    getProperties: function () { return Object.assign({}, props); },
    deleteProperty: function (k) { delete props[k]; } }; } };
  var cache = {};
  var CacheService = { getScriptCache: function () { return {
    get: function (k) { return k in cache ? cache[k] : null; }, put: function (k, v) { cache[k] = String(v); },
    remove: function (k) { delete cache[k]; }, removeAll: function (ks) { ks.forEach(function (k) { delete cache[k]; }); } }; } };
  var LockService = { getScriptLock: function () { return { waitLock: function () {}, releaseLock: function () {} }; } };
  function makeSs() {
  var sheets = {};
  function makeSheet(name) {
    var s = { name: name, data: [], frozen: 0 };
    function range(r, c, nr, nc) {
      return {
        getValues: function () {
          var out = [];
          for (var i = 0; i < nr; i++) { var row = s.data[r - 1 + i] || [], o = []; for (var j = 0; j < nc; j++) o.push(row[c - 1 + j] === undefined ? '' : row[c - 1 + j]); out.push(o); }
          return out;
        },
        setValues: function (v) {
          for (var i = 0; i < v.length; i++) { while (s.data.length < r + i) s.data.push([]); var row = s.data[r - 1 + i]; for (var j = 0; j < v[i].length; j++) { while (row.length < c + j) row.push(''); row[c - 1 + j] = v[i][j]; } }
          return this;
        },
        setValue: function (x) { return this.setValues([[x]]); },
        getValue: function () { return this.getValues()[0][0]; },
        setNumberFormat: function () { return this; }
      };
    }
    s.getName = function () { return s.name; };
    s.maxCols = opts.maxCols != null ? opts.maxCols : null; s.insertCalls = [];
    s.getMaxColumns = function () { return s.maxCols != null ? s.maxCols : Math.max(26, s.getLastColumn()); };
    s.insertColumnsAfter = function (n, k) { s.insertCalls.push([n, k]); s.maxCols = n + k; };
    s.copyTo = function () { var cp = makeSheet('copy'); cp.data = s.data.map(function (r) { return r.slice(); }); cp.setName = function (n) { cp.name = n; sheets[n] = cp; return cp; }; return cp; };
    s.getLastRow = function () { return s.data.length; };
    s.getLastColumn = function () { return s.data.reduce(function (m, r) { return Math.max(m, r.length); }, 0); };
    s.getMaxRows = function () { return Math.max(s.data.length, 1000); };
    s.getFrozenRows = function () { return s.frozen; }; s.setFrozenRows = function (n) { s.frozen = n; };
    s.getDataRange = function () { return range(1, 1, Math.max(s.data.length, 1), s.getLastColumn() || 1); };
    s.getRange = function (r, c, nr, nc) { return range(r, c, nr === undefined ? 1 : nr, nc === undefined ? 1 : nc); };
    s.getRangeList = function () { return { setNumberFormat: function () { return this; } }; };
    return s;
  }
  var ss = { getSheetByName: function (n) { return sheets[n] || null; }, insertSheet: function (n) { return (sheets[n] = makeSheet(n)); } };
  return { sheets: sheets, ss: ss, makeSheet: makeSheet };
  }
  var main = makeSs(), sheets = main.sheets, ss = main.ss, makeSheet = main.makeSheet;
  var created = {}, trashed = [];
  var put = function (name, header, rows) { var sh = (sheets[name] = makeSheet(name)); sh.data.push(header.slice()); rows.forEach(function (r) { sh.data.push(r.slice()); }); };
  put('名刺DB', data.cardHeader, data.cards); put('人物管理', data.personHeader, data.persons); put('接触履歴', data.histHeader, data.hist);
  var SpreadsheetApp = {
    openById: function (id) { return created[id] ? created[id].ss : ss; }, flush: function () {},
    create: function () { var t = makeSs(), id = 'TESTSS' + Object.keys(created).length; created[id] = t; return { getId: function () { return id; }, insertSheet: t.ss.insertSheet, getSheetByName: t.ss.getSheetByName }; }
  };
  var DriveApp = { getFileById: function (id) { return { setTrashed: function () { trashed.push(id); } }; } };
  var src = fs.readFileSync(path.join(__dirname, '..', 'src', 'Code.js'), 'utf8');
  var api = new Function('SpreadsheetApp', 'Utilities', 'Logger', 'LockService', 'PropertiesService', 'CacheService', 'DriveApp', 'UrlFetchApp', 'ContentService', 'ScriptApp',
    src + '\nreturn { computeStats_, getNewCards_, getFilters, getTags_, getEventNames_, getPerson_, searchCards, searchText_, sync_, savePersonToSheet_, bulkContactPreview_, resolveBulkTargets_, snsSearchLinks_, route_, runWithOpId_, updateHistory_, updateExchange_, ensureHistoryIds_, migrateHistoryIds, addContactToSheet_, bulkContactApply_, bulkTags_, OP_ACTIONS, testEditExchangeHistory, qrNormalizeUrl_, qrClassifyUrl_, qrParsePayload_, qrMergeContactLinks_, qrMergeQrIntoCard_ };');
  var g = api(SpreadsheetApp, Utilities, Logger, LockService, PropertiesService, CacheService, DriveApp, {}, {}, {});
  return { g: g, sheets: sheets, props: props, created: created, trashed: trashed };
}

module.exports = { createGasEnv: createGasEnv };
