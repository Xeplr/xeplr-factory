// THE APP'S FUNCTIONS THAT A SCREEN'S CONTROLS NAME — a list's rows, a
// column's hover box, a record's feed and details, an autocomplete's suggestions, a
// button's press.
// Registered with @xeplr/actions, each with an `event` saying what it is for
// (listRows, rowDetails, feedEntries, recordDetails, suggest, button, uploadLink), and named in the screen.
//
// ── what a request may choose ─────────────────────────────────────────────
// A request names a screen, a control and (for a button) a button id. The
// FUNCTION and its PARAMETERS come only from the PUBLISHED screen — never from
// the request — so nobody can run a function the screen does not name, or
// give a button values of their own. The only things a person sends are what
// they typed: a search, a chip, a note.
//
// A button acts on ONE RECORD of the screen's table, read here, scoped to the
// caller's company and to active rows. Whether it applies — its `when` and
// `disabledWhen` — is checked again on that row, so a button that is hidden
// or greyed out in the browser cannot be pressed by sending the request.

var { getMtContext } = require('@xeplr/db');
var { reject, resolve } = require('./hooks');
var { scopedTable } = require('./table');
var factoryModel = require('./model');

/** How long a search may be, and a note. */
var MAX_DOWNLOAD_ROWS = 20000;
var MAX_SEARCH = 200;
var MAX_NOTE = 1000;
/** A hover box lists a few entries, never the table. */
var MAX_DETAILS = 50;

/**
 * @param files  the files store — a button's ask.file uploads, and the files a press names
 */
