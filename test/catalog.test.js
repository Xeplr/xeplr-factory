// The catalog is exactly what the router serves: every route lib/router.js
// answers is in lib/catalog.js with a declared group, and nothing in the
// catalog is a route that does not exist. Listed from the REAL router with
// @xeplr/auth's catalogCheck, never a hand-kept list. Needs no database: the
// router only reads its stores when a request comes in.
var test = require('node:test');
var assert = require('node:assert/strict');
var express = require('express');
var check = require('@xeplr/auth').catalogCheck;

check.recordRoutes(express);   // before the router is built
var createFactoryRouter = require('../lib/router');
var catalog = require('../lib/catalog');
var factory = require('../index');

// The file download is a RegExp route (express 4 and 5 spell a trailing
// wildcard differently); auth's matcher spells it '/factory/files/*'.
// (listRoutes joins String(regex) as a path, so its closing '/' is trimmed.)
var FILES_RE = /^\/factory\/files\/(.+)$/.source;
function mapPath(p) { return p === '/' + FILES_RE ? '/factory/files/*' : p; }

function served(options) {
  var app = express();
  app.use(createFactoryRouter({}, options));
  var listed = check.listRoutes(app, { mapPath: mapPath });
  assert.deepEqual(listed.unknown || [], [], 'every router was built after recordRoutes');
  return listed.routes.map(function(r) { return r.method.toUpperCase() + ' ' + r.path; }).sort();
}

test('every route the router serves is in the catalog, and nothing else', function() {
  var inCatalog = catalog.routes.map(function(r) { return r.method + ' ' + r.path; }).sort();
  var noop = function(req, res, next) { next(); };
  // As hosts mount it, and bare: the options never change which routes exist.
  assert.deepEqual(inCatalog, served({ access: true, auth: { view: noop, write: noop, design: noop } }));
  assert.deepEqual(inCatalog, served());
});

test('every route names a group the catalog declares; menus too', function() {
  var groups = new Set(catalog.groups);
  catalog.routes.concat(catalog.menus).forEach(function(r) {
    assert.ok(r.public || groups.has(r.group), (r.path || r.name) + ' → ' + r.group);
  });
  assert.equal(catalog.source, require('../package.json').name);
});

// "label": the apis row that guards the route today (API_NAMES). Auth copies
// that row's grants onto the new path row, so it must be a row
// migrations-auth/ really inserts, in the route's own group.
test('every route names its label row: one migrations-auth inserts, in the same group', function() {
  var fs = require('node:fs');
  var path = require('node:path');
  var dir = path.join(__dirname, '..', 'migrations-auth');
  var rows = {};   // label → group, from ('<name>', '<group>') in the SQL
  fs.readdirSync(dir).filter(function(f) { return f.endsWith('.sql'); }).forEach(function(f) {
    var sql = fs.readFileSync(path.join(dir, f), 'utf8');
    var re = /'([^']+)',\s*'(factory:[a-z]+)'/g;
    var m;
    while ((m = re.exec(sql))) rows[m[1]] = m[2];
  });
  var names = new Set(Object.values(factory.API_NAMES));
  catalog.routes.forEach(function(r) {
    var where = r.method + ' ' + r.path;
    assert.ok(r.label, where + ' has no label');
    assert.ok(names.has(r.label), where + ': ' + r.label + ' is not in API_NAMES');
    assert.ok(rows[r.label], where + ': no migrations-auth row named ' + r.label);
    assert.equal(rows[r.label], r.group, where + ': ' + r.label + ' is in ' + rows[r.label]);
  });
});

test('the package exports it beside router()', function() {
  assert.equal(factory.catalog, catalog);
});
