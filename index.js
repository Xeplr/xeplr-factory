// @xeplr/factory — the server side of @xeplr/ui-factory.
//
// Screens are designed in the builder (or drafted by Claude) and saved here as
// versioned designs; the records they create live in the app's REAL tables —
// one table per entity, one column per field — which the app creates with
// ordinary migrations (`xeplr-factory migration`).
//
//   var factory = require('@xeplr/factory')
//   await factory.init({ knex: appKnex })                  // or { database, connection }
//   app.use(factory.router({ auth: auth.mtMembershipGate }))
//
// Before first use: `xeplr-factory-migrate up` (creates factory_screens), and
// the access rows in migrations-auth/.

var path = require('path');
var { getConnection, getMtConfig, runWithMt } = require('@xeplr/db');
var createFactoryRouter = require('./lib/router');
var { createScreensStore } = require('./lib/screens');
var { createRecordsStore } = require('./lib/records');
var { createFunctionsStore } = require('./lib/functions');
var { createFilesStore } = require('./lib/files');
var { refuseHookFiles } = require('./lib/hooks');
var { createEntitiesStore } = require('./lib/entities');
var { FactoryModel, createModels } = require('./lib/factoryModel');
var { scopedTable } = require('./lib/table');
var { createDesignsStore } = require('./lib/designs');
var { designFunctions } = require('./lib/designFunctions');

var requiredEnv = [];

var _knex = null;
var _stores = null;

/**
 * @param config.knex        the app's knex instance — the database the entity tables are in
 * @param config.database    …or open one: the app database name
 * @param config.connection  its connection (encrypted string or { host, port, user, password })
 * @param config.connectionName  default 'factory'
 * @param config.models      [TaskModel, …] — classes extending FactoryModel, see lib/factoryModel.js
 *
 * A file field's uploads are kept in each tenant's own folder under
 * XEPLR_DATA_DIR (@xeplr/actions' requiredEnv), in screens/. `filesDir` is gone.
 */
async function init(config) {
  config = config || {};
  if (config.knex) {
    _knex = config.knex;
  } else {
    var dbName = config.database || process.env.DB_FACTORY;
    if (!dbName) throw new Error('@xeplr/factory: no database. Pass { knex } or { database, connection } (or set DB_FACTORY).');
    _knex = await getConnection(dbName, config.connection, { bind: false, connectionName: config.connectionName || 'factory' });
  }
  // Code around a screen's records is picked BY NAME in the screen's events
  // (lib/hooks.js). 1.x hook files would be ignored — so they stop startup.
  refuseHookFiles(config.hooks);
  var models = createModels(config.models);        // throws on a malformed model, at startup
  var screens = createScreensStore(_knex);
  var records = createRecordsStore(_knex, screens, models);
  var entities = createEntitiesStore(_knex, screens, records);
  var files = createFilesStore(records, { filesDir: config.filesDir });
  var functions = createFunctionsStore(_knex, screens, models, files);
  var designs = createDesignsStore(_knex);
  _stores = { screens: screens, records: records, entities: entities, models: models, files: files, functions: functions, designs: designs };
  return _stores;
}

function stores() {
  if (!_stores) throw new Error('@xeplr/factory: call init() before router()');
  return _stores;
}

/**
 * @param options.auth     middleware for every route, or { view, write, design }
 * @param options.access   true: each route also checks its API_NAMES row
 * @param options.samples  (req, kind) → [{ id, label, payload }]: what senders really
 *                         posted, offered as a message designer's sample
 */
function router(options) {
  return createFactoryRouter(stores(), options);
}

/**
 * Publish the screens an app ships with — its starting designs — the first
 * time it runs.
 *
 * ONLY screens with no published version are published. Once a person has
 * refined a screen in the designer, the database is the design and the file is
 * history, so a restart never puts the file back over their work.
 *
 * Shared by every tenant: published with '*' in each tenancy level, so every
 * company starts from the same screens (a company's own later version wins
 * for that company). Ordered so a table is created before a dropdown points
 * at it, and a list after the form whose table it shows.
 *
 * @param documents  screen documents, in any order
 * @param options.user  who to record as the publisher (default { id: 'system' })
 * @returns {{ published: string[], kept: string[] }}
 */