function createFunctionsStore(knex, screens, models, files) {

  async function published(screenKey) {
    var screen = await screens.published(screenKey);
    if (!screen) throw status(404, 'Screen "' + screenKey + '" is not published');
    return screen.document;
  }

  /** The list a request names — by id, or the screen's only list fed by a function. */
  function fedList(doc, nodeId) {
    var fed = doc.nodes.filter(function(n) { return n.type === 'list' && n.props && n.props.rowsFrom; });
    var node = nodeId ? fed.find(function(n) { return n.id === nodeId; }) : (fed.length === 1 ? fed[0] : null);
    if (!node) {
      throw status(404, nodeId
        ? 'Screen "' + doc.id + '" has no list "' + nodeId + '" whose rows come from a function'
        : 'Screen "' + doc.id + '" has ' + (fed.length ? fed.length + ' lists fed by functions — say which (node)' : 'no list whose rows come from a function'));
    }
    return node;
  }

  /**
   * What every one of these functions is given. `access` is the caller's
   * req.access from the auth gate — { roles, apis } — frozen, or null: a
   * function that only some people may run (Reopen, for admins) reads it here,
   * because roles are on the access, not on the user.
   */
  function context(doc, screenKey, user, extra, access) {
    return Object.assign({
      screenKey: screenKey,
      screen: doc,
      user: user || null,
      access: frozenAccess(access),
      tenant: getMtContext(),
      knex: knex,
      // factory.table for any table: this company, active rows, audit, the model.
      db: function(table, options) { return scopedTable(knex, models, table, Object.assign({ user: user }, options)); },
      reject: reject
    }, extra);
  }

  // ── a list's rows ─────────────────────────────────────────────────────────

  /** A list's dropdown as the function answered it: { options: [{ key, label }], value } — at most 200 options, keys as text. */
  function pickOf(out) {
    var options = [];
    var seen = {};
    (out && Array.isArray(out.options) ? out.options : []).forEach(function(o) {
      if (options.length >= 200 || !o || typeof o !== 'object' || o.key === undefined || o.key === null) return;
      var key = String(o.key).trim();
      if (!key || seen[key]) return;
      seen[key] = true;
      options.push({ key: key, label: o.label === undefined || o.label === null || String(o.label).trim() === '' ? key : String(o.label).trim() });
    });
    var value = out && out.value !== undefined && out.value !== null ? String(out.value) : '';
    return { options: options, value: options.some(function(o) { return o.key === value; }) ? value : (options[0] ? options[0].key : '') };
  }

  /**
   * SEVERAL DROPDOWNS — props.pick as [{ key, label }]: the choices travel as
   * ONE text, "year:2027;person:s12" (each value URI-encoded), and the
   * function is given ctx.query.pick = { year: '2027', person: 's12' } — every
   * key the list names, '' when not chosen. A key the list does not name is
   * refused (400).
   */
  function picksIn(node, text) {
    var keys = node.props.pick.map(function(p) { return p && p.key; }).filter(Boolean);
    var out = {};
    keys.forEach(function(k) { out[k] = ''; });
    String(text || '').split(';').forEach(function(part) {
      if (!part) return;
      var at = part.indexOf(':');
      var key = at === -1 ? part : part.slice(0, at);
      if (keys.indexOf(key) === -1) throw status(400, 'This list has no dropdown "' + key + '"');
      var value;
      try { value = decodeURIComponent(at === -1 ? '' : part.slice(at + 1)); } catch (e) { throw status(400, 'A dropdown\'s choice is not readable'); }
      out[key] = value.trim().slice(0, MAX_SEARCH);
    });
    return Object.freeze(out);
  }

  /**
   * The rows of a list a function works out: { rows, counts, kpis, pick, q, filter, kpi, from, to }.
   * The function is given ctx.query = { q, filter, pick, kpi, from, to } — pick: the
   * list's dropdown (props.pick) as chosen, '' at first; the function answers
   * pick: { options: [{ key, label }], value } — — the search
   * typed, the KPI card clicked (one of the list's own, or ''), the date
   * range's days ('YYYY-MM-DD', '' for an open end) and the chip chosen (always one of the list's own chips; the first when none or
   * an unknown one is asked for, so an old link opens the first chip, not an
   * error) — and returns rows, or { rows, counts: { chipKey: n } }. On a
   * screen about one record, query.id names it: the function gets ctx.record
   * and ctx.id.
   */
  /**
   * What a list is asked for — its search, chip, dropdowns, card, days and the
   * record it is about — checked as the list's rows are: { query, about, several }.
   */
  async function listAsked(doc, node, query, user) {
    var chips = Array.isArray(node.props.filters) ? node.props.filters : [];
    var asked = query && query.filter;
    var filter = chips.some(function(c) { return c.key === asked; }) ? asked : (chips[0] ? chips[0].key : null);
    var q = String((query && query.q) || '').trim().slice(0, MAX_SEARCH);
    var several = Array.isArray(node.props.pick);
    var pick = String((query && query.pick) || '').trim().slice(0, several ? MAX_SEARCH * 4 : MAX_SEARCH);
    if (pick && !node.props.pick) throw status(400, 'This list has no dropdown (pick)');
    if (several) pick = picksIn(node, pick);
    // A KPI card is one of the list's own, or none; a range is two real days
    // (either may be open), the first not after the second — anything else is
    // refused rather than quietly read as "everything".
    var cards = Array.isArray(node.props.kpis) ? node.props.kpis : [];
    var kpi = query && query.kpi && cards.some(function(c) { return c.key === query.kpi; }) ? query.kpi : '';
    var from = (query && query.from) || '';
    var to = (query && query.to) || '';
    var model = await factoryModel.load();
    if ((from && !model.isDay(from)) || (to && !model.isDay(to))) throw status(400, 'A date range is two days as YYYY-MM-DD');
    if (from && to && from > to) throw status(400, 'The range starts after it ends');
    if ((from || to) && !node.props.dateRange) throw status(400, 'This list has no date range');
    // ON A SCREEN ABOUT ONE RECORD (it has a source) the list may be asked
    // for that record's rows — this order's tasks. The record is read here,
    // this company's and active, and handed over as ctx.record / ctx.id; an
    // id the caller cannot see is a 404, never somebody else's rows.
    var about = {};
    var id = query && query.id;
    if (id !== undefined && id !== null && id !== '') {
      if (!doc.source) throw status(400, 'Screen "' + doc.id + '" is not about one record (no source) — its lists take no id');
      var record = await scopedTable(knex, models, doc.source, { user: user }).where(doc.source + '.id', String(id)).first();
      if (!record) throw status(404, 'No ' + doc.source + ' record "' + id + '"');
      about = { record: models.forTable(doc.source).fromDb(record), id: String(id) };
    }
    return { query: Object.freeze({ q: q, filter: filter, pick: pick, kpi: kpi, from: from, to: to, row: '' }), about: about, several: several };
  }

  async function rows(screenKey, nodeId, query, user, access) {
    var doc = await published(screenKey);
    var node = fedList(doc, nodeId);
    var def = resolve(doc, 'listRows', node.props.rowsFrom);
    var asked = await listAsked(doc, node, query, user);
    var several = asked.several;
    var ctx = context(doc, screenKey, user, Object.assign({ node: node, query: asked.query }, asked.about), access);
    var out = await def.execute(ctx);
    var list = Array.isArray(out) ? out : out && Array.isArray(out.rows) ? out.rows : null;
    if (!list) throw status(500, '"' + node.props.rowsFrom + '" returned neither rows nor { rows, counts }');
    var counts = out && !Array.isArray(out) && out.counts && typeof out.counts === 'object' ? out.counts : {};
    var kpis = out && !Array.isArray(out) && out.kpis && typeof out.kpis === 'object' ? out.kpis : {};
    var given = out && !Array.isArray(out) ? out.pick : null;
    var picked = null;
    if (several) {
      picked = {};
      node.props.pick.forEach(function(p) { if (p && p.key) picked[p.key] = pickOf(given && typeof given === 'object' ? given[p.key] : null); });
    } else if (node.props.pick) picked = pickOf(given);
    var aq = asked.query;
    var answer = { rows: list, counts: counts, kpis: kpis, q: aq.q, filter: aq.filter, kpi: aq.kpi, from: aq.from, to: aq.to };
    if (picked) answer.pick = picked;
    return answer;
  }

  /**
   * What one cell's hover box lists for one row: [{ text, sub?, at?, open? }],
   * from the column's `details` function, given ctx.id (the row) and ctx.column.
   */
  async function details(screenKey, nodeId, field, id, user, access) {
    var doc = await published(screenKey);
    var node = fedList(doc, nodeId);
    var column = (node.props.columns || []).find(function(c) { return c.field === field; });
    if (!column || !column.details) throw status(404, 'Column "' + field + '" of "' + doc.id + '" has no hover box');
    if (id === undefined || id === null || id === '') throw status(400, 'Say which row (id)');
    var def = resolve(doc, 'rowDetails', column.details);
    var out = await def.execute(context(doc, screenKey, user, { node: node, column: column, id: String(id) }, access));
    if (!Array.isArray(out)) throw status(500, '"' + column.details + '" returned no list of entries');
    return out.slice(0, MAX_DETAILS);
  }

  // ── a record's feed ───────────────────────────────────────────────────────

  /**
   * The control a record route names (a feed, a details panel) on the
   * PUBLISHED screen, and the record it is about — this company's and
   * active, so another company's id is a 404 before any function runs.
   */
  async function aboutRecord(screenKey, type, nodeId, id, user) {
    var doc = await published(screenKey);
    var all = doc.nodes.filter(function(n) { return n.type === type; });
    var node = nodeId ? all.find(function(n) { return n.id === nodeId; }) : (all.length === 1 ? all[0] : null);
    if (!node) {
      throw status(404, nodeId
        ? 'Screen "' + doc.id + '" has no ' + type + ' "' + nodeId + '"'
        : 'Screen "' + doc.id + '" has ' + (all.length ? all.length + ' ' + type + ' controls — say which (node)' : 'no ' + type));
    }
    if (!doc.source) throw status(409, 'Screen "' + doc.id + '" says no table (source), so its ' + type + ' has no record to be about');
    if (id === undefined || id === null || id === '') throw status(400, 'Say which record (id) the ' + type + ' is about');
    var record = await scopedTable(knex, models, doc.source, { user: user }).where(doc.source + '.id', String(id)).first();
    if (!record) throw status(404, 'No ' + doc.source + ' record "' + id + '"');
    return { doc: doc, node: node, record: models.forTable(doc.source).fromDb(record) };
  }

  /**
   * A record's comments and history, for a feed control: { entries }.
   *
   * The function is the one the PUBLISHED screen's feed names in entriesFrom
   * (event "feedEntries"). It is given the record the screen is about — read
   * here, this company's and active, so an id from another company answers
   * 404 rather than its comments — as ctx.record and ctx.id, and the control
   * as ctx.node. What it returns is cleaned by @xeplr/ui-factory's entriesOf:
   * anything a renderer cannot draw is dropped.
   */
  async function feed(screenKey, nodeId, id, user, access) {
    var found = await aboutRecord(screenKey, 'feed', nodeId, id, user);
    var model = await factoryModel.load();
    var def = resolve(found.doc, model.FEED_EVENT, found.node.props.entriesFrom);
    var out = await def.execute(context(found.doc, screenKey, user, { node: found.node, record: found.record, id: String(id) }, access));
    return { entries: model.entriesOf(out) };
  }

  // ── a record's details ────────────────────────────────────────────────────

  /**
   * What is known about a record, for a details panel: { sections, more }.
   * The function is the one the PUBLISHED screen's panel names in detailsFrom
   * (event "recordDetails"), given the record (ctx.record, ctx.id), the panel
   * (ctx.node) and ctx.query.more — true when the person pressed "More".
   * Cleaned by @xeplr/ui-factory's detailsOf: a link that is not http(s),
   * tel: or mailto: is dropped, so a value can never be a script.
   */
  async function recordDetails(screenKey, nodeId, id, more, user, access) {
    var found = await aboutRecord(screenKey, 'details', nodeId, id, user);
    var model = await factoryModel.load();
    var def = resolve(found.doc, model.DETAILS_EVENT, found.node.props.detailsFrom);
    var out = await def.execute(context(found.doc, screenKey, user, {
      node: found.node, record: found.record, id: String(id), query: Object.freeze({ more: Boolean(more) })
    }, access));
    return model.detailsOf(out);
  }

  // ── an autocomplete's suggestions ─────────────────────────────────────────

  /**
   * What an autocomplete field suggests for what was typed:
   * [{ value, label, sub?, image?, fill? }], at most 20 — from the function
   * the PUBLISHED screen names in the field's suggestFrom (event "suggest"),
   * given ctx.query = { q } (trimmed, at most 200 characters). What it
   * answers is cleaned by the same rule the browser reads it with
   * (@xeplr/ui-factory suggestionsOf); a value it cannot use is dropped.
   */
  async function suggest(screenKey, nodeId, q, user, access) {
    var doc = await published(screenKey);
    var model = await factoryModel.load();
    var node = nodeId ? doc.nodes.find(function(n) { return n.id === nodeId && n.type === 'autocomplete'; }) : null;
    if (!node) throw status(404, 'Screen "' + doc.id + '" has no autocomplete field "' + (nodeId || '') + '"');
    var text = String(q == null ? '' : q).trim().slice(0, model.MAX_SUGGEST_QUERY);
    if (!model.shouldSuggest(node.props, text)) return [];
    var def = resolve(doc, model.SUGGEST_EVENT, node.props.suggestFrom);
    var out = await def.execute(context(doc, screenKey, user, { node: node, query: Object.freeze({ q: text }) }, access));
    return model.suggestionsOf(out);
  }

  // ── a recorder's signed link ──────────────────────────────────────────────

  /**
   * Where a recorder sends its whole video (its uploadFrom, event
   * "uploadLink"): { url, method, headers, key } — from the function the
   * PUBLISHED screen names, given ctx.node and ctx.query = { contentType,
   * bytes, origin } (the video's type, at most 100 characters; its size, a
   * whole number or null; the page asking, scheme://host[:port] from the
   * request's Origin header, or null). What it answers is cleaned by the rule the browser reads
   * it with (@xeplr/ui-factory uploadLinkOf); a function that answers no
   * usable link is refused, so the recorder sends its pieces the usual way.
   */
  /** A page's address from an Origin header: scheme://host[:port] for http(s), else null. */
  function originOf(value) {
    var u;
    try { u = new URL(String(value || '')); } catch (_) { return null; }
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
  }

  async function uploadLink(screenKey, nodeId, asked, user, access) {
    var doc = await published(screenKey);
    var model = await factoryModel.load();
    var node = doc.nodes.find(function(n) { return n.type === 'recorder' && (!nodeId || n.id === nodeId); });
    if (!node || !node.props || !node.props.uploadFrom) throw status(404, 'Screen "' + doc.id + '" has no recorder' + (nodeId ? ' "' + nodeId + '"' : '') + ' that sends its video with uploadFrom');
    var def = resolve(doc, model.UPLOAD_LINK_EVENT, node.props.uploadFrom);
    var bytes = Number(asked && asked.bytes);
    var query = Object.freeze({
      contentType: String((asked && asked.contentType) || '').trim().slice(0, 100),
      bytes: Number.isInteger(bytes) && bytes > 0 ? bytes : null,
      origin: originOf(asked && asked.origin)
    });
    var out = await def.execute(context(doc, screenKey, user, { node: node, query: query }, access));
    var link = model.uploadLinkOf(out);
    if (!link) throw status(502, '"' + node.props.uploadFrom + '" answered no link to send the video to');
    return link;
  }

  // ── a choice whose options a function works out ─────────────────────────

  /**
   * The options of a dropdown / radio / multi-select whose data.source is
   * "function": [{ id, name }]. The field is found by NAME on the PUBLISHED
   * screen, and the function is the one that screen names — the request only
   * says which screen and which field. Runs with the caller's company and
   * access, like every other function a screen names.
   *
   * A choice that depends on other fields (data.dependsOn) is given their
   * values as ctx.values — only the names the published screen lists, plain
   * values only — from opts.values (the request's JSON). ctx.signal is
   * aborted when the caller leaves: pass it on to what the function reads.
   */
  /**
   * The values a choice's function is given: of `sent` (JSON text or an
   * object), only the names in `dependsOn`, and only plain values (text,
   * numbers, yes/no). Anything else the request carried is dropped.
   */
  function dependsValuesOf(dependsOn, sent) {
    var names = Array.isArray(dependsOn) ? dependsOn : [];
    var obj = sent;
    if (typeof sent === 'string') {
      try { obj = JSON.parse(sent); } catch (e) { throw status(400, 'values must be JSON: { "field": value }'); }
    }
    var out = {};
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return Object.freeze(out);
    names.forEach(function(name) {
      var v = obj[name];
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[name] = v;
    });
    return Object.freeze(out);
  }

  async function fieldOptions(screenKey, fieldName, user, access, opts) {
    opts = opts || {};
    var doc = await published(screenKey);
    var model = await factoryModel.load();
    // Which function feeds the field: a choice's data.source "function", or
    // (ui-factory 1.48) a text field's insertValues — the {{values}} its
    // words may hold. ui-factory's optionsSourceOf is the one answer.
    if (typeof model.optionsSourceOf !== 'function') throw status(500, 'A field fed by a function needs @xeplr/ui-factory 1.48 or later');
    var sourceOf = model.optionsSourceOf;
    var node = (doc.nodes || []).find(function(n) { return (n.props || {}).name === fieldName && sourceOf(n); });
    if (!node) throw status(404, 'Screen "' + doc.id + '" has no field "' + (fieldName || '') + '" whose options or values come from a function');
    var src = sourceOf(node);
    var def = resolve(doc, model.FIELD_OPTIONS_EVENT, src.function);
    var given = dependsValuesOf(src.dependsOn, opts.values);
    var out = await def.execute(context(doc, screenKey, user, { node: node, field: fieldName, values: given, signal: opts.signal || null }, access));
    return model.fieldOptionsOf(out);
  }

  // ── a button ──────────────────────────────────────────────────────────────

  /**
   * Press a button on one record: { button, message, output }.
   *
   * The function runs through @xeplr/actions' runAction, so its inputSchema
   * checks the parameters exactly as every other run does. It is given the
   * button's parameters (and the note, when the button asks for one, the
   * stored paths as `files`, when its ask.file takes them, and the values its
   * ask.fields asked for, under their names) as `input`, and the
   * record and caller as `system`:
   *   system = { record, id, user, access, tenant, knex, db, screen, screenKey, button, files, entry, reject }
   * A feed's entry button (entryButtons) is pressed with `entry` — the
   * entry's id — and runs only while the feed's function still offers it on
   * that entry; system.entry is the entry as the feed draws it (null otherwise).
   * A checklist field (`type: "checklist"`) takes only ids its optionsFrom
   * function offers for this record now — asked again here, not trusted from
   * the dialog.
   * system.files = [{ path, name, size, fullPath }] — the bytes are read from fullPath.
   * What it returns is the answer; a `message` in it is shown to the person.
   */
  /** The published screen's button, and the screen — 404 for a button it does not have. */
  async function pressable(screenKey, buttonId) {
    var model = await factoryModel.load();
    var doc = await published(screenKey);
    var found = model.buttonById(doc, buttonId);
    if (!found) throw status(404, 'Screen "' + doc.id + '" has no button "' + buttonId + '"');
    // A LIST WITHOUT A TABLE — its rows worked out by its rowsFrom function
    // (runs of a workflow, rows in another database) — acts on the row that
    // function gives for the id NOW (pressedRow). Any other button needs the
    // screen's table to read its record from.
    var listed = !doc.source && found.node && found.node.type === 'list' && found.node.props && found.node.props.rowsFrom;
    if (!doc.source && !listed) throw status(409, 'Screen "' + doc.id + '" says no table (source), so its buttons have no record to act on');
    return { model: model, doc: doc, button: found.button, node: found.node, listed: Boolean(listed) };
  }

  /**
   * THE ROW of a list without a table that a button is pressed on: what the
   * list's own function answers for that id now (asked with query.row = id,
   * so a function that pages can answer for just that one) — refused when it
   * is not among them, or the button no longer applies to it. The same rule
   * as a table's record: the server decides, never what the browser drew.
   */
  async function pressedRow(found, id, user, access) {
    var def = resolve(found.doc, 'listRows', found.node.props.rowsFrom);
    var query = Object.freeze({ q: '', filter: null, pick: '', kpi: '', from: '', to: '', row: String(id) });
    var out = await def.execute(context(found.doc, found.doc.id, user, { node: found.node, query: query }, access));
    var list = Array.isArray(out) ? out : out && Array.isArray(out.rows) ? out.rows : [];
    var row = list.find(function(r) { return r && String(r.id) === String(id); });
    if (!row) throw status(404, 'That row is not on "' + found.doc.id + '" now — reload to see the list as it is');
    if (!found.model.buttonShown(found.button, row) || found.model.buttonDisabled(found.button, row)) {
      throw status(409, '"' + found.button.label + '" does not apply to this row now — it may have just changed. Reload to see it as it is.');
    }
    return row;
  }

  /**
   * A FEED ENTRY'S BUTTON (a feed's entryButtons): the entry it was pressed
   * on, as the feed's function answers for the record NOW — refused when that
   * entry is gone or no longer offers the button (entry.buttons), so neither a
   * stale page nor a request sent by hand can press it on another.
   */
  async function pressedEntry(found, record, id, entryId, user, access) {
    if (entryId === undefined || entryId === null || entryId === '') throw status(400, 'Say which entry (entry) "' + found.button.label + '" is pressed on');
    var def = resolve(found.doc, found.model.FEED_EVENT, found.node.props.entriesFrom);
    var out = await def.execute(context(found.doc, found.doc.id, user, { node: found.node, record: record, id: String(id) }, access));
    var entry = found.model.entriesOf(out).find(function(e) { return e.id === String(entryId); });
    if (!entry || entry.buttons.indexOf(found.button.id) === -1) {
      throw status(409, '"' + found.button.label + '" does not apply to that entry now — it may have just changed. Reload to see it as it is.');
    }
    return entry;
  }

  /**
   * A file for a button's press, stored before it: checked against the
   * button's `ask.file` (from the published screen) → { path, name, size }.
   */
  async function storeButtonFile(screenKey, buttonId, file, user) {
    var found;
    try {
      found = await pressable(screenKey, buttonId);
    } catch (err) {
      if (file && file.path) await require('fs').promises.unlink(file.path).catch(function() {});
      throw err;
    }
    if (!found.doc.source) {
      if (file && file.path) await require('fs').promises.unlink(file.path).catch(function() {});
      throw status(400, 'A button on a list without a table takes no files');
    }
    return files.storeForButton(found.doc.source, found.button, file, user);
  }

  /**
   * The record a button is pressed on — this company's, active — and whether
   * the button applies to it now. What the browser drew may be out of date
   * (somebody else changed the record), and a request can be sent by hand:
   * the record decides.
   */
  async function pressedRecord(found, id, user, access) {
    if (id === undefined || id === null || id === '') throw status(400, 'Say which record (id) the button is pressed on');
    if (found.listed) return pressedRow(found, id, user, access);
    var doc = found.doc;
    var record = await scopedTable(knex, models, doc.source, { user: user }).where(doc.source + '.id', String(id)).first();
    if (!record) throw status(404, 'No ' + doc.source + ' record "' + id + '"');
    record = models.forTable(doc.source).fromDb(record);
    if (!found.model.buttonShown(found.button, record) || found.model.buttonDisabled(found.button, record)) {
      throw status(409, '"' + found.button.label + '" does not apply to this record now — it may have just changed. Reload to see it as it is.');
    }
    return record;
  }

  /** What one checklist field offers for the record: the cleaned entries of its optionsFrom function. */
  async function offeredFor(found, field, record, id, user, access) {
    var def = resolve(found.doc, found.model.BUTTON_OPTIONS_EVENT, field.optionsFrom);
    var out = await def.execute(context(found.doc, found.doc.id, user, {
      record: record, id: String(id), button: found.button, field: Object.freeze(Object.assign({}, field))
    }, access));
    return found.model.checklistOptionsOf(out);
  }

  /**
   * What a checklist in a button's popup offers for one record:
   * [{ id, label, sub?, image? }], at most 200 — from the function the
   * PUBLISHED button's field names in optionsFrom (event "buttonOptions"),
   * given what a press gets (record, id, user, access, button, db…) and the
   * field. The record is read and the button's when / disabledWhen checked
   * exactly as a press does.
   */
  async function buttonOptions(screenKey, buttonId, id, fieldName, user, access) {
    var found = await pressable(screenKey, buttonId);
    // A ROWS field's starting rows (startFrom): what was given last time for
    // this record — the packets an order went out in — as the dialog shows them.
    var rowsField = found.model.startedRowsFields(found.button).find(function(f) { return f.name === fieldName; });
    if (rowsField) {
      var forRows = await pressedRecord(found, id, user, access);
      var startDef = resolve(found.doc, found.model.BUTTON_OPTIONS_EVENT, rowsField.startFrom);
      var started = await startDef.execute(context(found.doc, found.doc.id, user, {
        record: forRows, id: String(id), button: found.button, field: Object.freeze(Object.assign({}, rowsField))
      }, access));
      return found.model.startRowsOf(rowsField, started);
    }
    var field = found.model.checklistFields(found.button).find(function(f) { return f.name === fieldName; });
    if (!field) throw status(404, 'Button "' + found.button.id + '" has no checklist "' + (fieldName || '') + '"');
    var record = await pressedRecord(found, id, user, access);
    return offeredFor(found, field, record, id, user, access);
  }

  async function press(screenKey, buttonId, body, user, access) {
    var found = await pressable(screenKey, buttonId);
    var model = found.model;
    var doc = found.doc;
    var button = found.button;
    var id = body && body.id;
    if (id === undefined || id === null || id === '') throw status(400, 'Say which record (id) the button is pressed on');
    var note = body && body.note;
    if (note !== undefined && note !== null && typeof note !== 'string') throw status(400, 'A note is text');
    if (note && note.length > MAX_NOTE) throw status(400, 'A note can be at most ' + MAX_NOTE + ' characters');
    var paths = body && body.files !== undefined && body.files !== null ? body.files : [];
    if (!Array.isArray(paths)) throw status(400, 'files is a list of stored paths');
    var fileProblem = model.askFileProblem(button, paths);
    if (fileProblem) throw status(400, fileProblem);

    var record = await pressedRecord(found, id, user, access);
    var entry = found.node && found.node.type === 'feed' ? await pressedEntry(found, record, id, body && body.entry, user, access) : null;

    // What the button's ask.fields asked for, checked as the dialog did — a
    // checklist against what its function offers for this record now.
    var offered = {};
    var checklists = model.checklistFields(button);
    for (var i = 0; i < checklists.length; i++) {
      offered[checklists[i].name] = (await offeredFor(found, checklists[i], record, id, user, access)).map(function(o) { return o.id; });
    }
    var asked = model.askFieldValues(button, body && body.values, undefined, offered);
    if (asked.errors.length) {
      var e = status(400, asked.errors.map(function(x) { return x.message; }).join('; '));
      e.fields = asked.errors;
      throw e;
    }
    if (paths.length && !doc.source) throw status(400, 'A button on a list without a table takes no files');
    var attached = paths.length ? await files.buttonFiles(doc.source, button, paths, user) : [];

    resolve(doc, 'button', button.action);
    var actions = require('@xeplr/actions');
    var system = context(doc, screenKey, user, { record: record, id: String(id), button: button, files: attached, entry: entry }, access);
    var run = await actions.runAction({ name: button.action, input: model.buttonInput(button, note, paths, asked.values), system: system });
    if (run.status !== 'success') throw run.error || status(500, '"' + button.label + '" failed');
    var output = run.output && typeof run.output === 'object' ? run.output : {};
    return { button: button.id, message: typeof output.message === 'string' ? output.message : null, output: run.output === undefined ? null : run.output };
  }


  // ── a list's Download ─────────────────────────────────────────────────────

  /**
   * A list's Download (props.download): its function (event "listDownload")
   * is given the list's query, as the rows are, and answers
   *   { filename, title?, subtitle?, columns: [{ header, kind?, numFmt?, width?, align? }], rows: [{ values: [...], kind? }] }
   * — written here as an .xlsx ({ formula } values are formulas), answered as
   * { filename, contentType, base64 }. At most MAX_DOWNLOAD_ROWS rows.
   */
  async function download(screenKey, nodeId, query, user, access) {
    var doc = await published(screenKey);
    var node = fedList(doc, nodeId);
    var from = node.props.download && node.props.download.from;
    if (!from) throw status(404, 'The list "' + node.id + '" on screen "' + doc.id + '" has no Download');
    var def = resolve(doc, 'listDownload', from);
    var asked = await listAsked(doc, node, query, user);
    var out = await def.execute(context(doc, screenKey, user, Object.assign({ node: node, query: asked.query }, asked.about), access));
    var columns = out && Array.isArray(out.columns) ? out.columns.filter(function(c) { return c && typeof c.header === 'string' && c.header; }) : [];
    if (!columns.length) throw status(500, '"' + from + '" returned no columns ({ columns: [{ header }], rows: [{ values }] })');
    var list = Array.isArray(out.rows) ? out.rows : [];
    if (list.length > MAX_DOWNLOAD_ROWS) throw status(413, 'At most ' + MAX_DOWNLOAD_ROWS + ' rows in a download — narrow the list first');
    var actions = require('@xeplr/actions');
    var os = require('os');
    var fs = require('fs');
    var path = require('path');
    var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xeplr-factory-download-'));
    var file = path.join(dir, 'download.xlsx');
    try {
      var w = actions.writers.getWriter('xlsx').open(file, { title: out.title ? String(out.title) : undefined, subtitle: out.subtitle ? String(out.subtitle) : undefined, columns: columns });
      for (var i = 0; i < list.length; i++) {
        var r = list[i] || {};
        await w.writeRow({ values: Array.isArray(r.values) ? r.values : [], kind: r.kind === 'total' || r.kind === 'subtotal' ? r.kind : 'detail' });
      }
      await w.close();
      var name = String(out.filename || doc.name || 'download').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').slice(0, 120);
      if (!/\.xlsx$/i.test(name)) name += '.xlsx';
      return { filename: name, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: fs.readFileSync(file).toString('base64') };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  return { rows: rows, download: download, details: details, feed: feed, recordDetails: recordDetails, suggest: suggest, fieldOptions: fieldOptions, press: press, buttonOptions: buttonOptions, storeButtonFile: storeButtonFile, uploadLink: uploadLink };
}

/** The caller's access ({ roles, apis }), frozen all the way down — or null. */
function frozenAccess(access) {
  if (!access || typeof access !== 'object') return null;
  return deepFreeze(JSON.parse(JSON.stringify(access)));
}

function deepFreeze(o) {
  Object.keys(o).forEach(function(k) { if (o[k] && typeof o[k] === 'object') deepFreeze(o[k]); });
  return Object.freeze(o);
}

function status(code, message) {
  var e = new Error(message);
  e.status = code;
  return e;
}

module.exports = { createFunctionsStore: createFunctionsStore };
