// The routes. Full paths under /factory; the host mounts the router at its
// root, the same as @xeplr/jobs.
//
//   GET  /factory/screens                  every screen: latest version, draft waiting?
//   GET  /factory/screens/:key             latest published (?draft=true → the draft, else published)
//   PUT  /factory/screens/:key/draft       save the draft          { document }
//   POST /factory/screens/:key/publish     draft → next version, and its table changed to match   { confirmDrop?, confirmConvert? }
//   POST /factory/entities                 a new form: its list + edit screens as drafts   { entity, plural? }
//   GET  /factory/tables                   tables published screens use
//   GET  /factory/options/:table           [{ id, name }] for a dropdown; ?with=col adds the column a dependent one narrows by
//   GET  /factory/fields/:key/:field/options  [{ id, name }] for a choice whose options a function works out (data.source "function")
//   GET  /factory/records/:key             a screen's records
//   GET  /factory/records/:key/:id         one record
//   POST /factory/records/:key/save        create / update         { id?, values }
//   POST /factory/records/:key/delete      soft delete             { id }
//   POST /factory/files/:key/:field        one file for a file field (multipart "file")
//   GET  /factory/files/<stored path>      that file back, to whoever may read the record
//   GET  /factory/rows/:key                rows a function works out, for a list   ?node=&q=&filter=&pick=&kpi=&from=&to=&id=
//   GET  /factory/rows/:key/details        a cell's hover box for one row          ?node=&column=&id=
//   GET  /factory/download/:key            a list's Download: the .xlsx its function writes  ?node=&q=&filter=&pick=&kpi=&from=&to=
//   GET  /factory/feed/:key                a record's comments and history          ?node=&id=
//   GET  /factory/details/:key             what is known about a record             ?node=&id=&more=
//   POST /factory/buttons/:key/:button     press a button on one record            { id, note?, files?, values? }
//   POST /factory/buttons/:key/:button/files  a file the button's ask.file takes  multipart "file"
//   /factory/slack|text/designs|calls|channels|test   the message designers': lib/designRoutes.js
//
// Each route is in the access catalog (migrations-auth/), under the name in
// API_NAMES. With { access: true } a route answers only a caller whose
// req.access.apis — set by the auth gate from /auth/api/verify — holds its name.
//
// ONE FORM'S RECORDS. The record routes (list, get, save, delete, a file
// field's upload) are also opened, for one form only, by the same name and
// the screen's key: 'Save factory record: movement_edit'. An app grants that
// row to a role that should add those records and nobody else's —
// 'Save factory record' alone stays every form.
// Responses are xeplr's { code, message, error, dataArray }.

var express = require('express');
var { mountDesignRoutes } = require('./designRoutes');
var stopWhenGone = require('./stopWhenGone');
var { respond } = require('@xeplr/utils/lib/response');
var { HTTP, STATUS } = require('@xeplr/utils/isomorphic');

// Route → its row in the "apis" catalog. The names are the ones the
// migrations-auth SQL inserts; change one here and there together.
var API_NAMES = {
  listScreens: 'List factory screens',
  getScreen: 'Get factory screen',
  saveDraft: 'Save factory screen draft',
  publish: 'Publish factory screen',
  createEntity: 'Create factory form',
  listTables: 'List factory tables',
  listOptions: 'List factory options',
  listRecords: 'List factory records',
  getRecord: 'Get factory record',
  saveRecord: 'Save factory record',
  deleteRecord: 'Delete factory record',
  deleteScreen: 'Delete factory form',
  listFunctions: 'List factory functions',
  listRows: 'List factory rows',
  pressButton: 'Press factory button',
  uploadLink: 'Get factory upload link',
  viewDesigns: 'View factory designs',
  saveDesign: 'Save factory design',
  testDesign: 'Send factory design test'
};

/**
 * @param stores   { screens, records }
 * @param options.auth    a middleware for every route, or { view, write, design }
 * @param options.samples (req, kind) → [{ id, label, payload }] — what senders posted, for a designer's sample
 * @param options.access  true: each route also requires its API_NAMES entry in req.access.apis
 *                        (a record route: or that entry for its screen, "<name>: <screen key>")
 */
