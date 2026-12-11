// MESSAGE DESIGNS against a real Postgres, over HTTP through the factory
// router: saving checks with the designer's own rules, each company sees only
// its own, every route checks its catalog row, the channels come from saved
// Slack connections, a test is posted by @xeplr/actions' slack-send (a text
// design's by its notify step, sender slack), and the
// screen functions list and delete. Slack is a local HTTP server answering as
// Slack's Web API and hooks.slack.com do — never Slack.
// Skipped, out loud, when there is no Postgres.

var { test, before, after } = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');
var crypto = require('node:crypto');
var http = require('node:http');
var express = require('express');
var knexLib = require('knex');
var applyMigrations = require('./applyMigrations');

var DB = 'xeplr_factory_designs_' + process.pid;
var admin, knex, server, base, fake, fakeBase, skip = null;
var factory, db, actions, connections;
var seen = [];

var DESIGN = {
  kind: 'xeplr-slack', version: 1, name: 'Shipment update', text: 'Order {{order_id}}: {{status}}',
  blocks: [
    { id: 'b1', type: 'header', props: { text: 'Order {{order_id}}' } },
    { id: 'b2', type: 'text', props: { text: '*{{status}}* by {{courier}}' } }
  ]
};

var ALL_APIS = ['View factory designs', 'Save factory design', 'Send factory design test'];

function fakeSlack() {
  var s = http.createServer(function(req, res) {
    var body = '';
    req.on('data', function(c) { body += c; });
    req.on('end', function() {
      var parsed = null;
      try { parsed = body ? JSON.parse(body) : null; } catch (_) { parsed = body; }
      seen.push({ path: req.url, auth: req.headers.authorization || null, body: parsed });
      if (req.url.indexOf('/services/') === 0) { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url.indexOf('/conversations.list') === 0) {
        return res.end(JSON.stringify({ ok: true, channels: [{ id: 'C111', name: 'shipments', is_private: false }, { id: 'C222', name: 'ops', is_private: true }], response_metadata: { next_cursor: '' } }));
      }
      if (req.url.indexOf('/chat.postMessage') === 0 && parsed.channel === 'CBAD') return res.end(JSON.stringify({ ok: false, error: 'not_in_channel' }));
      if (req.url.indexOf('/chat.postMessage') === 0) return res.end(JSON.stringify({ ok: true, channel: parsed.channel, ts: '1765440000.0001' }));
      res.end(JSON.stringify({ ok: true }));
    });
  });
  return new Promise(function(r) { s.listen(0, '127.0.0.1', function() { r(s); }); });
}

async function call(method, url, body, company, apis) {
  var res = await fetch(base + url, {
    method: method,
    headers: { 'content-type': 'application/json', 'x-company-id': company || 'acme', 'x-apis': (apis || ALL_APIS).join('|') },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json().catch(function() { return null; }) };
}

function asAcme(fn) { return db.runWithMt({ mtId1: 'acme' }, fn); }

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
  actions = require('@xeplr/actions');
  actions.register(actions.builtins.slackSend);
  // What a text design's test runs, as the workflow engine registers it.
  actions.register(actions.builtins.notify);
  actions.register(actions.builtins.notifySlack);
  connections = require('@xeplr/connections');
  var connDir = path.dirname(require.resolve('@xeplr/connections/package.json'));
  await knex.raw(fs.readFileSync(path.join(connDir, 'migrations/connections_0001_connection_info.sql'), 'utf8'));
  connections.configure({ types: ['database', 'slack'] });

  fake = await fakeSlack();
  fakeBase = 'http://127.0.0.1:' + fake.address().port;
  var slackType = require(path.join(connDir, 'lib/types/slack.js'));
  slackType.endpoint.api = fakeBase;
  slackType.endpoint.webhooks = fakeBase;

  factory = require('..');
  await factory.init({ knex: knex });

  var app = express();
  app.use(function(req, res, next) { db.runWithMt({ mtId1: req.headers['x-company-id'] }, next); });
  app.use(function(req, res, next) {
    req.user = { id: 'u1' };
    req.access = { apis: String(req.headers['x-apis'] || '').split('|').filter(Boolean) };
    next();
  });
  app.use('/api', factory.router({
    access: true,
    samples: async function(req, kind) {
      assert.ok(kind === 'slack' || kind === 'text', kind);
      return [{ id: 'r1', label: 'Order 42', payload: { order_id: 42, status: 'Delivered', courier: 'X' } }, { id: 'bad', payload: null }];
    }
  }));
  app.use('/conn', express.json(), connections.router({ requireApi: function() { return function(req, res, next) { next(); }; } }));
  await new Promise(function(r) { server = app.listen(0, '127.0.0.1', r); });
  base = 'http://127.0.0.1:' + server.address().port;
});

