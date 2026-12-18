// A RECORDER'S SIGNED LINK, ready made: uploadLinkFunction against a real
// Postgres and a saved S3 / Google Drive connection (@xeplr/connections),
// through the factory router's POST /factory/upload-link. The S3 link is
// signed locally by @xeplr/actions' s3-upload-link — the keys are made up and
// nothing is sent to S3. The Drive link's action stands in for Google (it
// records what it is asked): nothing is sent to Google. Skipped, out loud,
// when there is no Postgres.

var { test, before, after } = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');
var crypto = require('node:crypto');
var http = require('node:http');
var express = require('express');
var knexLib = require('knex');
var applyMigrations = require('./applyMigrations');

var DB = 'xeplr_factory_upload_link_' + process.pid;
var admin, knex, server, base, model, skip = null;
var factory, db, actions, connections;
var bucketId, otherId, slackId, driveId;
var asked = [];

async function call(method, url, body, company, extra) {
  var res = await fetch(base + url, {
    method: method,
    headers: Object.assign({ 'x-company-id': company || 'c1' }, body ? { 'content-type': 'application/json' } : {}, extra || {}),
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json() };
}

function asC1(fn) { return db.runWithMt({ mtId1: 'c1' }, fn); }

function recorderScreen(id, uploadFrom) {
  var added = model.addControl(model.createScreen({ id: id, name: 'Interview' }), 'recorder', { props: { title: 'Your interview', uploadFrom: uploadFrom } });
  return { doc: added.document, id: added.node.id };
}

async function publish(doc) {
  await call('PUT', '/factory/screens/' + doc.id + '/draft', { document: doc });
  return call('POST', '/factory/screens/' + doc.id + '/publish', null);
}

before(async function() {
  admin = knexLib({ client: 'pg', connection: { database: 'postgres' } });
  try { await admin.raw('SELECT 1'); } catch (err) { skip = 'no Postgres available (' + err.message + ')'; return; }
  await admin.raw('DROP DATABASE IF EXISTS ??', [DB]);
  await admin.raw('CREATE DATABASE ??', [DB]);
  knex = knexLib({ client: 'pg', connection: { database: DB } });
  await applyMigrations(knex);

  process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  db = require('@xeplr/db');
  db.bindModels(knex);
  db.registerMTs({ l1: { name: 'companyId', header: 'x-company-id' } });
  connections = require('@xeplr/connections');
  var connDir = path.dirname(require.resolve('@xeplr/connections/package.json'));
  await knex.raw(fs.readFileSync(path.join(connDir, 'migrations/connections_0001_connection_info.sql'), 'utf8'));
  // A Google Drive (Sign in with Google) connection, as an app adds its type:
  // the fields its login holds, given to the link as they are.
  var DRIVE_TYPE = {
    name: 'test_google_drive', label: 'Google Drive (test)',
    fields: [{ name: 'clientId', label: 'OAuth client ID', required: true }, { name: 'clientSecret', label: 'OAuth client secret', kind: 'secret', required: true },
      { name: 'refreshToken', label: 'Google sign-in', kind: 'secret', required: true }, { name: 'folderName', label: 'Folder name' }],
    toConnection: function(login) { return login; },
    test: function() { return 'Not tried: a stand-in.'; }
  };
  connections.configure({ types: ['s3', 'slack'], add: [DRIVE_TYPE] });

  var KEYS = { accessKeyId: 'AKIAEXAMPLEKEY000001', secretAccessKey: 'made-up-secret-not-a-real-key-000000000' };
  await asC1(async function() {
    bucketId = (await connections.add({ label: 'Interviews bucket', connectionType: 's3', values: Object.assign({ bucket: 'acme-interviews', region: 'ap-south-1', prefix: 'videos' }, KEYS) }, 'u1')).id;
    otherId = (await connections.add({ label: 'Second bucket', connectionType: 's3', values: Object.assign({ bucket: 'acme-other', region: 'eu-west-1' }, KEYS) }, 'u1')).id;
    slackId = (await connections.add({ label: 'Team Slack', connectionType: 'slack', values: { postsWith: 'webhook', webhookUrl: 'https://hooks.slack.com/services/T0/B0/x' } }, 'u1')).id;
    driveId = (await connections.add({ label: 'My Google Drive', connectionType: 'test_google_drive', values: { clientId: '1-made-up.apps.googleusercontent.com', clientSecret: 'made-up-client-secret', refreshToken: 'made-up-refresh-token', folderName: 'Interviews' } }, 'u1')).id;
  });

  model = await import('@xeplr/ui-factory/model');
  factory = require('..');
  actions = require('@xeplr/actions');
  actions.register(factory.uploadLinkFunction({ name: 'interviewLink', connection: bucketId, folder: 'interviews' }));
  // The connection and the name worked out from who asks — as an app picks
  // the bucket the person's own record keeps.
  actions.register(factory.uploadLinkFunction({
    name: 'perPersonLink',
    connection: async function(ctx) { asked.push(ctx.user.id); return ctx.user.id === 'u1' ? otherId : null; },
    fileName: function(ctx) { return 'answer-' + ctx.user.id + '.mp4'; },
    expiresIn: 600
  }));
  actions.register(factory.uploadLinkFunction({ name: 'slackLink', connection: function() { return slackId; } }));
  actions.register(factory.uploadLinkFunction({ name: 'goneLink', connection: 'no-such-connection' }));
  actions.register(factory.uploadLinkFunction({ name: 'driveLink', connection: function() { return driveId; }, folder: 'backend-hiring', fileName: function(ctx) { return 'asha-' + ctx.user.id + '.webm'; } }));
  await factory.init({ knex: knex });

  var app = express();
  app.use(function(req, res, next) { req.user = { id: 'u1' }; db.runWithMt({ mtId1: req.headers['x-company-id'] }, next); });
  app.use(factory.router());
  server = http.createServer(app);
  await new Promise(function(r) { server.listen(0, r); });
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async function() {
  if (server) await new Promise(function(r) { server.close(r); });
  if (knex) await knex.destroy();
  if (admin && !skip) await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [DB]);
  if (admin) await admin.destroy();
});

test('uploadLinkFunction: a function for a recorder\'s uploadFrom, and says what it needs', function() {
  var f = require('..').uploadLinkFunction({ name: 'x', connection: 'abc' });
  assert.equal(f.name, 'x');
  assert.equal(f.event, 'uploadLink', 'what a recorder\'s uploadFrom asks for');
  assert.equal(typeof f.execute, 'function');
  assert.throws(function() { require('..').uploadLinkFunction({ connection: 'abc' }); }, /the function's name/);
  assert.throws(function() { require('..').uploadLinkFunction({ name: 'x' }); }, /which S3 or Google Drive connection/);
});

test('a recorder naming it gets a signed PUT link to the saved bucket, in its folder', async function(t) {
  if (skip) return t.skip(skip);
  var made = recorderScreen('interview_rec', 'interviewLink');
  var res = await publish(made.doc);
  assert.equal(res.status, 200, res.body.message);

  res = await call('POST', '/factory/upload-link/interview_rec', { node: made.id, contentType: 'video/webm;codecs=vp8', bytes: 4096 });
  assert.equal(res.status, 200, res.body.message);
  var link = res.body.dataArray[0];
  assert.equal(link.method, 'PUT');
  assert.equal(link.key, 'videos/interviews/u1.webm', 'the connection\'s folder, then the function\'s, then the caller\'s id');
  var url = new URL(link.url);
  assert.match(url.host, /^acme-interviews\.s3\.ap-south-1\.amazonaws\.com$|^s3\.ap-south-1\.amazonaws\.com$/);
  assert.ok(url.pathname.endsWith('/videos/interviews/u1.webm'), url.pathname);
  assert.equal(url.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256', 'signed');
  assert.ok(url.searchParams.get('X-Amz-Signature'));
  assert.equal(url.searchParams.get('X-Amz-Expires'), '3600', 'an hour by default');
  assert.match(url.searchParams.get('X-Amz-Credential'), /^AKIAEXAMPLEKEY000001\//, 'signed with the saved key');
  assert.ok(!/made-up-secret/.test(JSON.stringify(res.body)), 'the secret never leaves');
  assert.equal(link.headers['content-type'], 'video/webm;codecs=vp8', 'the type the recorder sends');
});

test('the connection and the file name may be worked out per call', async function(t) {
  if (skip) return t.skip(skip);
  var made = recorderScreen('person_rec', 'perPersonLink');
  var res = await publish(made.doc);
  assert.equal(res.status, 200, res.body.message);

  res = await call('POST', '/factory/upload-link/person_rec', { node: made.id, contentType: 'video/mp4' });
  assert.equal(res.status, 200, res.body.message);
  var link = res.body.dataArray[0];
  assert.equal(link.key, 'answer-u1.mp4');
  var url = new URL(link.url);
  assert.ok(url.host.indexOf('eu-west-1') !== -1 && link.url.indexOf('acme-other') !== -1, 'the bucket the callback chose: ' + link.url);
  assert.equal(url.searchParams.get('X-Amz-Expires'), '600');
  assert.deepEqual(asked, ['u1'], 'asked with who is calling');
});

test('no usable link: a missing, unopenable or non-S3 connection is refused, never signed', async function(t) {
  if (skip) return t.skip(skip);
  for (var name of ['slackLink', 'goneLink']) {
    var made = recorderScreen(name.toLowerCase() + '_rec', name);
    var res = await publish(made.doc);
    assert.equal(res.status, 200, res.body.message);
    res = await call('POST', '/factory/upload-link/' + made.doc.id, { node: made.id, contentType: 'video/webm' });
    assert.ok(res.status >= 400, name + ' answered ' + res.status);
    assert.ok(!res.body.dataArray || !res.body.dataArray.length, name + ' gave no link');
  }

  // Another company never reaches c1's bucket: its connection is not found.
  var fn = factory.uploadLinkFunction({ name: 'z', connection: bucketId });
  await assert.rejects(db.runWithMt({ mtId1: 'c2' }, function() { return fn.execute({ user: { id: 'u9' }, query: {} }); }), /could not be opened/);
});

/** Google stands in: drive-upload-link as it is (its inputs), recording what it is asked instead of calling Google. */
async function withDriveStandIn(fn) {
  var real = actions.builtins.driveUploadLink;
  var seen = [];
  actions.builtins.driveUploadLink = Object.assign({}, real, {
    execute: function(ctx) {
      seen.push(ctx.input);
      return { name: ctx.input.name, folder: 'folder-1', method: 'PUT', url: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=abc', headers: { 'content-type': ctx.input.contentType }, bytes: ctx.input.bytes == null ? null : ctx.input.bytes, expiresAt: '2026-12-25T00:00:00.000Z' };
    }
  });
  try { return await fn(seen); } finally { actions.builtins.driveUploadLink = real; }
}

test('a Google Drive connection: the link is drive-upload-link\'s, opened with the asking page\'s origin', async function(t) {
  if (skip) return t.skip(skip);
  assert.ok(actions.builtins.driveUploadLink, 'this @xeplr/actions has drive-upload-link');
  var made = recorderScreen('drive_rec', 'driveLink');
  var res = await publish(made.doc);
  assert.equal(res.status, 200, res.body.message);
  await withDriveStandIn(async function(seen) {
    res = await call('POST', '/factory/upload-link/drive_rec', { node: made.id, contentType: 'video/webm', bytes: 4096 }, 'c1', { origin: 'https://intervw.example.com' });
    assert.equal(res.status, 200, res.body.message);
    var link = res.body.dataArray[0];
    assert.equal(link.method, 'PUT');
    assert.equal(link.url, 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=abc');
    assert.equal(link.key, 'backend-hiring — asha-u1.webm', 'the folder in front of the name; the key is the file\'s name');
    assert.equal(link.headers['content-type'], 'video/webm');
    assert.equal(seen.length, 1);
    var asked = seen[0];
    assert.equal(asked.name, 'backend-hiring — asha-u1.webm');
    assert.equal(asked.contentType, 'video/webm');
    assert.equal(asked.bytes, 4096);
    assert.equal(asked.origin, 'https://intervw.example.com', 'the page that will send');
    assert.equal(asked.connection.clientId, '1-made-up.apps.googleusercontent.com', 'the saved connection, opened here');
    assert.equal(asked.connection.folderName, 'Interviews');
    assert.ok(!/made-up-client-secret|made-up-refresh-token/.test(JSON.stringify(res.body)), 'the sign-in never leaves');

    // No Origin header (or one that is not a web page): none is passed on.
    res = await call('POST', '/factory/upload-link/drive_rec', { node: made.id, contentType: 'video/webm' }, 'c1', { origin: 'null' });
    assert.equal(res.status, 200, res.body.message);
    assert.equal(seen[1].origin, undefined);
    assert.equal(seen[1].bytes, undefined);
  });
});

test('a Google Drive link the action refuses is refused, never answered', async function(t) {
  if (skip) return t.skip(skip);
  var fn = factory.uploadLinkFunction({ name: 'w', connection: function() { return driveId; } });
  var real = actions.builtins.driveUploadLink;
  actions.builtins.driveUploadLink = Object.assign({}, real, { execute: function() { throw new Error('Google refused (403)'); } });
  try {
    await assert.rejects(asC1(function() { return fn.execute({ user: { id: 'u1' }, query: { contentType: 'video/webm', origin: 'https://a.example' } }); }), /Google refused \(403\)/);
  } finally { actions.builtins.driveUploadLink = real; }
});