function createFactoryRouter(stores, options) {
  options = options || {};
  var areas = normalizeAuth(options.auth);
  // auth.view(name) → [the area's middleware, and the catalog check when asked for]
  var auth = {};
  ['view', 'write', 'design'].forEach(function(area) {
    auth[area] = function(name, perForm) { return options.access ? [areas[area], requireApi(name, perForm)] : [areas[area]]; };
  });
  var router = express.Router();
  router.use(express.json({ limit: '2mb' }));
  var screens = stores.screens;
  var records = stores.records;
  var files = stores.files;
  var functions = stores.functions;

  router.get('/factory/screens', auth.view(API_NAMES.listScreens), handle(async function(req) {
    return screens.list();
  }));

  router.get('/factory/screens/:key', auth.view(API_NAMES.getScreen), handle(async function(req) {
    var key = req.params.key;
    var wantDraft = req.query.draft === 'true' || req.query.draft === '1';
    var row = (wantDraft && await screens.draft(key)) || await screens.published(key);
    if (!row) throw status(404, 'Screen "' + key + '" does not exist');
    // Field names that are already columns: the designer shows them read-only,
    // because renaming one would leave its data behind.
    var lockedNames = [];
    if (row.document.source) {
      var cols = await records.columnsOf(row.document.source);
      lockedNames = (await require('./model').load()).inputNodes(row.document)
        .map(function(n) { return n.props.name; })
        .filter(function(name) { return cols.has(name); });
    }
    return [Object.assign({}, row, { lockedNames: lockedNames })];
  }));

  router.put('/factory/screens/:key/draft', auth.design(API_NAMES.saveDraft), handle(async function(req) {
    return [await screens.saveDraft(req.params.key, req.body && req.body.document, req.user)];
  }));

  router.post('/factory/screens/:key/publish', auth.design(API_NAMES.publish), handle(async function(req) {
    var body = req.body || {};
    var confirmDrop = Array.isArray(body.confirmDrop) ? body.confirmDrop.map(String) : [];
    var confirmConvert = Array.isArray(body.confirmConvert) ? body.confirmConvert.map(String) : [];
    var result = await records.publish(req.params.key, { confirmDrop: confirmDrop, confirmConvert: confirmConvert }, req.user);
    return [Object.assign({ screenKey: req.params.key }, result)];
  }));

  router.post('/factory/entities', auth.design(API_NAMES.createEntity), handle(async function(req) {
    return [await stores.entities.create(req.body || {}, req.user)];
  }));

  // Masters first, by the name a person knows them as, then every other table
  // a published screen reads. See records.tablesForPicker.
  router.get('/factory/tables', auth.view(API_NAMES.listTables), handle(async function() {
    return records.tablesForPicker();
  }));

  // THE APP'S FUNCTIONS a screen's events (and a flow's "let a function
  // decide") can pick — those registered with @xeplr/actions with an `event`.
  // Names, events and descriptions only: never the code. A design right, like
  // saving a draft, because it is what a designer chooses from.
  router.get('/factory/functions', auth.design(API_NAMES.listFunctions), handle(async function() {
    var registered;
    try { registered = require('@xeplr/actions').list(); } catch (err) { registered = []; }
    // A button's function also says what it takes, so the designer can offer
    // its parameters (and the values each may have) instead of a blank box.
    return registered.filter(function(a) { return a.event; }).map(function(a) {
      return { name: a.name, event: a.event, description: a.description || '', inputSchema: publicSchema(a.inputSchema) };
    });
  }));

  // DELETE A FORM. The design always goes; the table only when it is empty
  // and nothing else describes it — see records.removeScreen. A write right,
  // not a view one, and the same one publishing needs: both change what the
  // database holds.
  router.delete('/factory/screens/:key', auth.write(API_NAMES.deleteScreen), handle(async function(req) {
    return records.removeScreen(req.params.key, req.user);
  }));

  // A choice whose options a server function works out (event "fieldOptions"):
  // by screen and field — the function is the one the published screen names.
  // `values`: the fields it depends on (dependsOn), JSON; stopped when the caller leaves.
  router.get('/factory/fields/:key/:field/options', auth.view(API_NAMES.listOptions), handle(async function(req, res) {
    return functions.fieldOptions(req.params.key, req.params.field, req.user, req.access, { values: req.query.values, signal: stopWhenGone(req, res) });
  }));

  router.get('/factory/options/:table', auth.view(API_NAMES.listOptions), handle(async function(req) {
    return records.options(req.params.table, { with: req.query.with });
  }));

  // `belongsTo` + `belongsToId`: a sub-table on a form — the rows of this
  // table that belong to one record of another. See records.get.
  router.get('/factory/records/:key', auth.view(API_NAMES.listRecords, PER_FORM), handle(async function(req) {
    return records.get(req.params.key, null, req.user, {
      belongsTo: req.query.belongsTo,
      belongsToId: req.query.belongsToId
    }, req.access);
  }));

  router.get('/factory/records/:key/:id', auth.view(API_NAMES.getRecord, PER_FORM), handle(async function(req) {
    var row = await records.get(req.params.key, req.params.id, req.user, null, req.access);
    return Array.isArray(row) ? row : [row];
  }));

  router.post('/factory/records/:key/save', auth.write(API_NAMES.saveRecord, PER_FORM), handle(async function(req) {
    var saved = await records.save(req.params.key, req.body || {}, req.user, req.access);
    return Array.isArray(saved) ? saved : [saved];
  }));

  router.post('/factory/records/:key/delete', auth.write(API_NAMES.deleteRecord, PER_FORM), handle(async function(req) {
    var removed = await records.remove(req.params.key, req.body && req.body.id, req.user, req.access);
    return Array.isArray(removed) ? removed : [removed];
  }));

  // ── the app's functions, as a screen's controls name them ───────────────
  // The function and its parameters come from the published screen; the
  // request says only which list or button, and what the person typed. See
  // lib/functions.js.

  // A list's rows, worked out by a function (event "listRows"), with the
  // count for each filter chip. Reading, so a view right — as the list is.
  router.get('/factory/rows/:key', auth.view(API_NAMES.listRows), handle(async function(req) {
    return [await functions.rows(req.params.key, req.query.node, { q: req.query.q, filter: req.query.filter, pick: req.query.pick, kpi: req.query.kpi, from: req.query.from, to: req.query.to, id: req.query.id }, req.user, req.access)];
  }));

  // A list's Download (event "listDownload"): the file of what it shows, for
  // the same query. Reading, like its rows — the same catalog entry.
  router.get('/factory/download/:key', auth.view(API_NAMES.listRows), handle(async function(req) {
    return [await functions.download(req.params.key, req.query.node, { q: req.query.q, filter: req.query.filter, pick: req.query.pick, kpi: req.query.kpi, from: req.query.from, to: req.query.to }, req.user, req.access)];
  }));

  // One cell's hover box (event "rowDetails"). The same catalog entry: it is
  // more of the same rows, to the same people.
  router.get('/factory/rows/:key/details', auth.view(API_NAMES.listRows), handle(async function(req) {
    return functions.details(req.params.key, req.query.node, req.query.column, req.query.id, req.user, req.access);
  }));

  // A record's comments and history, for a feed (event "feedEntries").
  // Reading, like a list's rows — so the same catalog entry.
  router.get('/factory/feed/:key', auth.view(API_NAMES.listRows), handle(async function(req) {
    return [await functions.feed(req.params.key, req.query.node, req.query.id, req.user, req.access)];
  }));

  // What is known about a record, for a details panel (event "recordDetails").
  // Reading — the same catalog entry. ?more=1 when the person pressed "More".
  router.get('/factory/details/:key', auth.view(API_NAMES.listRows), handle(async function(req) {
    var more = req.query.more === '1' || req.query.more === 'true';
    return [await functions.recordDetails(req.params.key, req.query.node, req.query.id, more, req.user, req.access)];
  }));

  // An autocomplete field's suggestions for what was typed (event "suggest").
  // Reading, like a list's rows — so the same catalog entry: an app adds no
  // row for it.
  router.get('/factory/suggest/:key', auth.view(API_NAMES.listRows), handle(async function(req) {
    return functions.suggest(req.params.key, req.query.node, req.query.q, req.user, req.access);
  }));

  // A button's press on one record (event "button"). A write right: a
  // button changes something — that is what it is for.
  router.post('/factory/buttons/:key/:button', auth.write(API_NAMES.pressButton), handle(async function(req) {
    return [await functions.press(req.params.key, req.params.button, req.body || {}, req.user, req.access)];
  }));

  // A signed link a recorder sends its whole video to (event "uploadLink",
  // the recorder's uploadFrom). A write right, per screen: whoever records on
  // this screen — "Get factory upload link: <screen>" for a person who has
  // only that screen (a candidate on a link). The body says only which
  // recorder and the video's type and size; the request's Origin header is
  // the page that will send (a Drive link must name it for the browser).
  router.post('/factory/upload-link/:key', auth.write(API_NAMES.uploadLink, PER_FORM), handle(async function(req) {
    var b = req.body || {};
    return [await functions.uploadLink(req.params.key, b.node, { contentType: b.contentType, bytes: b.bytes, origin: req.get('origin') }, req.user, req.access)];
  }));

  // What a checklist in a button's popup offers for one record (event
  // "buttonOptions"). Part of pressing it — the popup asks as it opens — so
  // the same right, and no row of its own.
  router.get('/factory/buttons/:key/:button/options', auth.write(API_NAMES.pressButton), handle(async function(req) {
    return functions.buttonOptions(req.params.key, req.params.button, req.query.id, req.query.field, req.user, req.access);
  }));

  // A file a button's ask.file takes, stored before the press. Part of
  // pressing it, so guarded by the same right — no row of its own.
  router.post('/factory/buttons/:key/:button/files', auth.write(API_NAMES.pressButton), receive('file'), handle(async function(req) {
    return [await functions.storeButtonFile(req.params.key, req.params.button, req.file, req.user)];
  }));

  // ── files ───────────────────────────────────────────────────────────────
  // A file field's value is a path, so uploading one is saving a record's
  // value: the upload is guarded like save, and reading it back like get.
  // Neither adds a row to the access catalog.

  router.post('/factory/files/:key/:field', auth.write(API_NAMES.saveRecord, PER_FORM), receive('file'), handle(async function(req) {
    return [await files.store(req.params.key, req.params.field, req.file)];
  }));

  // The stored path is the rest of the URL — a RegExp because a trailing
  // wildcard is spelt differently in express 4 and 5.
  router.get(/^\/factory\/files\/(.+)$/, auth.view(API_NAMES.getRecord), async function(req, res) {
    try {
      var file = await files.download(req.params[0]);
      res.download(file.path, file.name);
    } catch (err) {
      sendError(res, err);
    }
  });

  /**
   * multer, for one file, made on the first upload. Its middleware ends with
   * an error handler of its own; this runs the chain and turns what it refuses
   * into the same { code, message, … } as every other route.
   */
  function receive(fieldName) {
    return async function(req, res, next) {
      var chain;
      try {
        chain = await files.uploadChain(fieldName);
      } catch (err) {
        return sendError(res, err);                 // multer is not installed
      }
      var steps = chain.slice(0, -1);
      var i = 0;
      (function step(err) {
        if (err) return sendError(res, uploadError(err));
        var fn = steps[i++];
        if (!fn) return next();
        try { fn(req, res, step); } catch (e) { step(e); }
      })();
    };
  }

  // The message designers' routes (lib/designRoutes.js): plain JSON, for ui-factory's client.
  mountDesignRoutes(router, stores.designs, auth, API_NAMES, options.samples);

  return router;
}