after(async function() {
  if (server) server.close();
  if (fake) { fake.closeAllConnections(); fake.close(); }
  if (knex) await knex.destroy();
  if (admin && !skip) await admin.raw('DROP DATABASE IF EXISTS ?? WITH (FORCE)', [DB]);
  if (admin) await admin.destroy();
});

test('a design is saved, read back and changed — checked with the designer\'s own rules', async function(t) {
  if (skip) return t.skip(skip);
  var r = await call('POST', '/api/factory/slack/designs', { document: DESIGN });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.name, 'Shipment update');
  assert.equal(r.body.document.id, r.body.id, 'the document carries its own id');
  global.designId = r.body.id;

  var row = await knex('factory_designs').where({ id: r.body.id }).first();
  assert.equal(row.kind, 'slack');
  assert.equal(row.mtId1, 'acme');
  assert.equal(row.recordCreatedBy, 'u1');

  var changed = await call('PUT', '/api/factory/slack/designs/' + r.body.id, { document: Object.assign({}, DESIGN, { name: 'Shipment news' }) });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.name, 'Shipment news');
  assert.equal((await call('GET', '/api/factory/slack/designs/' + r.body.id)).body.document.name, 'Shipment news');
  assert.deepEqual((await call('GET', '/api/factory/slack/designs?q=news')).body.designs.map(function(d) { return d.name; }), ['Shipment news']);
  var read = await asAcme(function() { return factory.designs().get('slack', r.body.id); });
  assert.equal(read.document.kind, 'xeplr-slack', 'an app reads a design the same way, in its company');
});

test('what the designer would refuse is refused, saying why', async function(t) {
  if (skip) return t.skip(skip);
  var r = await call('POST', '/api/factory/slack/designs', { document: { kind: 'xeplr-email' } });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'SLACK_INVALID');
  r = await call('POST', '/api/factory/slack/designs', { document: Object.assign({}, DESIGN, { blocks: [{ id: 'x', type: 'header', props: { text: '' } }] }) });
  assert.equal(r.status, 400);
  assert.ok(Array.isArray(r.body.errors) && r.body.errors.length, 'each problem, for the designer to mark');
  r = await call('POST', '/api/factory/slack/designs', { document: Object.assign({}, DESIGN, { name: '  ' }) });
  assert.equal(r.status, 400);
  assert.equal(r.body.field, 'name');
});

test('another company never sees, changes or lists it', async function(t) {
  if (skip) return t.skip(skip);
  assert.equal((await call('GET', '/api/factory/slack/designs/' + global.designId, null, 'globex')).status, 404);
  assert.equal((await call('PUT', '/api/factory/slack/designs/' + global.designId, { document: DESIGN }, 'globex')).status, 404);
  assert.deepEqual((await call('GET', '/api/factory/slack/designs', null, 'globex')).body.designs, []);
});

test('each route checks its catalog row', async function(t) {
  if (skip) return t.skip(skip);
  var viewOnly = ['View factory designs'];
  assert.equal((await call('POST', '/api/factory/slack/designs', { document: DESIGN }, 'acme', viewOnly)).status, 403);
  assert.equal((await call('POST', '/api/factory/slack/test', { document: DESIGN }, 'acme', viewOnly)).status, 403);
  assert.equal((await call('GET', '/api/factory/slack/designs', null, 'acme', ['Save factory design'])).status, 403);
  assert.equal((await call('GET', '/api/factory/slack/designs', null, 'acme', viewOnly)).status, 200);
});

test('samples are what the host says senders posted; a sample without data is left out', async function(t) {
  if (skip) return t.skip(skip);
  var r = await call('GET', '/api/factory/slack/calls');
  assert.deepEqual(r.body.samples.map(function(s) { return s.id; }), ['r1']);
});