async function publishScreens(documents, options) {
  var s = stores();
  var user = (options && options.user) || { id: 'system' };
  var model = await require('./lib/model').load();
  var cfg = getMtConfig();
  var everyone = {};
  if (cfg.enabled) for (var level = 1; level <= cfg.levels; level++) everyone['mtId' + level] = '*';

  var ordered = orderForPublish(documents || [], model);
  return runWithMt(everyone, async function() {
    var result = { published: [], kept: [] };
    for (var i = 0; i < ordered.length; i++) {
      var doc = ordered[i];
      if (await s.screens.published(doc.id)) { result.kept.push(doc.id); continue; }
      await s.screens.saveDraft(doc.id, doc, user);
      try {
        await s.records.publish(doc.id, {}, user);
      } catch (err) {
        err.message = 'Could not publish screen "' + doc.id + '": ' + err.message;
        throw err;
      }
      result.published.push(doc.id);
    }
    return result;
  });
}

/** Forms whose table others point at first, forms next, lists (no fields) last. */
function orderForPublish(documents, model) {
  var forms = documents.filter(function(d) { return d.source && model.inputNodes(d).length; });
  var rest = documents.filter(function(d) { return forms.indexOf(d) === -1; });
  var bySource = {};
  forms.forEach(function(d) { bySource[d.source] = d; });
  var done = [];
  var visiting = new Set();
  function visit(d) {
    if (done.indexOf(d) !== -1 || visiting.has(d)) return;     // a cycle is published in file order
    visiting.add(d);
    model.inputNodes(d).forEach(function(n) {
      var data = n.props && n.props.data;
      if (data && data.source === 'table' && bySource[data.table] && bySource[data.table] !== d) visit(bySource[data.table]);
    });
    done.push(d);
  }
  forms.forEach(visit);
  return done.concat(rest);
}

/** Add or replace a table's model after init. */
function registerModel(Model) {
  stores().models.register(Model);
}

/**
 * knex on a form's table with the factory's rules applied — this request's
 * company, active rows, audit columns, the model's getters and setters, soft
 * delete. See lib/table.js.
 *
 *   var open = await factory.table('tasks').where({ status: 'todo' })
 *   await factory.table('tasks', { user: req.user }).insert({ title: 'Plant seeds' })
 */
function table(name, options) {
  if (!_knex) throw new Error('@xeplr/factory: call init() before table()');
  return scopedTable(_knex, stores().models, name, options);
}

/** 1.x attached hook files here. Gone in 2: says what replaced it, rather than quietly doing nothing. */
function registerHooks() {
  refuseHookFiles({ registerHooks: true });
}

module.exports = {
  requiredEnv: requiredEnv,
  init: init,
  router: router,
  // Every route router() serves, by group: mount { router, catalog } with
  // @xeplr/base-apis 3.3 and each route is registered with the app's auth.
  catalog: require('./lib/catalog'),
  stores: stores,
  registerHooks: registerHooks,
  registerModel: registerModel,
  table: table,
  FactoryModel: FactoryModel,
  publishScreens: publishScreens,
  // MESSAGE DESIGNS (factory_designs): what ui-factory's Slack designer makes.
  // designs().get('slack', id) → { id, name, document } — the document is what
  // @xeplr/actions' slack-send takes as its message.
  designs: function() { return stores().designs; },
  // Screen functions for a list of designs: designFunctions({ kind, list, remove, usedBy, when }).
  designFunctions: function(opts) { return designFunctions(function() { return stores().designs; }, opts); },
  // For an app that runs migrations itself: factory_screens into its own
  // database, and the access rows into the auth database (XEPLR_AUTH_MIGRATIONS).
  migrationsDir: path.join(__dirname, 'migrations'),
  authMigrationsDir: path.join(__dirname, 'migrations-auth'),
  API_NAMES: createFactoryRouter.API_NAMES,
  // "Save factory record: movement_edit" — the access row opening one form's records.
  formApiName: createFactoryRouter.formApiName
};