/**
 * What a designer is told a function takes: names, types, whether required,
 * the allowed values and descriptions. Nothing else a schema might carry.
 */
function publicSchema(schema) {
  return (Array.isArray(schema) ? schema : []).filter(function(f) { return f && f.name; }).map(function(f) {
    var out = { name: f.name, type: f.type || 'string', required: Boolean(f.required) };
    if (f.default !== undefined) out.default = f.default;
    if (Array.isArray(f.options)) out.options = f.options;
    if (f.description) out.description = f.description;
    if (f.label) out.label = f.label;
    return out;
  });
}

/** One place for the try/catch every xeplr route has, and the error → status mapping. */
function handle(fn) {
  return async function(req, res) {
    try {
      var rows = await fn(req, res);
      respond(res, HTTP.OK, STATUS.SUCCESS, 'success', { dataArray: rows || [] });
    } catch (err) {
      sendError(res, err);
    }
  };
}

function sendError(res, err) {
  var name = err && err.name;
  if (name === 'ValidationError') {
    // schema-handler: one entry per field that failed.
    return res.status(HTTP.VALIDATION_ERROR).send({ code: STATUS.BAD_REQUEST, message: err.message, error: { fields: err.details || err.fields || [] }, dataArray: [], updatedIds: [] });
  }
  var pgCode = err && err.code;
  var httpStatus = err && err.status
    || (pgCode === '23503' ? HTTP.CONFLICT          // foreign key: a dropdown id that does not exist
      : pgCode === '23505' ? HTTP.CONFLICT          // unique
      : pgCode === '23502' || pgCode === '22P02' || pgCode === '22001' || pgCode === '22003' ? HTTP.BAD_REQUEST
      : HTTP.SERVER_ERROR);
  var message = err && err.message ? err.message : 'Something went wrong';
  if (pgCode === '23503') message = 'A chosen option no longer exists: ' + (err.detail || err.message);
  var body = {
    code: httpStatus >= 500 ? STATUS.SERVER_ERROR : STATUS.BAD_REQUEST,
    message: httpStatus >= 500 && !err.status ? 'Something went wrong' : message,
    error: err && err.fields ? { fields: err.fields } : null,
    dataArray: err && err.body ? [err.body] : [],
    updatedIds: []
  };
  if (httpStatus >= 500) console.error('[factory]', err);
  return res.status(httpStatus).send(body);
}

