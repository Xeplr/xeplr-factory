// Raw-knex tenancy (lib/tenancy.js) with an open level: a request's '*'.
// Same rule as @xeplr/db's BaseModel — this only builds the SQL, no database.
var { test } = require('node:test');
var assert = require('node:assert/strict');
var knex = require('knex')({ client: 'pg' });
var db = require('@xeplr/db');
var { scope, stampTenant } = require('../lib/tenancy');

db.registerMTs({ l1: { name: 'studioId', header: 'x-studio-id' }, l2: { name: 'clientId', header: 'x-client-id' } });
var BOTH = new Set(['mtId1', 'mtId2', 'isActive']);
var ONE = new Set(['mtId1', 'isActive']);

function asRequest(headers, fn) {
  var out;
  db.mtMiddleware()({ headers: headers }, {}, function() { out = fn(); });
  return out;
}
function where(headers, columns) {
  return asRequest(headers, function() { return scope(knex('jobs'), 'jobs', columns).toSQL().toNative(); });
}

test('studio "*" with a client: the client exactly, or a row shared with everyone', function() {
  var q = where({ 'x-studio-id': '*', 'x-client-id': 'c1' }, BOTH);
  assert.equal(q.sql, 'select * from "jobs" where (("jobs"."mtId2" = $1) or ("jobs"."mtId1" = $2 and "jobs"."mtId2" = $3)) and "jobs"."isActive" = $4');
  assert.deepEqual(q.bindings, ['c1', '*', '*', true]);
});

test('nothing open: each level its id or "*", as before', function() {
  var q = where({ 'x-studio-id': 's1', 'x-client-id': 'c1' }, BOTH);
  assert.match(q.sql, /\("jobs"."mtId1" = \$1 or "jobs"."mtId1" = \$2\) and \("jobs"."mtId2" = \$3 or "jobs"."mtId2" = \$4\)/);
});

test('every level open: only the rows shared with everyone; a level left out: nothing', function() {
  var all = where({ 'x-studio-id': '*', 'x-client-id': '*' }, BOTH);
  assert.equal(all.sql, 'select * from "jobs" where (("jobs"."mtId1" = $1 and "jobs"."mtId2" = $2)) and "jobs"."isActive" = $3');
  assert.match(where({ 'x-studio-id': '*' }, BOTH).sql, /1 = 0/);
  var one = where({ 'x-studio-id': '*', 'x-client-id': 'c1' }, ONE);   // a one-level table: only its everyone rows
  assert.equal(one.sql, 'select * from "jobs" where (("jobs"."mtId1" = $1)) and "jobs"."isActive" = $2');
});

test('a write through an open level never reaches the rows shared with everyone', function() {
  var q = asRequest({ 'x-studio-id': '*', 'x-client-id': 'c1' }, function() {
    return scope(knex('jobs'), 'jobs', BOTH, { write: true }).update({ name: 'x' }).toSQL().toNative();
  });
  assert.match(q.sql, /and not \("jobs"."mtId1" = \$\d+ and "jobs"."mtId2" = \$\d+\)/);
  var plain = asRequest({ 'x-studio-id': 's1', 'x-client-id': 'c1' }, function() {
    return scope(knex('jobs'), 'jobs', BOTH, { write: true }).update({ name: 'x' }).toSQL().toNative();
  });
  assert.doesNotMatch(plain.sql, /not \(/, 'nothing open: as before');
});

test('an insert with a level open is refused, 403 TENANT_OPEN_WRITE', function() {
  assert.throws(function() {
    asRequest({ 'x-studio-id': '*', 'x-client-id': 'c1' }, function() { return stampTenant({ name: 'x' }, BOTH); });
  }, function(err) { return err.status === 403 && err.code === 'TENANT_OPEN_WRITE'; });
  var row = asRequest({ 'x-studio-id': 's1', 'x-client-id': 'c1' }, function() { return stampTenant({ name: 'x' }, BOTH); });
  assert.deepEqual([row.mtId1, row.mtId2], ['s1', 'c1']);
});
