// A table shared at a tenancy level (its model's sharedLevels): its rows store
// '*' there whoever writes them, and its files sit in the shared folder — so
// every studio on a project, and its client, read the same rows and files.
// Levels as an app like Archmatic has them: studio (l1), project (l2).
//
// Against a real Postgres, like the rest of the suite; skipped, out loud, when
// there is none.

var { test, before, after } = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var os = require('node:os');
var path = require('node:path');
var knexLib = require('knex');
var db = require('@xeplr/db');
var factory = require('..');
var { createFilesStore } = require('../lib/files');
var { createModels } = require('../lib/factoryModel');
var { stampTenant } = require('../lib/tenancy');

var DB = 'xeplr_factory_shared_' + process.pid;
var DATA = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xeplr-factory-shared-')));
process.env.XEPLR_DATA_DIR = DATA;
var admin, knex, skip = null;

class NoteModel extends factory.FactoryModel {}
NoteModel.table = 'notes';
NoteModel.sharedLevels = [1];

var COLS = new Set(['mtId1', 'mtId2', 'isActive']);
var STUDIO = { 'x-studio-id': 's1', 'x-project-id': 'p1' };
var STUDIO2 = { 'x-studio-id': 's2', 'x-project-id': 'p1' };
var CLIENT = { 'x-studio-id': '*', 'x-project-id': 'p1' };

function asRequest(headers, fn) {
  return new Promise(function(resolve, reject) {
    db.mtMiddleware()({ headers: headers, user: { id: 'u1' } }, {}, function() { Promise.resolve().then(fn).then(resolve, reject); });
  });
}

before(async function() {
  db.registerApplication('shared-test');
  db.registerMTs({ l1: { name: 'studioId', header: 'x-studio-id' }, l2: { name: 'projectId', header: 'x-project-id' } });
  admin = knexLib({ client: 'pg', connection: { database: 'postgres' } });
  try { await admin.raw('SELECT 1'); } catch (err) { skip = 'no Postgres available (' + err.message + ')'; return; }
  await admin.raw('DROP DATABASE IF EXISTS ??', [DB]);
  await admin.raw('CREATE DATABASE ??', [DB]);
  knex = knexLib({ client: 'pg', connection: { database: DB } });
  await knex.raw('CREATE TABLE notes (id varchar(25) primary key, body text, "isActive" boolean, "mtId1" varchar(25), "mtId2" varchar(25), "mtId3" varchar(25), "mtId4" varchar(25), "recordCreatedDate" timestamptz, "recordModifiedDate" timestamptz, "recordCreatedBy" varchar(25), "recordModifiedBy" varchar(25))');
  await factory.init({ knex: knex, models: [NoteModel] });
});

after(async function() {
  if (knex) await knex.destroy();
  if (admin) { if (!skip) await admin.raw('DROP DATABASE IF EXISTS ??', [DB]); await admin.destroy(); }
  fs.rmSync(DATA, { recursive: true, force: true });
});

test('stampTenant: a shared level is stored "*", even when the request left it open', async function() {
  var row = await asRequest(CLIENT, function() { return stampTenant({}, COLS, [1]); });
  assert.deepEqual([row.mtId1, row.mtId2], ['*', 'p1']);
  row = await asRequest(STUDIO, function() { return stampTenant({}, COLS, [1]); });
  assert.deepEqual([row.mtId1, row.mtId2], ['*', 'p1']);
  // Not shared: as before — the request's own, and an open level refused.
  row = await asRequest(STUDIO, function() { return stampTenant({}, COLS); });
  assert.deepEqual([row.mtId1, row.mtId2], ['s1', 'p1']);
  await assert.rejects(asRequest(CLIENT, function() { return stampTenant({}, COLS); }), { code: 'TENANT_OPEN_WRITE' });
});

test('a model naming a level that is not one is refused at startup', function() {
  class Bad extends factory.FactoryModel {}
  Bad.table = 'bad';
  Bad.sharedLevels = [0];
  assert.throws(function() { createModels([Bad]); }, /sharedLevels must list tenancy levels/);
});

test('factory.table: one studio writes, another studio and the client read the same rows', async function(t) {
  if (skip) return t.skip(skip);
  await asRequest(STUDIO, function() { return factory.table('notes').insert({ body: 'by studio 1' }); });
  await asRequest(CLIENT, function() { return factory.table('notes').insert({ body: 'by the client' }); });
  var raw = await knex('notes').orderBy('body');
  assert.deepEqual(raw.map(function(r) { return [r.body, r.mtId1, r.mtId2]; }), [['by studio 1', '*', 'p1'], ['by the client', '*', 'p1']]);
  for (var h of [STUDIO, STUDIO2, CLIENT]) {
    var seen = await asRequest(h, function() { return factory.table('notes').select('body').orderBy('body'); });
    assert.deepEqual(seen.map(function(r) { return r.body; }), ['by studio 1', 'by the client'], JSON.stringify(h));
  }
  // Another project sees none of them.
  var other = await asRequest({ 'x-studio-id': 's1', 'x-project-id': 'p2' }, function() { return factory.table('notes').select('id'); });
  assert.equal(other.length, 0);
});

test('files: kept in the shared folder, found from every studio on the project and by the client', async function() {
  var models = createModels([NoteModel]);
  var node = { type: 'file', props: { name: 'file', label: 'File' } };
  var records = { resolve: async function() { return { table: 'notes', fieldsDoc: {}, model: { inputNodes: function() { return [node]; } } }; } };
  var files = createFilesStore(records, { models: models });
  var tmp = path.join(DATA, 'upload.txt');
  fs.writeFileSync(tmp, 'hello');
  var stored = await asRequest(CLIENT, function() { return files.store('note_edit', 'file', { path: tmp, originalname: 'plan.txt', size: 5 }); });
  assert.match(stored.path, /^notes\/.+__plan\.txt$/);
  assert.ok(fs.existsSync(path.join(DATA, 'shared-test', '_all', 'p1', 'screens', stored.path)), 'in <root>/<app>/_all/p1');
  for (var h of [STUDIO, STUDIO2, CLIENT]) {
    var got = await asRequest(h, function() { return files.download(stored.path); });
    assert.equal(fs.readFileSync(got.path, 'utf8'), 'hello');
  }
  await assert.rejects(asRequest({ 'x-studio-id': 's1', 'x-project-id': 'p2' }, function() { return files.download(stored.path); }), /No such file/);
});