function status(code, message) {
  var e = new Error(message);
  e.status = code;
  return e;
}

/** What multer refuses on its own, said the way this package says everything else. */
function uploadError(err) {
  var code = err && err.code;
  if (code === 'LIMIT_FILE_SIZE') return status(HTTP.BAD_REQUEST, 'That file is larger than this app accepts');
  if (code === 'LIMIT_UNEXPECTED_FILE') return status(HTTP.BAD_REQUEST, 'Send one file, in a form field named "file"');
  return err;
}

// A record route also answers to its name for one form: "<name>: <screen key>".
var PER_FORM = true;

/** "Save factory record" for the screen "movement_edit" -> "Save factory record: movement_edit". */
function formApiName(name, screenKey) {
  return name + ': ' + screenKey;
}

/**
 * The caller may use this route only if its access list names it — or, for a
 * record route (`perForm`), names it for this screen (formApiName).
 *
 * FAILS CLOSED: a request with no req.access at all is refused, not waved
 * through — it means the router is mounted where no auth gate ran, and "we
 * could not tell" must never read as "allowed".
 */
function requireApi(name, perForm) {
  return function(req, res, next) {
    var apis = req.access && req.access.apis;
    if (!Array.isArray(apis)) {
      return res.status(HTTP.FORBIDDEN).send({ code: STATUS.FORBIDDEN, message: 'No access information on the request — mount @xeplr/factory behind the auth gate', error: null, dataArray: [], updatedIds: [] });
    }
    var key = perForm && req.params && req.params.key;
    if (apis.indexOf(name) === -1 && !(key && apis.indexOf(formApiName(name, key)) !== -1)) {
      return res.status(HTTP.FORBIDDEN).send({ code: STATUS.FORBIDDEN, message: 'Access denied: ' + name, error: null, dataArray: [], updatedIds: [] });
    }
    next();
  };
}

function normalizeAuth(auth) {
  var noop = function(req, res, next) { next(); };
  if (!auth) return { view: noop, write: noop, design: noop };
  if (typeof auth === 'function') return { view: auth, write: auth, design: auth };
  return { view: auth.view || noop, write: auth.write || auth.view || noop, design: auth.design || auth.write || noop };
}

module.exports = createFactoryRouter;
module.exports.formApiName = formApiName;
module.exports.API_NAMES = API_NAMES;
