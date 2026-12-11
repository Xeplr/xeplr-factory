// The design routes' access rows, applied for real: @xeplr/auth's own
// migrations, then this package's migrations-auth/ on top, on a scratch
// Postgres — as an auth server applies them through XEPLR_AUTH_MIGRATIONS.
// (auth seeds Super Admin, Admin, Editor, Viewer.) Admin and Editor may view,
// save and test; a Viewer may only look; running again adds nothing.
// Skipped, out loud, when there is no Postgres.

var { test, before, after } = require('node:test');
var assert = require('node:assert/strict');
var os = require('node:os');
var fs = require('node:fs');
var path = require('node:path');
var { Client } = require('pg');

var OURS = path.join(__dirname, '..', 'migrations-auth');
var AUTHS = path.join(path.dirname(require.resolve('@xeplr/auth/package.json')), 'migrations');
var DB = 'xeplr_factory_design_access_' + process.pid;
var PG = { host: 'localhost', port: 5432, user: os.userInfo().username, password: '' };
var client, skip = null;

before(async function() {
  var probe = new Client(Object.assign({}, PG, { database: 'postgres' }));
  try { await probe.connect(); } catch (err) { skip = 'no Postgres available (' + err.message + ')'; return; } finally { await probe.end().catch(function() {}); }
  process.env.AUTH_SUPER_ADMIN_EMAIL = process.env.AUTH_SUPER_ADMIN_EMAIL || 'admin@factory.test';
  process.env.AUTH_SUPER_ADMIN_PASSWORD = process.env.AUTH_SUPER_ADMIN_PASSWORD || 'scratch-only-' + Date.now();
  var xdb = require('@xeplr/db');
  await xdb.ensureDatabaseFor(PG, DB);
  await xdb.resolveConfig('FACTORY_DESIGN_ACCESS_TEST', PG);
  await xdb.sqlMigrator.up({ db: DB, dir: AUTHS, extDir: OURS, type: 'precede', connectionName: 'factory_design_access_test' });
  client = new Client(Object.assign({}, PG, { database: DB }));
  await client.connect();
});

after(async function() {
  if (client) await client.end().catch(function() {});
  if (skip) return;
  var a = new Client(Object.assign({}, PG, { database: 'postgres' }));
  await a.connect();
  await a.query('DROP DATABASE IF EXISTS "' + DB + '" WITH (FORCE)').catch(function() {});
  await a.end();
});

test('the design routes\' rows reach Admin and Editor; a Viewer only looks', async function(t) {
  if (skip) return t.skip(skip);
  var API = require('..').API_NAMES;
  var rows = (await client.query(
    'SELECT a.name, a."apiGroup", array_remove(array_agg(r.name), NULL) AS roles FROM apis a ' +
    'LEFT JOIN "apisRolesMapping" m ON m."apiId" = a.id LEFT JOIN roles r ON r.id = m."roleId" ' +
    'WHERE a.name = ANY($1) GROUP BY a.name, a."apiGroup"', [[API.viewDesigns, API.saveDesign, API.testDesign]])).rows;
  var by = {};
  rows.forEach(function(r) { by[r.name] = r; });
  function has(api, role) { return by[api] && by[api].roles.indexOf(role) !== -1; }
  ['Super Admin', 'Admin', 'Editor', 'Viewer'].forEach(function(role) { assert.ok(has(API.viewDesigns, role), role + ' views'); });
  ['Super Admin', 'Admin', 'Editor'].forEach(function(role) { assert.ok(has(API.saveDesign, role) && has(API.testDesign, role), role + ' designs'); });
  assert.ok(!has(API.saveDesign, 'Viewer') && !has(API.testDesign, 'Viewer'), 'a Viewer neither saves nor sends');
});

test('running it again adds nothing', async function(t) {
  if (skip) return t.skip(skip);
  async function count() { return (await client.query('SELECT (SELECT count(*) FROM apis) + (SELECT count(*) FROM "apisRolesMapping") AS n')).rows[0].n; }
  var n = await count();
  for (var f of fs.readdirSync(OURS).filter(function(x) { return x.endsWith('.sql'); }).sort()) await client.query(fs.readFileSync(path.join(OURS, f), 'utf8'));
  assert.equal(await count(), n);
});