test('channels: each bot\'s channels and each webhook as one choice, from saved connections', async function(t) {
  if (skip) return t.skip(skip);
  var bot = await call('POST', '/conn', { label: 'Team bot', connectionType: 'slack', values: { postsWith: 'bot', token: 'xoxb-test-1' } });
  assert.equal(bot.status, 200, JSON.stringify(bot.body));
  var hook = await call('POST', '/conn', { label: 'Ops hook', connectionType: 'slack', values: { postsWith: 'webhook', webhookUrl: 'https://hooks.slack.com/services/T1/B1/abc' } });
  assert.equal(hook.status, 200, JSON.stringify(hook.body));
  global.botId = bot.body.id;
  global.hookId = hook.body.id;

  var r = await call('GET', '/api/factory/slack/channels');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  var names = r.body.channels.map(function(c) { return c.connectionLabel + ':' + c.name + ':' + (c.viaWebhook ? 'hook' : c.channelId); }).sort();
  assert.deepEqual(names, ['Ops hook:Ops hook:hook', 'Team bot:ops:C222', 'Team bot:shipments:C111'].sort());
  assert.ok(!JSON.stringify(r.body).includes('xoxb'), 'no token goes out');
});

test('a test is the design filled with the sample and posted by slack-send — by a bot, and by a webhook', async function(t) {
  if (skip) return t.skip(skip);
  seen.length = 0;
  var r = await call('POST', '/api/factory/slack/test', { document: DESIGN, payload: { order_id: 42, status: 'Delivered', courier: 'BlueDart' }, connectionId: global.botId, channelId: 'C111' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { ok: true, channel: 'C111', ts: '1765440000.0001' });
  var posted = seen.filter(function(s) { return s.path === '/chat.postMessage'; });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].auth, 'Bearer xoxb-test-1');
  assert.equal(posted[0].body.text, 'Order 42: Delivered');

  seen.length = 0;
  r = await call('POST', '/api/factory/slack/test', { document: DESIGN, payload: { order_id: 7, status: 'RTO', courier: 'X' }, connectionId: global.hookId });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(seen[0].path, '/services/T1/B1/abc');
  assert.equal(seen[0].body.text, 'Order 7: RTO');
});

test('a test refuses plainly: no target, a gone connection, another company\'s connection, a broken design', async function(t) {
  if (skip) return t.skip(skip);
  seen.length = 0;
  var r = await call('POST', '/api/factory/slack/test', { document: DESIGN, payload: {} });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'CHANNEL_MISSING');
  r = await call('POST', '/api/factory/slack/test', { document: DESIGN, payload: {}, connectionId: 'nope' });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'CONNECTION_NOT_FOUND');
  r = await call('POST', '/api/factory/slack/test', { document: DESIGN, payload: {}, connectionId: global.botId, channelId: 'C111' }, 'globex');
  assert.equal(r.status, 400);
  r = await call('POST', '/api/factory/slack/test', { document: { kind: 'nope' }, payload: {}, connectionId: global.botId, channelId: 'C111' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/factory/slack/test', { document: DESIGN, payload: {}, connectionId: global.botId });
  assert.equal(r.status, 400, 'a bot with no channel is a question, not Slack failing');
  assert.equal(r.body.code, 'CHANNEL_MISSING');
  assert.equal(seen.filter(function(s) { return s.path === '/chat.postMessage' || s.path.indexOf('/services/') === 0; }).length, 0, 'nothing was posted');
});

test('Slack saying no is told as Slack saying no (502), in plain words', async function(t) {
  if (skip) return t.skip(skip);
  var r = await call('POST', '/api/factory/slack/test', { document: DESIGN, payload: {}, connectionId: global.botId, channelId: 'CBAD' });
  assert.equal(r.status, 502);
  assert.match(r.body.message, /not in that channel/);
});

var TEXT = { kind: 'xeplr-text', version: 1, name: 'Shipment line', text: 'Order {{order_id}} is {{status|upper}} for {{who}}' };

