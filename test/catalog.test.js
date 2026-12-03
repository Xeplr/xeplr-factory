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

test('the package exports it beside router()', function() {
  assert.equal(factory.catalog, catalog);
});
