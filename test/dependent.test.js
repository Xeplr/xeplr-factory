// A DEPENDENT DROPDOWN, SERVED. A defect sub type belongs to a failure type;
// the complaint's sub type dropdown offers only the ones of the type chosen
// (filterBy). The browser narrows; the server is what holds — the options
// carry the column only when a published screen narrows by it, a save whose
// pair does not match is refused, and so is a publish naming a column the
// table does not have.
//
// Real Postgres, like the rest of the suite; skipped out loud without one.

var { test, before, after } = require('node:test');
var assert = require('node:assert/strict');
var http = require('node:http');
var express = require('express');
var knexLib = require('knex');
var { registerMTs, runWithMt } = require('@xeplr/db');
var factory = require('..');
var applyMigrations = require('./applyMigrations');

var DB = 'xeplr_factory_dependent_' + process.pid;
var admin, knex, server, base, model, skip = null;

async function call(method, url, body, company) {
  var headers = { 'x-company-id': company || 'c1' };
  if (body) headers['content-type'] = 'application/json';
  var res = await fetch(base + url, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
}

before(async function() {
  admin = knexLib({ client: 'pg', connection: { database: 'postgres' } });
  try { await admin.raw('SELECT 1'); } catch (err) { skip = 'no Postgres available (' + err.message + ')'; return; }
  await admin.raw('DROP DATABASE IF EXISTS ??', [DB]);
  await admin.raw('CREATE DATABASE ??', [DB]);
  knex = knexLib({ client: 'pg', connection: { database: DB } });
  await applyMigrations(knex);

  registerMTs({ l1: { name: 'companyId', header: 'x-company-id' } });
  model = await import('@xeplr/ui-factory/model');
  await factory.init({ knex: knex });

  var app = express();
  app.use(function(req, res, next) {
    req.user = { id: 'u1' };
    runWithMt({ mtId1: req.headers['x-company-id'] }, next);
  });
  app.use(factory.router());
  server = http.createServer(app);
  await new Promise(function(r) { server.listen(0, r); });
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async function() {
  if (server) await new Promise(function(r) { server.close(r); });
  if (knex) await knex.destroy();
  if (admin && !skip) await admin.raw('DROP DATABASE IF EXISTS ??', [DB]);
  if (admin) await admin.destroy();
});

async function publish(screens) {
  for (var doc of [screens.edit, screens.list]) {
    var d = await call('PUT', '/factory/screens/' + doc.id + '/draft', { document: doc });
    assert.equal(d.status, 200, doc.id + ': ' + JSON.stringify(d.body));
  }
  for (var key of [screens.edit.id, screens.list.id]) {
    var p = await call('POST', '/factory/screens/' + key + '/publish');
    assert.equal(p.status, 200, key + ': ' + p.body.message);
  }
}
async function save(screen, values, id, company) {
  return call('POST', '/factory/records/' + screen + '/save', id ? { id: id, values: values } : { values: values }, company);
}
var idOf = function(res) { return res.body.dataArray[0].id; };

test('a dropdown narrowed by the one above it', async function(t) {
  if (skip) { t.skip(skip); return; }

  var dim, surf, oversize, scratch, complaintId;

  await t.test('publish: the masters, then the complaint naming the column', async function() {
    await publish(model.screensFromSpec({ entity: 'failure_type', fields: [{ label: 'Name', required: true }] }));
    await publish(model.screensFromSpec({ entity: 'defect_sub_type', fields: [
      { label: 'Name', required: true },
      { label: 'Failure type', type: 'dropdown', table: 'failure_types', required: true }
    ] }));
    await publish(model.screensFromSpec({ entity: 'complaint', fields: [
      { label: 'Title', required: true },
      { label: 'Failure type', type: 'dropdown', table: 'failure_types' },
      { label: 'Defect sub type', type: 'dropdown', table: 'defect_sub_types', filterBy: 'failureTypeId' }
    ] }));
    dim = idOf(await save('failure_type_edit', { name: 'Dimension' }));
    surf = idOf(await save('failure_type_edit', { name: 'Surface' }));
    oversize = idOf(await save('defect_sub_type_edit', { name: 'Oversize', failureTypeId: dim }));
    scratch = idOf(await save('defect_sub_type_edit', { name: 'Scratch', failureTypeId: surf }));
  });

  await t.test('options: the column comes along only when a screen narrows by it', async function() {
    var plain = await call('GET', '/factory/options/defect_sub_types');
    assert.deepEqual(plain.body.dataArray.map(function(o) { return Object.keys(o).sort().join(); }), ['id,name', 'id,name']);
    var narrowed = await call('GET', '/factory/options/defect_sub_types?with=failureTypeId');
    assert.equal(narrowed.status, 200, narrowed.body.message);
    assert.deepEqual(narrowed.body.dataArray, [
      { id: oversize, name: 'Oversize', failureTypeId: dim },
      { id: scratch, name: 'Scratch', failureTypeId: surf }
    ]);
    var other = await call('GET', '/factory/options/defect_sub_types?with=recordCreatedBy');
    assert.equal(other.status, 404, 'a column no screen narrows by is not read');
    var elsewhere = await call('GET', '/factory/options/failure_types?with=failureTypeId');
    assert.equal(elsewhere.status, 404, 'nor the column on a table it does not narrow');
  });

  await t.test('save: a pair that belongs together', async function() {
    var ok = await save('complaint_edit', { title: 'Bore too large', failureTypeId: dim, defectSubTypeId: oversize });
    assert.equal(ok.status, 200, ok.body.message);
    complaintId = idOf(ok);
    var none = await save('complaint_edit', { title: 'Not sorted yet' });
    assert.equal(none.status, 200, 'neither chosen is fine');
  });

  await t.test('save: a sub type of another type is refused, on the field', async function() {
    var bad = await save('complaint_edit', { title: 'Mixed', failureTypeId: dim, defectSubTypeId: scratch });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
    assert.match(bad.body.message, /"Defect sub type" must be one of the options for the "Failure type" chosen/);
    assert.deepEqual(bad.body.error.fields.map(function(f) { return f.field; }), ['defectSubTypeId']);
  });

  await t.test('save: a sub type with no type above it is refused', async function() {
    var bad = await save('complaint_edit', { title: 'Orphan', defectSubTypeId: scratch });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
    assert.match(bad.body.message, /needs "Failure type" chosen first/);
  });

  await t.test('update: changing only the type above, so the saved sub type no longer fits, is refused', async function() {
    var bad = await save('complaint_edit', { title: 'Bore too large', failureTypeId: surf, defectSubTypeId: oversize }, complaintId);
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
    var both = await save('complaint_edit', { title: 'Bore too large', failureTypeId: surf, defectSubTypeId: null }, complaintId);
    assert.equal(both.status, 200, 'with the sub type emptied it saves: ' + both.body.message);
    var again = await save('complaint_edit', { title: 'Bore too large', failureTypeId: surf, defectSubTypeId: scratch }, complaintId);
    assert.equal(again.status, 200, again.body.message);
  });

  await t.test('another company\'s sub type is no choice at all', async function() {
    // Written straight in: company c2 has no screens of its own here.
    var theirs = 'theirs-1';
    await knex('defect_sub_types').insert({ id: theirs, name: 'Theirs', failureTypeId: surf, mtId1: 'c2', isActive: true });
    var bad = await save('complaint_edit', { title: 'Borrowed', failureTypeId: surf, defectSubTypeId: theirs });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
  });

  await t.test('publish: a column the table does not have is refused by name', async function() {
    var s = model.screensFromSpec({ entity: 'inspection', fields: [
      { label: 'Failure type', type: 'dropdown', table: 'failure_types' },
      { label: 'Defect sub type', type: 'dropdown', table: 'defect_sub_types', filterBy: { field: 'failureTypeId', column: 'typeId' } }
    ] });
    assert.equal((await call('PUT', '/factory/screens/inspection_edit/draft', { document: s.edit })).status, 200);
    var res = await call('POST', '/factory/screens/inspection_edit/publish');
    assert.equal(res.status, 422);
    assert.match(res.body.message, /table "defect_sub_types" has no column "typeId" to narrow by/);
  });
});