test('text designs: their own routes and kind, saved with the text designer\'s rules', async function(t) {
  if (skip) return t.skip(skip);
  var r = await call('POST', '/api/factory/text/designs', { document: TEXT });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.document.kind, 'xeplr-text');
  assert.equal(r.body.document.id, r.body.id, 'the saved document carries its id');
  global.textId = r.body.id;
  assert.deepEqual((await call('GET', '/api/factory/text/designs')).body.designs.map(function(d) { return d.name; }), ['Shipment line']);
  assert.ok(!(await call('GET', '/api/factory/slack/designs')).body.designs.some(function(d) { return d.id === global.textId; }), 'a text design is not a Slack design');
  assert.equal((await call('GET', '/api/factory/slack/designs/' + global.textId)).status, 404);
  r = await call('POST', '/api/factory/text/designs', { document: DESIGN });
  assert.equal(r.status, 400, 'a Slack design is not saved as text');
  assert.equal(r.body.code, 'TEXT_INVALID');
  r = await call('POST', '/api/factory/text/designs', { document: Object.assign({}, TEXT, { text: '{{x|euro}}' }) });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /euro/);
  r = await call('POST', '/api/factory/text/designs', { document: TEXT }, 'acme', ['View factory designs']);
  assert.equal(r.status, 403, 'saving asks for its own catalog row');
  assert.equal((await call('GET', '/api/factory/text/designs/' + global.textId, null, 'globex')).status, 404, 'another company sees nothing');
  assert.equal((await call('GET', '/api/factory/text/calls')).body.samples.length, 1);
});

test('a text design\'s test is posted by the notify step\'s slack sender — the words filled and escaped', async function(t) {
  if (skip) return t.skip(skip);
  seen.length = 0;
  var r = await call('POST', '/api/factory/text/test', { document: TEXT, payload: { order_id: 42, status: 'delivered', who: '<!channel>' }, connectionId: global.botId, channelId: 'C111' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { ok: true, channel: 'C111', ts: '1765440000.0001' });
  var posted = seen.filter(function(s) { return s.path === '/chat.postMessage'; });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].body.text, 'Order 42 is DELIVERED for &lt;!channel&gt;');
  seen.length = 0;
  r = await call('POST', '/api/factory/text/test', { document: TEXT, payload: { order_id: 7 }, connectionId: global.hookId });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(seen[0].path, '/services/T1/B1/abc');
  r = await call('POST', '/api/factory/text/test', { document: TEXT, payload: {}, connectionId: global.botId });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'CHANNEL_MISSING');
  r = await call('POST', '/api/factory/text/test', { document: TEXT, payload: {}, connectionId: global.botId, channelId: 'CBAD' });
  assert.equal(r.status, 502);
  assert.match(r.body.message, /not in that channel/);
});

test('screen functions for text designs: their words in a few', async function(t) {
  if (skip) return t.skip(skip);
  var fns = factory.designFunctions({ kind: 'text', list: 'textDesigns' });
  var rows = (await asAcme(function() { return fns[0].execute({ query: {} }); })).rows;
  assert.deepEqual(rows.map(function(r) { return [r.name, r.blocksText, r.usedByText]; }), [['Shipment line', 'Order {{order_id}} is {{status|upper}} for {{who}}', 'Not used yet']]);
});

test('screen functions: the list says what uses each; delete is refused while something does', async function(t) {
  if (skip) return t.skip(skip);
  var used = {};
  used[global.designId] = ['Shipping'];
  var fns = factory.designFunctions({ kind: 'slack', list: 'slackDesigns', remove: 'removeSlackDesign', usedBy: async function(id) { return used[id] || []; } });
  assert.deepEqual(fns.map(function(f) { return f.name + ':' + f.event; }), ['slackDesigns:listRows', 'removeSlackDesign:button']);

  var rows = (await asAcme(function() { return fns[0].execute({ query: {} }); })).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].usedByText, 'Shipping');
  assert.equal(rows[0].blocksText, '2 blocks');
  var one = (await asAcme(function() { return fns[0].execute({ query: { row: global.designId } }); })).rows;
  assert.equal(one.length, 1);

  function system(id) { return { id: id, reject: function(m) { var e = new Error(m); e.status = 409; throw e; } }; }
  await assert.rejects(asAcme(function() { return fns[1].execute({ system: system(global.designId) }); }), /In use by Shipping\. Choose another design there first/);
  used = {};
  assert.deepEqual(await asAcme(function() { return fns[1].execute({ system: system(global.designId) }); }), { message: 'Deleted' });
  assert.equal((await call('GET', '/api/factory/slack/designs/' + global.designId)).status, 404);
  var row = await knex('factory_designs').where({ id: global.designId }).first();
  assert.equal(row.isActive, false, 'turned off; the row stays');
});
