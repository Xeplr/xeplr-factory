// The app's functions a screen's CONTROLS name — a list's rows, a cell's hover
// box, a button's press — against a real Postgres, through the routes.

var { test, before, after } = require('node:test');
var assert = require('node:assert/strict');
var http = require('node:http');
var express = require('express');
var knexLib = require('knex');
var actions = require('@xeplr/actions');
var { registerMTs, runWithMt } = require('@xeplr/db');
var factory = require('..');
var applyMigrations = require('./applyMigrations');

var DB = 'xeplr_factory_functions_' + process.pid;
var admin, knex, server, base, model, skip = null;
var seen = [];

async function call(method, url, body, company) {
  var res = await fetch(base + url, {
    method: method,
    headers: Object.assign({ 'x-company-id': company || 'c1' }, body ? { 'content-type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json() };
}

var STATUSES = [{ value: 'ordered', label: 'Ordered' }, { value: 'packed', label: 'Packed' }, { value: 'shipped', label: 'Shipped' }];

function registerAll() {
  actions.clear();
  // A list's rows: this company's orders, searched and filtered, with counts.
  actions.register({
    name: 'orderList', event: 'listRows', description: 'Orders, most urgent first',
    execute: async function(ctx) {
      seen.push(['orderList', ctx.query.q, ctx.query.filter, ctx.user && ctx.user.id]);
      if (ctx.query.kpi || ctx.query.from || ctx.query.to) seen.push(['dashboard', ctx.query.kpi, ctx.query.from, ctx.query.to]);
      var all = await ctx.db('orders').select('id', 'name', 'customStatus').orderBy('name');
      var shown = all.filter(function(o) { return !ctx.query.q || o.name.indexOf(ctx.query.q) !== -1; });
      var counts = { all: shown.length, packed: shown.filter(function(o) { return o.customStatus === 'packed'; }).length };
      var rows = ctx.query.filter === 'packed' ? shown.filter(function(o) { return o.customStatus === 'packed'; }) : shown;
      if (ctx.query.kpi === 'packed') rows = rows.filter(function(o) { return o.customStatus === 'packed'; });
      return { rows: rows.map(function(o) { return { id: o.id, orderNumber: '#' + o.name, customStatus: o.customStatus }; }), counts: counts, kpis: { packed: counts.packed, total: counts.all } };
    }
  });
  // A list with a dropdown: the year chosen, and the years it offers.
  actions.register({
    name: 'yearList', event: 'listRows',
    execute: function(ctx) {
      seen.push(['yearList', ctx.query.pick]);
      var year = ['2026', '2027'].indexOf(ctx.query.pick) !== -1 ? ctx.query.pick : '2026';
      return { rows: [{ id: year, orderNumber: 'Holidays ' + year }], pick: { options: [{ key: 2026 }, { key: '2027', label: 'Next year' }, { key: '' }, { key: '2027' }], value: year } };
    }
  });
  // A list's Download: what it was asked for, and the sheet it writes.
  actions.register({
    name: 'paySheet', event: 'listDownload',
    execute: function(ctx) {
      seen.push(['paySheet', ctx.query.pick, ctx.query.q]);
      return { filename: 'Pay: ' + (ctx.query.pick || 'now'), title: 'Salary sheet', columns: [{ header: 'Person' }, { header: 'Paid days', kind: 'number' }, { header: 'Monthly salary', kind: 'number' }, { header: 'Amount', kind: 'number', numFmt: '#,##0.00' }],
        rows: [{ values: ['Asha', 28.5, null, { formula: 'C{row}/30*B{row}' }] }, { values: ['Total', null, null, { formula: 'SUM(D{first}:D{prev})' }], kind: 'total' }] };
    }
  });
  // A list with two dropdowns: the year and the person, each with its options.
  actions.register({
    name: 'leaveList', event: 'listRows',
    execute: function(ctx) {
      seen.push(['leaveList', Object.assign({}, ctx.query.pick)]);
      var year = ctx.query.pick.year || '2026';
      return { rows: [{ id: year, orderNumber: 'Leave ' + year + ' ' + (ctx.query.pick.person || 'me') }],
        pick: { year: { options: [{ key: '2026' }, { key: '2027' }], value: year }, person: { options: [], value: '' } } };
    }
  });
  actions.register({
    name: 'orderActivity', event: 'rowDetails',
    execute: function(ctx) { return [{ text: 'Status set for ' + ctx.id, sub: ctx.column.label }]; }
  });
  actions.register({
    name: 'setOrderStatus', event: 'button', description: 'Sets the order status',
    inputSchema: [{ name: 'status', type: 'string', required: true, options: STATUSES }, { name: 'note', type: 'string' },
      { name: 'lengthIn', type: 'number' }, { name: 'weightKg', type: 'number' }],
    execute: async function(arg) {
      var s = arg.system;
      if (arg.input.lengthIn !== undefined) seen.push(['size', arg.input.lengthIn, arg.input.weightKg, arg.input.status]);
      seen.push(['setOrderStatus', arg.input.status, arg.input.note || null, s.record.name, s.user.id]);
      if (arg.input.note === 'refuse') s.reject('Not today', { field: 'note' });
      await s.db('orders').where('id', s.id).update({ customStatus: arg.input.status });
      return { message: 'Order ' + s.record.name + ' is now ' + arg.input.status };
    }
  });
  actions.register({ name: 'tellHR', event: 'afterSave', execute: function() {} });
  // A button on a list without a table: it gets the row the list's function gives.
  actions.register({
    name: 'rowNudge', event: 'button', description: 'Nudges a row of a list without a table',
    execute: async function(arg) {
      var s = arg.system;
      seen.push(['rowNudge', s.record.orderNumber, s.id]);
      return { message: 'Nudged ' + s.record.orderNumber };
    }
  });
  // A choice whose options a function works out: the caller's company and
  // who asked reach it; one answer is cleaned up.
  actions.register({
    name: 'templateChoices', event: 'fieldOptions', description: 'Email templates of this company',
    execute: function(ctx) {
      seen.push(['templateChoices', ctx.field, ctx.tenant && ctx.tenant.mtId1, ctx.user && ctx.user.id]);
      return [{ name: 'Interview invitation' }, { id: 'campus', name: 'Campus invite', secret: 'x' }, { id: 'campus' }, null];
    }
  });
  // A choice that depends on other fields (dependsOn): a database's tables for
  // the connection chosen above. It is given only those fields' values, and a
  // signal aborted when the caller leaves — 'slow' waits for it.
  actions.register({
    name: 'tableChoices', event: 'fieldOptions', description: 'The tables of the connection chosen',
    execute: function(ctx) {
      seen.push(['tableChoices', ctx.values, Boolean(ctx.signal)]);
      if (ctx.values.connectionInfoId === 'slow') {
        return new Promise(function(resolve) {
          ctx.signal.addEventListener('abort', function() { seen.push(['tableChoices stopped']); resolve([]); });
        });
      }
      return ctx.values.connectionInfoId ? [ctx.values.connectionInfoId + '.shipments'] : [];
    }
  });
  // A button that asks for rows — the packets an order went out in — and the
  // rows it starts from (what was given last time).
  actions.register({
    name: 'setPackets', event: 'button', description: 'The packets an order went out in',
    inputSchema: [{ name: 'parcels', type: 'array', required: true }],
    execute: function(arg) { seen.push(['setPackets', arg.input.parcels, arg.system.record.name]); return { message: arg.input.parcels.length + ' packets' }; }
  });
  actions.register({
    name: 'orderPackets', event: 'buttonOptions', description: 'The packets given last time',
    execute: function(ctx) { return [{ lengthCm: 30, weightKg: 1.2 }, { lengthCm: 20, weightKg: 0.6, junk: 'x' }]; }
  });
  // A list on a screen about one record: that record's rows.
  actions.register({
    name: 'orderTasks', event: 'listRows', description: 'An order\'s tasks',
    execute: function(ctx) { return ctx.record ? [{ id: 't1', title: 'Pack ' + ctx.record.name }] : []; }
  });
  // A record's details: two sections, one with a row that says nothing and a
  // link that is a script (both dropped), one empty section; "More" the rest.
  actions.register({
    name: 'orderDetails', event: 'recordDetails', description: 'What is known about an order',
    execute: function(ctx) {
      seen.push(['orderDetails', ctx.record.name, ctx.query.more]);
      if (ctx.query.more) return { sections: [{ title: 'More', rows: [{ label: 'Age', text: '3 days' }] }] };
      return { more: true, sections: [
        { title: 'Order', rows: [{ label: 'Name', text: ctx.record.name }, { label: 'Status', text: ctx.record.customStatus, tone: 'success' }, { label: 'Note', text: '' }] },
        { title: 'Contact', rows: [{ label: 'Phone', text: '+91 98', href: 'tel:+9198' }, { label: 'Site', text: 'evil', href: 'javascript:alert(1)' }] },
        { title: 'Nothing', rows: [] }
      ] };
    }
  });
  // A record's feed: its comments, then its status as an event — and two
  // entries a renderer cannot use (no id; nothing to show), dropped.
  actions.register({
    name: 'orderFeed', event: 'feedEntries', description: 'An order\'s comments and history',
    execute: async function(ctx) {
      seen.push(['orderFeed', ctx.id, ctx.record.name, ctx.node.id, ctx.user && ctx.user.id]);
      var comments = await ctx.db('order_comments').where('orderId', ctx.id).select('id', 'body');
      return comments.map(function(c) {
        var e = { id: 'c' + c.id, kind: 'comment', text: c.body, author: { name: 'Riya', badge: 'Packing' }, at: 'Today' };
        // A comment offers "Notify team" unless it says it is quiet.
        if (/quiet/.test(c.body)) return e;
        return Object.assign(e, { buttons: ['notify'] });
      })
        .concat([{ id: 'status', kind: 'event', text: 'Status: ' + ctx.record.customStatus }, { text: 'no id' }, { id: 'empty', text: '' }]);
    }
  });
  // A feed entry's button: told the record and the comment it was pressed on.
  actions.register({
    name: 'notifyComment', event: 'button', description: 'Tells a team about a comment',
    inputSchema: [{ name: 'team', type: 'string', required: true }],
    execute: function(ctx) {
      seen.push(['notifyComment', ctx.input.team, ctx.system.id, ctx.system.entry && ctx.system.entry.id, ctx.system.entry && ctx.system.entry.text]);
      return { message: 'Told ' + ctx.input.team + ' about “' + ctx.system.entry.text + '”' };
    }
  });
  // A recorder's signed link: the video's type and size reach it; it answers
  // a link with some things the browser must not get (cleaned before it leaves).
  actions.register({
    name: 'interviewUploadLink', event: 'uploadLink', description: 'Where the interview video goes',
    execute: function(ctx) {
      seen.push(['interviewUploadLink', ctx.query.contentType, ctx.query.bytes, ctx.node.id, ctx.user && ctx.user.id]);
      return { url: 'https://bucket.s3.amazonaws.com/iv/u1.webm?X-Amz-Signature=x', method: 'PUT', headers: { 'content-type': 'video/webm', nested: { no: 1 } }, key: 'iv/u1.webm', bucket: 'secret-ish' };
    }
  });
  actions.register({ name: 'noLink', event: 'uploadLink', execute: function() { return { url: 'javascript:alert(1)' }; } });
  // An autocomplete's suggestions: what was typed reaches it; it answers a
  // few good ones and some it should not (cleaned before they leave).
  actions.register({
    name: 'productSuggestions', event: 'suggest', description: 'Products from the shop',
    execute: function(ctx) {
      seen.push(['productSuggestions', ctx.query.q, ctx.node.id, ctx.user && ctx.user.id]);
      return [
        { value: 'Silver Gallop Horse', sub: 'GA-HR-01', image: 'https://cdn.test/horse.jpg', fill: { sku: 'GA-HR-01', nested: { no: 1 } } },
        { value: '' },
        { value: 'Brass Vase ' + ctx.query.q }
      ];
    }
  });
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
  registerAll();
  await factory.init({ knex: knex });

  var app = express();
  app.use(function(req, res, next) { req.user = { id: 'u1' }; runWithMt({ mtId1: req.headers['x-company-id'] }, next); });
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

/** Draft + publish, for both companies (a screen is each company's own); answering the first. */
async function publish(doc) {
  var first;
  for (var company of ['c1', 'c2']) {
    await call('PUT', '/factory/screens/' + doc.id + '/draft', { document: doc }, company);
    var res = await call('POST', '/factory/screens/' + doc.id + '/publish', null, company);
    if (!first) first = res;
  }
  return first;
}

function withNode(doc, type, props) {
  var added = model.addControl(doc, type, { props: props });
  return { doc: added.document, id: added.node.id };
}

var PACKED = { id: 'packed', label: 'Packed', action: 'setOrderStatus', params: { status: 'packed' }, ask: { note: 'Reason (optional)' },
  disabledWhen: [{ field: 'customStatus', op: 'eq', value: 'packed' }] };
var SHIPPED = { id: 'shipped', label: 'Shipped', action: 'setOrderStatus', params: { status: 'shipped' },
  when: [{ field: 'customStatus', op: 'eq', value: 'packed' }] };

test('functions named by controls', async function(t) {
  if (skip) { t.skip(skip); return; }
  var order = model.screensFromSpec({ entity: 'order', fields: [{ label: 'Name', required: true }, { label: 'Custom status' }] });
  var ids = {};
  var board, listId;

  await t.test('the order form publishes, and has records in two companies', async function() {
    for (var doc of [order.edit, order.list]) {
      var res = await publish(doc);
      assert.equal(res.status, 200, doc.id + ': ' + res.body.message);
    }
    for (var o of [['GA1', 'ordered', 'c1'], ['GA2', 'packed', 'c1'], ['GB1', 'ordered', 'c2']]) {
      var saved = await call('POST', '/factory/records/order_edit/save', { values: { name: o[0], customStatus: o[1] } }, o[2]);
      assert.equal(saved.status, 200, saved.body.message);
      ids[o[0]] = saved.body.dataArray[0].id;
    }
  });

  await t.test('a list fed by a function nobody registered is refused at publish, saying where', async function() {
    var made = withNode(model.createScreen({ id: 'orders_board', name: 'Orders' }), 'list', {
      rowsFrom: 'noSuchList', actions: [], filters: [{ key: 'all', label: 'All' }, { key: 'packed', label: 'Packed' }],
      search: { placeholder: 'Search' },
      columns: [{ field: 'orderNumber', label: 'Order' }, { field: 'customStatus', label: 'Activity', display: 'activity', details: 'orderActivity' }]
    });
    var res = await publish(made.doc);
    assert.equal(res.status, 422);
    assert.match(res.body.message, /nodes\[0\]\.props\.rowsFrom: "noSuchList" is not a registered function/);
    board = Object.assign({}, made.doc, { nodes: made.doc.nodes.map(function(n) { return Object.assign({}, n, { props: Object.assign({}, n.props, { rowsFrom: 'orderList' }) }); }) });
    listId = made.id;
    res = await publish(board);
    assert.equal(res.status, 200, res.body.message);
  });

  await t.test('GET /factory/rows: the function\'s rows and counts, this company only', async function() {
    var res = await call('GET', '/factory/rows/orders_board');
    assert.equal(res.status, 200, res.body.message);
    var out = res.body.dataArray[0];
    assert.deepEqual(out.rows.map(function(r) { return r.orderNumber; }), ['#GA1', '#GA2']);
    assert.deepEqual(out.counts, { all: 2, packed: 1 });
    assert.equal(out.filter, 'all', 'no chip asked for: the first');
    assert.deepEqual(seen.pop(), ['orderList', '', 'all', 'u1']);
    var other = await call('GET', '/factory/rows/orders_board', null, 'c2');
    assert.deepEqual(other.body.dataArray[0].rows.map(function(r) { return r.orderNumber; }), ['#GB1']);
  });

  await t.test('...the search and the chip reach the function', async function() {
    var res = await call('GET', '/factory/rows/orders_board?node=' + listId + '&q=GA&filter=packed');
    assert.deepEqual(res.body.dataArray[0].rows.map(function(r) { return r.orderNumber; }), ['#GA2']);
    assert.deepEqual(seen.pop(), ['orderList', 'GA', 'packed', 'u1']);
  });

  await t.test('...a chip the list does not have is the first chip, not an error', async function() {
    var res = await call('GET', '/factory/rows/orders_board?filter=deleted');
    assert.equal(res.body.dataArray[0].filter, 'all');
  });

  await t.test('...a list that is not fed by a function is not asked', async function() {
    var res = await call('GET', '/factory/rows/order_list');
    assert.equal(res.status, 404);
    assert.match(res.body.message, /no list whose rows come from a function/);
  });

  await t.test('a button on a list without a table acts on the row its function gives now', async function() {
    var made = withNode(model.createScreen({ id: 'orders_rows', name: 'Order rows' }), 'list', {
      rowsFrom: 'orderList', actions: [], columns: [{ field: 'orderNumber', label: 'Order' }],
      rowMenu: [{ id: 'nudge', label: 'Nudge', action: 'run', run: 'rowNudge', when: [{ field: 'customStatus', op: 'neq', value: 'packed' }] }]
    });
    var res = await publish(made.doc);
    assert.equal(res.status, 200, res.body.message);
    res = await call('POST', '/factory/buttons/orders_rows/nudge', { id: ids.GA1 });
    assert.equal(res.status, 200, res.body.message);
    assert.equal(res.body.dataArray[0].message, 'Nudged #GA1');
    assert.deepEqual(seen.pop(), ['rowNudge', '#GA1', ids.GA1]);
    res = await call('POST', '/factory/buttons/orders_rows/nudge', { id: ids.GA2 });
    assert.equal(res.status, 409, 'the row decides: GA2 is packed, so Nudge does not apply');
    res = await call('POST', '/factory/buttons/orders_rows/nudge', { id: ids.GA1 }, 'c2');
    assert.equal(res.status, 404, 'a row the function does not give this company is not found');
    assert.match(res.body.message, /not on "orders_rows" now/);
    res = await call('POST', '/factory/buttons/orders_rows/nudge', { id: ids.GA1, files: ['x.pdf'] });
    assert.equal(res.status, 400);
    var other = withNode(model.createScreen({ id: 'no_rows', name: 'No rows' }), 'buttons', { buttons: [{ id: 'nudge', label: 'Nudge', action: 'rowNudge' }] });
    res = await publish(other.doc);
    assert.equal(res.status, 200, res.body.message);
    res = await call('POST', '/factory/buttons/no_rows/nudge', { id: ids.GA1 });
    assert.equal(res.status, 409, 'buttons that are not on a function-fed list still need a table');
  });

  await t.test('GET /factory/rows/:key/details: the column\'s hover box for one row', async function() {
    var res = await call('GET', '/factory/rows/orders_board/details?column=customStatus&id=' + ids.GA1);
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(res.body.dataArray, [{ text: 'Status set for ' + ids.GA1, sub: 'Activity' }]);
    var none = await call('GET', '/factory/rows/orders_board/details?column=orderNumber&id=' + ids.GA1);
    assert.equal(none.status, 404, 'a column with no hover box');
  });

  await t.test('an autocomplete: refused at publish without a registered "suggest" function; then GET /factory/suggest answers', async function() {
    var made = withNode(model.createScreen({ id: 'item_edit', name: 'Item', source: 'items' }), 'autocomplete', { name: 'name', label: 'Product', suggestFrom: 'orderList' });
    var res = await publish(made.doc);
    assert.equal(res.status, 422);
    assert.match(res.body.message, /props\.suggestFrom: "orderList" is written for "listRows", not "suggest"/);
    var good = Object.assign({}, made.doc, { nodes: [Object.assign({}, made.doc.nodes[0], { props: Object.assign({}, made.doc.nodes[0].props, { suggestFrom: 'productSuggestions' }) })] });
    res = await publish(good);
    assert.equal(res.status, 200, res.body.message);

    res = await call('GET', '/factory/suggest/item_edit?node=' + made.id + '&q=' + encodeURIComponent('  hor '));
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(res.body.dataArray, [
      { value: 'Silver Gallop Horse', label: 'Silver Gallop Horse', sub: 'GA-HR-01', image: 'https://cdn.test/horse.jpg', fill: { sku: 'GA-HR-01' } },
      { value: 'Brass Vase hor', label: 'Brass Vase hor' }
    ], 'cleaned: no value dropped, fill kept to plain values');
    assert.deepEqual(seen.pop(), ['productSuggestions', 'hor', made.id, 'u1'], 'the text trimmed, the field, who asked');

    res = await call('GET', '/factory/suggest/item_edit?node=' + made.id + '&q=h');
    assert.deepEqual(res.body.dataArray, [], 'fewer letters than it asks after: not asked');
    assert.notEqual((seen[seen.length - 1] || [])[1], 'h');
    res = await call('GET', '/factory/suggest/item_edit?node=nope&q=hor');
    assert.equal(res.status, 404);
    assert.match(res.body.message, /no autocomplete field "nope"/);
    res = await call('GET', '/factory/suggest/no_such_screen?node=' + made.id + '&q=hor');
    assert.equal(res.status, 404);
  });

  await t.test('a recorder\'s uploadFrom: refused at publish unless an "uploadLink" function; then POST /factory/upload-link answers a clean link', async function() {
    var made = withNode(model.createScreen({ id: 'interview_rec', name: 'Interview' }), 'recorder', { title: 'Your interview', uploadFrom: 'orderList' });
    var res = await publish(made.doc);
    assert.equal(res.status, 422);
    assert.match(res.body.message, /props\.uploadFrom: "orderList" is written for "listRows", not "uploadLink"/);
    var good = Object.assign({}, made.doc, { nodes: [Object.assign({}, made.doc.nodes[0], { props: Object.assign({}, made.doc.nodes[0].props, { uploadFrom: 'interviewUploadLink' }) })] });
    res = await publish(good);
    assert.equal(res.status, 200, res.body.message);

    res = await call('POST', '/factory/upload-link/interview_rec', { node: made.id, contentType: '  video/webm;codecs=vp8 ', bytes: 327 });
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(res.body.dataArray, [{ url: 'https://bucket.s3.amazonaws.com/iv/u1.webm?X-Amz-Signature=x', method: 'PUT', headers: { 'content-type': 'video/webm' }, key: 'iv/u1.webm' }], 'only url, method, plain headers and key leave');
    assert.deepEqual(seen.pop(), ['interviewUploadLink', 'video/webm;codecs=vp8', 327, made.id, 'u1'], 'the type trimmed, the size, the recorder, who asked');

    res = await call('POST', '/factory/upload-link/interview_rec', { contentType: 'video/webm', bytes: 'lots' });
    assert.equal(res.status, 200, 'the screen\'s only recorder when none is named');
    assert.equal(seen.pop()[2], null, 'a size that is not a whole number reaches it as null');

    res = await call('POST', '/factory/upload-link/interview_rec', { node: 'nope' });
    assert.equal(res.status, 404);
    assert.match(res.body.message, /no recorder "nope"/);
    res = await call('POST', '/factory/upload-link/no_such_screen', { node: made.id });
    assert.equal(res.status, 404);

    var plain = withNode(model.createScreen({ id: 'plain_rec', name: 'Plain' }), 'recorder', { title: 'No upload' });
    res = await publish(plain.doc);
    assert.equal(res.status, 200, res.body.message);
    res = await call('POST', '/factory/upload-link/plain_rec', { node: plain.id });
    assert.equal(res.status, 404, 'a recorder with no uploadFrom has no link');

    var bad = withNode(model.createScreen({ id: 'bad_rec', name: 'Bad' }), 'recorder', { uploadFrom: 'noLink' });
    res = await publish(bad.doc);
    assert.equal(res.status, 200, res.body.message);
    res = await call('POST', '/factory/upload-link/bad_rec', { node: bad.id });
    assert.equal(res.status, 502);
    assert.match(res.body.message, /"noLink" answered no link/);
  });

  await t.test('a choice from a function: refused at publish unregistered; then GET /factory/fields answers, by screen and field only', async function() {
    var made = withNode(model.createScreen({ id: 'invite_edit', name: 'Invite', source: 'invites' }), 'dropdown', { name: 'invitationEmail', label: 'Invitation email', data: { source: 'function', function: 'orderList' } });
    var res = await publish(made.doc);
    assert.equal(res.status, 422, 'a function written for another event');
    assert.match(res.body.message, /"orderList" is written for "listRows", not "fieldOptions"/);
    var good = Object.assign({}, made.doc, { nodes: [Object.assign({}, made.doc.nodes[0], { props: Object.assign({}, made.doc.nodes[0].props, { data: { source: 'function', function: 'templateChoices' } }) })] });
    res = await publish(good);
    assert.equal(res.status, 200, res.body.message);
    var cols = await knex('information_schema.columns').where({ table_name: 'invites', column_name: 'invitationEmail' }).first('data_type', 'character_maximum_length');
    assert.deepEqual([cols.data_type, Number(cols.character_maximum_length)], ['character varying', 200], 'a text column, room for a name');

    res = await call('GET', '/factory/fields/invite_edit/invitationEmail/options', null, 'c2');
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(res.body.dataArray, [{ id: 'Interview invitation', name: 'Interview invitation' }, { id: 'campus', name: 'Campus invite' }], 'cleaned: a name is its id, repeats and extras dropped');
    assert.deepEqual(seen.pop(), ['templateChoices', 'invitationEmail', 'c2', 'u1'], 'the field, the caller\'s company, who asked');

    res = await call('GET', '/factory/fields/invite_edit/nope/options');
    assert.equal(res.status, 404, 'no such field');
    res = await call('GET', '/factory/fields/no_such_screen/invitationEmail/options');
    assert.equal(res.status, 404, 'no such screen');
  });

  await t.test('a text field\'s {{values}} (insertValues) come from a fieldOptions function, given what it depends on', async function() {
    var doc = model.createScreen({ id: 'column_words', name: 'Column', source: 'column_words' });
    var conn = withNode(doc, 'text', { name: 'connectionInfoId', label: 'Connection' });
    var made = withNode(conn.doc, 'text', { name: 'value', label: 'Value', insertValues: { function: 'tableChoices', dependsOn: ['connectionInfoId'] } });
    var res = await publish(made.doc);
    assert.equal(res.status, 200, res.body.message);
    res = await call('GET', '/factory/fields/column_words/value/options?values=' + encodeURIComponent(JSON.stringify({ connectionInfoId: 'c4', other: 1 })));
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(res.body.dataArray, [{ id: 'c4.shipments', name: 'c4.shipments' }]);
    assert.deepEqual(seen.pop(), ['tableChoices', { connectionInfoId: 'c4' }, true], 'only the field it depends on, and a signal');
    res = await call('GET', '/factory/fields/column_words/connectionInfoId/options');
    assert.equal(res.status, 404, 'a plain text field has none');
    var unknown = withNode(doc, 'text', { name: 'v2', label: 'V', insertValues: { function: 'nobodyWroteThis' } });
    res = await publish(Object.assign({}, unknown.doc, { id: 'column_words_2', source: 'column_words_2' }));
    assert.notEqual(res.status, 200, 'a function nobody registered is refused at publish');
  });

  await t.test('a choice that depends on other fields: given only their values, stopped when the caller leaves', async function() {
    var doc = model.createScreen({ id: 'pick_table', name: 'Pick a table', source: 'picks' });
    var conn = withNode(doc, 'text', { name: 'connectionInfoId', label: 'Connection' });
    var note = withNode(conn.doc, 'text', { name: 'note', label: 'Note' });
    var made = withNode(note.doc, 'dropdown', { name: 'tableName', label: 'Table', data: { source: 'function', function: 'tableChoices', dependsOn: ['connectionInfoId'] } });
    var res = await publish(made.doc);
    assert.equal(res.status, 200, res.body.message);

    var sent = encodeURIComponent(JSON.stringify({ connectionInfoId: 'c9', note: 'not for the function', other: 1 }));
    res = await call('GET', '/factory/fields/pick_table/tableName/options?values=' + sent);
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(res.body.dataArray, [{ id: 'c9.shipments', name: 'c9.shipments' }]);
    assert.deepEqual(seen.pop(), ['tableChoices', { connectionInfoId: 'c9' }, true], 'only the field it depends on, and a signal');

    res = await call('GET', '/factory/fields/pick_table/tableName/options?values=' + encodeURIComponent(JSON.stringify({ connectionInfoId: { $ne: 1 } })));
    assert.deepEqual(seen.pop()[1], {}, 'an object is not a value: dropped');
    res = await call('GET', '/factory/fields/pick_table/tableName/options');
    assert.deepEqual(seen.pop()[1], {}, 'none sent: an empty set');
    res = await call('GET', '/factory/fields/pick_table/tableName/options?values=not-json');
    assert.equal(res.status, 400);
    assert.match(res.body.message, /values must be JSON/);

    // The caller leaves while the function waits: its signal is aborted.
    var ctl = new AbortController();
    var asked = fetch(base + '/factory/fields/pick_table/tableName/options?values=' + encodeURIComponent(JSON.stringify({ connectionInfoId: 'slow' })), { headers: { 'x-company-id': 'c1' }, signal: ctl.signal }).catch(function() { return null; });
    for (var i = 0; i < 100 && !seen.some(function(x) { return x[0] === 'tableChoices' && x[1].connectionInfoId === 'slow'; }); i++) await new Promise(function(r) { setTimeout(r, 10); });
    ctl.abort();
    await asked;
    for (var j = 0; j < 100 && !seen.some(function(x) { return x[0] === 'tableChoices stopped'; }); j++) await new Promise(function(r) { setTimeout(r, 10); });
    assert.ok(seen.some(function(x) { return x[0] === 'tableChoices stopped'; }), 'the function\'s signal was aborted when the caller left');
  });

  var actionsDoc;
  await t.test('a button whose parameters its function does not take is refused at publish', async function() {
    var made = withNode(model.createScreen({ id: 'order_actions', name: 'Order actions', source: 'orders' }), 'buttons', {
      buttons: [Object.assign({}, PACKED, { params: { status: 'lost' } }), SHIPPED]
    });
    var res = await publish(made.doc);
    assert.equal(res.status, 422);
    assert.match(res.body.message, /button "Packed": "setOrderStatus" "status" must be one of: ordered, packed, shipped/);
    actionsDoc = Object.assign({}, made.doc, { nodes: [Object.assign({}, made.doc.nodes[0], { props: Object.assign({}, made.doc.nodes[0].props, { buttons: [PACKED, SHIPPED] }) })] });
    res = await publish(actionsDoc);
    assert.equal(res.status, 200, res.body.message);
  });

  await t.test('GET /factory/functions says what a button\'s function takes', async function() {
    var res = await call('GET', '/factory/functions');
    var fn = res.body.dataArray.find(function(f) { return f.name === 'setOrderStatus'; });
    assert.deepEqual(fn.inputSchema, [{ name: 'status', type: 'string', required: true, options: STATUSES }, { name: 'note', type: 'string', required: false },
      { name: 'lengthIn', type: 'number', required: false }, { name: 'weightKg', type: 'number', required: false }]);
  });

  await t.test('POST /factory/buttons: the document\'s parameters, the person\'s note, the record and the caller', async function() {
    var res = await call('POST', '/factory/buttons/order_actions/packed', { id: ids.GA1, note: ' courier late ' });
    assert.equal(res.status, 200, res.body.message);
    assert.equal(res.body.dataArray[0].message, 'Order GA1 is now packed');
    assert.deepEqual(seen.pop(), ['setOrderStatus', 'packed', 'courier late', 'GA1', 'u1']);
    var row = await knex('orders').where('id', ids.GA1).first();
    assert.equal(row.customStatus, 'packed');
  });

  await t.test('...parameters in the request are ignored: the screen says what the button does', async function() {
    await knex('orders').where('id', ids.GA1).update({ customStatus: 'ordered' });
    var res = await call('POST', '/factory/buttons/order_actions/packed', { id: ids.GA1, params: { status: 'shipped' }, status: 'shipped' });
    assert.equal(res.status, 200, res.body.message);
    assert.equal((await knex('orders').where('id', ids.GA1).first()).customStatus, 'packed');
    seen.pop();
  });

  await t.test('...a greyed-out button cannot be pressed by sending the request', async function() {
    var res = await call('POST', '/factory/buttons/order_actions/packed', { id: ids.GA2 });
    assert.equal(res.status, 409);
    assert.match(res.body.message, /"Packed" does not apply to this record now/);
  });

  await t.test('...nor a hidden one', async function() {
    var res = await call('POST', '/factory/buttons/order_actions/shipped', { id: ids.GB1 }, 'c2');
    assert.equal(res.status, 409);
  });

  await t.test('...another company\'s record is not found', async function() {
    var res = await call('POST', '/factory/buttons/order_actions/shipped', { id: ids.GA2 }, 'c2');
    assert.equal(res.status, 404);
    assert.equal((await knex('orders').where('id', ids.GA2).first()).customStatus, 'packed', 'nothing changed');
  });

  await t.test('...a button the screen does not have is not found', async function() {
    var res = await call('POST', '/factory/buttons/order_actions/delete-all', { id: ids.GA1 });
    assert.equal(res.status, 404);
    assert.match(res.body.message, /no button "delete-all"/);
  });

  await t.test('...a refusal from the function is shown like a field\'s', async function() {
    var res = await call('POST', '/factory/buttons/order_actions/shipped', { id: ids.GA2, note: 'refuse' });
    assert.equal(res.status, 200, 'shipped asks for no note, so none is sent: ' + res.body.message);
    assert.deepEqual(seen.pop(), ['setOrderStatus', 'shipped', null, 'GA2', 'u1']);
    await knex('orders').where('id', ids.GA1).update({ customStatus: 'ordered' });
    var refused = await call('POST', '/factory/buttons/order_actions/packed', { id: ids.GA1, note: 'refuse' });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.message, 'Not today');
  });

  await t.test('...a note is text, and not a long one', async function() {
    var res = await call('POST', '/factory/buttons/order_actions/packed', { id: ids.GA1, note: 'x'.repeat(1001) });
    assert.equal(res.status, 400);
    res = await call('POST', '/factory/buttons/order_actions/packed', { id: ids.GA1, note: { $gt: '' } });
    assert.equal(res.status, 400);
  });

  await t.test('a dashboard: the KPI card and the range reach the function, and its counts come back', async function() {
    var dash = withNode(model.createScreen({ id: 'orders_dash', name: 'Orders' }), 'list', {
      rowsFrom: 'orderList', actions: [], kpis: [{ key: 'packed', label: 'Packed' }, { key: 'total', label: 'Total' }],
      dateRange: { label: 'Placed', default: 'last30' }, columns: [{ field: 'orderNumber', label: 'Order' }]
    });
    var pub = await publish(dash.doc);
    assert.equal(pub.status, 200, pub.body.message);
    var res = await call('GET', '/factory/rows/orders_dash?kpi=packed&from=2026-10-07&to=2026-11-05');
    assert.equal(res.status, 200, res.body.message);
    var out = res.body.dataArray[0];
    assert.deepEqual(seen.pop(), ['dashboard', 'packed', '2026-10-07', '2026-11-05']);
    seen.pop();
    var packedNow = (await knex('orders').where({ mtId1: 'c1', customStatus: 'packed' }).orderBy('name').select('name')).map(function(r) { return '#' + r.name; });
    assert.deepEqual(out.kpis, { packed: packedNow.length, total: 2 });
    assert.deepEqual(out.rows.map(function(r) { return r.orderNumber; }), packedNow);
    assert.equal(out.kpi, 'packed');
  });

  await t.test('a dropdown: what was chosen reaches the function, and its options come back cleaned', async function() {
    var years = withNode(model.createScreen({ id: 'year_list', name: 'Holidays' }), 'list', {
      rowsFrom: 'yearList', actions: [], pick: { label: 'Year' }, columns: [{ field: 'orderNumber', label: 'Holidays' }]
    });
    var pub = await publish(years.doc);
    assert.equal(pub.status, 200, pub.body.message);
    var res = await call('GET', '/factory/rows/year_list');
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(seen.pop(), ['yearList', '']);
    assert.deepEqual(res.body.dataArray[0].pick, { options: [{ key: '2026', label: '2026' }, { key: '2027', label: 'Next year' }], value: '2026' });
    res = await call('GET', '/factory/rows/year_list?pick=2027');
    assert.deepEqual(seen.pop(), ['yearList', '2027']);
    assert.equal(res.body.dataArray[0].pick.value, '2027');
    assert.equal(res.body.dataArray[0].rows[0].orderNumber, 'Holidays 2027');
    res = await call('GET', '/factory/rows/orders_board?pick=2027');
    assert.equal(res.status, 400, 'a list with no dropdown');
    assert.match(res.body.message, /no dropdown/);
  });

  await t.test('a Download: its function gets the list\'s query; the .xlsx it writes comes back, with formulas', async function() {
    var pay = withNode(model.createScreen({ id: 'pay_list', name: 'Pay days' }), 'list', {
      rowsFrom: 'yearList', actions: [], pick: { label: 'Year' }, search: { placeholder: 'Search' }, download: { label: 'Download Excel', from: 'paySheet' }, columns: [{ field: 'orderNumber', label: 'Pay' }]
    });
    var pub = await publish(pay.doc);
    assert.equal(pub.status, 200, pub.body.message);
    var res = await call('GET', '/factory/download/pay_list?pick=2027&q=asha');
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(seen.pop(), ['paySheet', '2027', 'asha']);
    var file = res.body.dataArray[0];
    assert.equal(file.filename, 'Pay- 2027.xlsx');
    assert.match(file.contentType, /spreadsheetml/);
    var fflate = require('fflate');
    var sheet = fflate.strFromU8(fflate.unzipSync(Buffer.from(file.base64, 'base64'))['xl/worksheets/sheet1.xml']);
    assert.match(sheet, /<f>C\d+\/30\*B\d+<\/f>/);
    assert.match(sheet, /<f>SUM\(D\d+:D\d+\)<\/f>/);
    res = await call('GET', '/factory/download/year_list');
    assert.equal(res.status, 404, 'a list with no Download');
  });

  await t.test('several dropdowns: each choice reaches the function by its key, and each comes back cleaned', async function() {
    var leave = withNode(model.createScreen({ id: 'leave_list', name: 'Leave' }), 'list', {
      rowsFrom: 'leaveList', actions: [], pick: [{ key: 'year', label: 'Year' }, { key: 'person', label: 'Employee' }], columns: [{ field: 'orderNumber', label: 'Leave' }]
    });
    var pub = await publish(leave.doc);
    assert.equal(pub.status, 200, pub.body.message);
    var res = await call('GET', '/factory/rows/leave_list');
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(seen.pop(), ['leaveList', { year: '', person: '' }]);
    assert.deepEqual(res.body.dataArray[0].pick, { year: { options: [{ key: '2026', label: '2026' }, { key: '2027', label: '2027' }], value: '2026' }, person: { options: [], value: '' } });
    res = await call('GET', '/factory/rows/leave_list?pick=' + encodeURIComponent('year:2027;person:' + encodeURIComponent('a;b:c')));
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(seen.pop(), ['leaveList', { year: '2027', person: 'a;b:c' }]);
    assert.equal(res.body.dataArray[0].pick.year.value, '2027');
    res = await call('GET', '/factory/rows/leave_list?pick=' + encodeURIComponent('month:3'));
    assert.equal(res.status, 400, 'a dropdown the list does not have');
    assert.match(res.body.message, /no dropdown "month"/);
  });

  await t.test('...a card the list does not have is none; a range that is not two days is refused', async function() {
    var res = await call('GET', '/factory/rows/orders_dash?kpi=everything');
    assert.equal(res.body.dataArray[0].kpi, '');
    seen.pop();
    for (var q of ['from=yesterday', 'from=2026-02-30', 'from=2026-11-05&to=2026-11-01']) {
      res = await call('GET', '/factory/rows/orders_dash?' + q);
      assert.equal(res.status, 400, q);
    }
    res = await call('GET', '/factory/rows/orders_board?from=2026-11-01');
    assert.equal(res.status, 400, 'a list with no date range');
    assert.match(res.body.message, /no date range/);
  });

  await t.test('a button that asks for values: checked as the dialog checks them, typed, and handed to the function', async function() {
    var SIZE = [{ name: 'lengthIn', label: 'Length', type: 'number', unit: 'in', required: true, min: 0.1 },
      { name: 'weightKg', label: 'Weight', type: 'number', unit: 'kg', required: true, min: 0.01 }];
    var sized = Object.assign({}, PACKED, { id: 'packed-sized', ask: { fields: SIZE } });
    var made = withNode(model.createScreen({ id: 'order_size', name: 'Order size', source: 'orders' }), 'buttons', { buttons: [sized] });
    var res = await publish(made.doc);
    assert.equal(res.status, 200, res.body.message);
    await knex('orders').where('id', ids.GA1).update({ customStatus: 'ordered' });

    res = await call('POST', '/factory/buttons/order_size/packed-sized', { id: ids.GA1, values: { lengthIn: '', weightKg: 'heavy' } });
    assert.equal(res.status, 400);
    assert.equal(res.body.message, 'Length is required; Weight must be a number');
    assert.deepEqual(res.body.error.fields.map(function(f) { return f.field; }), ['lengthIn', 'weightKg']);
    assert.equal((await knex('orders').where('id', ids.GA1).first()).customStatus, 'ordered', 'nothing ran');

    res = await call('POST', '/factory/buttons/order_size/packed-sized', { id: ids.GA1, values: { lengthIn: '12.5', weightKg: '1.2', status: 'shipped' } });
    assert.equal(res.status, 200, res.body.message);
    seen.pop();
    assert.deepEqual(seen.pop(), ['size', 12.5, 1.2, 'packed'], 'numbers, and the screen\'s status — not the one sent');
    await knex('orders').where('id', ids.GA1).update({ customStatus: 'ordered' });
  });

  await t.test('...a field its function does not take is refused at publish', async function() {
    var made = withNode(model.createScreen({ id: 'order_size2', name: 'Order size', source: 'orders' }), 'buttons', {
      buttons: [Object.assign({}, PACKED, { id: 'p2', ask: { fields: [{ name: 'heightIn', label: 'Height', type: 'number' }] } })]
    });
    var res = await publish(made.doc);
    assert.equal(res.status, 422);
    assert.match(res.body.message, /asks for "heightIn", but takes no "heightIn"/);
  });

  await t.test('a feed: refused at publish without a registered "feedEntries" function; then GET /factory/feed answers for one record', async function() {
    var comment = model.screensFromSpec({ entity: 'order comment', fields: [{ label: 'Order', name: 'orderId', type: 'dropdown', table: 'orders' }, { label: 'Body', type: 'textarea' }] });
    var res = await publish(comment.edit);
    assert.equal(res.status, 200, res.body.message);
    var feedProps = { title: 'Comments', entriesFrom: 'orderList', eventsSwitch: true,
      compose: { screen: 'order_comment_edit', linkField: 'orderId', textField: 'body' } };
    var made = withNode(model.createScreen({ id: 'order_view', name: 'Order', source: 'orders' }), 'feed', feedProps);
    res = await publish(made.doc);
    assert.equal(res.status, 422);
    assert.match(res.body.message, /props\.entriesFrom: "orderList" is written for "listRows", not "feedEntries"/);
    var fixed = Object.assign({}, made.doc, { nodes: made.doc.nodes.map(function(n) { return Object.assign({}, n, { props: Object.assign({}, n.props, { entriesFrom: 'orderFeed' }) }); }) });
    res = await publish(fixed);
    assert.equal(res.status, 200, res.body.message);

    // A comment saved through the compose form is what the function reads back.
    var saved = await call('POST', '/factory/records/order_comment_edit/save', { values: { orderId: ids.GA1, body: 'Customer asked for gift wrap' } });
    assert.equal(saved.status, 200, saved.body.message);

    res = await call('GET', '/factory/feed/order_view?id=' + ids.GA1);
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(res.body.dataArray[0].entries, [
      { id: 'c' + saved.body.dataArray[0].id, kind: 'comment', text: 'Customer asked for gift wrap', author: { name: 'Riya', badge: 'Packing' }, at: 'Today', files: [], sub: null, buttons: ['notify'], convert: null, converted: null, card: null },
      { id: 'status', kind: 'event', text: 'Status: ordered', author: null, at: null, files: [], sub: null, buttons: [], convert: null, converted: null, card: null }
    ], 'cleaned: the entry with no id and the empty one dropped');
    assert.deepEqual(seen.pop(), ['orderFeed', ids.GA1, 'GA1', made.id, 'u1']);
  });

  await t.test('a button on a comment (entryButtons): pressed on the record, naming the comment; refused on one that does not offer it', async function() {
    var notify = { id: 'notify', label: 'Notify team', action: 'notifyComment', params: { team: 'Packing' } };
    var made = withNode(model.createScreen({ id: 'order_notes', name: 'Order notes', source: 'orders' }), 'feed', { entriesFrom: 'orderFeed', entryButtons: [notify] });
    var res = await publish(made.doc);
    assert.equal(res.status, 200, res.body.message);
    var loud = (await call('POST', '/factory/records/order_comment_edit/save', { values: { orderId: ids.GA1, body: 'Box arrived broken' } })).body.dataArray[0].id;
    var quiet = (await call('POST', '/factory/records/order_comment_edit/save', { values: { orderId: ids.GA1, body: 'quiet note' } })).body.dataArray[0].id;

    res = await call('POST', '/factory/buttons/order_notes/notify', { id: ids.GA1, entry: 'c' + loud });
    assert.equal(res.status, 200, res.body.message);
    assert.equal(res.body.dataArray[0].message, 'Told Packing about “Box arrived broken”');
    assert.deepEqual(seen.pop(), ['notifyComment', 'Packing', ids.GA1, 'c' + loud, 'Box arrived broken']);

    res = await call('POST', '/factory/buttons/order_notes/notify', { id: ids.GA1, entry: 'c' + quiet });
    assert.equal(res.status, 409, 'a comment that does not offer it');
    assert.match(res.body.message, /does not apply to that entry now/);
    res = await call('POST', '/factory/buttons/order_notes/notify', { id: ids.GA1, entry: 'c999999' });
    assert.equal(res.status, 409, 'no such comment');
    res = await call('POST', '/factory/buttons/order_notes/notify', { id: ids.GA1 });
    assert.equal(res.status, 400, 'which comment must be said');
    assert.match(res.body.message, /Say which entry/);
    res = await call('POST', '/factory/buttons/order_notes/notify', { id: ids.GA1, entry: 'c' + loud }, 'c2');
    assert.equal(res.status, 404, 'another company\'s record');
    assert.notEqual(seen.length && seen[seen.length - 1][0], 'notifyComment', 'the function never ran for a refused press');
    seen.length = 0;   // the feed's function ran to check each press; the next test reads seen
  });

  await t.test('...another company\'s record is not found, and the record must be named', async function() {
    var res = await call('GET', '/factory/feed/order_view?id=' + ids.GA1, null, 'c2');
    assert.equal(res.status, 404);
    assert.equal(seen.length && seen[seen.length - 1][0] === 'orderFeed' ? 'ran' : 'not run', 'not run');
    res = await call('GET', '/factory/feed/order_view');
    assert.equal(res.status, 400);
    res = await call('GET', '/factory/feed/order_view?node=nope&id=' + ids.GA1);
    assert.equal(res.status, 404);
    assert.match(res.body.message, /has no feed "nope"/);
    res = await call('GET', '/factory/feed/orders_board?id=' + ids.GA1);
    assert.equal(res.status, 404);
    assert.match(res.body.message, /no feed/);
  });

  await t.test('a list on a screen about one record: the function is told which; another company\'s is a 404', async function() {
    var made = withNode(model.createScreen({ id: 'order_tasks', name: 'Order', source: 'orders' }), 'list', {
      rowsFrom: 'orderTasks', actions: [], layout: 'cards', columns: [{ field: 'title', label: 'Task' }]
    });
    var res = await publish(made.doc);
    assert.equal(res.status, 200, res.body.message);
    res = await call('GET', '/factory/rows/order_tasks?id=' + ids.GA1);
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(res.body.dataArray[0].rows, [{ id: 't1', title: 'Pack GA1' }]);
    res = await call('GET', '/factory/rows/order_tasks');
    assert.deepEqual(res.body.dataArray[0].rows, [], 'no record named: none');
    res = await call('GET', '/factory/rows/order_tasks?id=' + ids.GA1, null, 'c2');
    assert.equal(res.status, 404);
    res = await call('GET', '/factory/rows/orders_board?id=' + ids.GA1);
    assert.equal(res.status, 400, 'a board is about no record');
  });

  await t.test('a button that asks for rows: started from its function, checked row by row, handed over as a list', async function() {
    var rows = { name: 'parcels', label: 'Packets', type: 'rows', rowLabel: 'Packet', required: true, min: 1, max: 3, startFrom: 'orderPackets',
      fields: [{ name: 'lengthCm', label: 'Length', type: 'number', unit: 'cm', required: true }, { name: 'weightKg', label: 'Weight', type: 'number', unit: 'kg', required: true }] };
    var made = withNode(model.createScreen({ id: 'order_packets', name: 'Packets', source: 'orders' }), 'buttons', {
      buttons: [{ id: 'packets', label: 'Packets', action: 'setPackets', params: {}, ask: { title: 'Packets', fields: [rows] } }]
    });
    var res = await publish(made.doc);
    assert.equal(res.status, 200, res.body.message);
    res = await call('GET', '/factory/buttons/order_packets/packets/options?field=parcels&id=' + ids.GA1);
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(res.body.dataArray, [{ lengthCm: '30', weightKg: '1.2' }, { lengthCm: '20', weightKg: '0.6' }]);
    res = await call('POST', '/factory/buttons/order_packets/packets', { id: ids.GA1, values: { parcels: [{ lengthCm: '30', weightKg: '' }] } });
    assert.equal(res.status, 400);
    assert.equal(res.body.message, 'Packet 1: Weight is required');
    res = await call('POST', '/factory/buttons/order_packets/packets', { id: ids.GA1, values: { parcels: [{ lengthCm: '30', weightKg: '1.2' }, { lengthCm: '', weightKg: '' }, { lengthCm: '20', weightKg: '0.6' }] } });
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(seen.pop(), ['setPackets', [{ lengthCm: 30, weightKg: 1.2 }, { lengthCm: 20, weightKg: 0.6 }], 'GA1']);
  });

  await t.test('a details panel: GET /factory/details answers for one record, More asks again, links are cleaned', async function() {
    var made = withNode(model.createScreen({ id: 'order_facts', name: 'Order facts', source: 'orders' }), 'details', { title: 'Order', detailsFrom: 'orderFeed' });
    var res = await publish(made.doc);
    assert.equal(res.status, 422);
    assert.match(res.body.message, /props\.detailsFrom: "orderFeed" is written for "feedEntries", not "recordDetails"/);
    var fixed = Object.assign({}, made.doc, { nodes: made.doc.nodes.map(function(n) { return Object.assign({}, n, { props: Object.assign({}, n.props, { detailsFrom: 'orderDetails' }) }); }) });
    res = await publish(fixed);
    assert.equal(res.status, 200, res.body.message);

    var status = (await knex('orders').where('id', ids.GA2).first()).customStatus;
    res = await call('GET', '/factory/details/order_facts?id=' + ids.GA2);
    assert.equal(res.status, 200, res.body.message);
    assert.deepEqual(res.body.dataArray[0], { sections: [
      { kind: 'facts', title: 'Order', rows: [{ label: 'Name', text: 'GA2', href: null, tone: null, button: null }, { label: 'Status', text: status, href: null, tone: 'success', button: null }], items: [] },
      { kind: 'facts', title: 'Contact', rows: [{ label: 'Phone', text: '+91 98', href: 'tel:+9198', tone: null, button: null }, { label: 'Site', text: 'evil', href: null, tone: null, button: null }], items: [] }
    ], more: true }, 'the empty row, the empty section and the script link are gone');
    assert.deepEqual(seen.pop(), ['orderDetails', 'GA2', false]);

    res = await call('GET', '/factory/details/order_facts?id=' + ids.GA2 + '&more=1');
    assert.deepEqual(res.body.dataArray[0], { sections: [{ kind: 'facts', title: 'More', rows: [{ label: 'Age', text: '3 days', href: null, tone: null, button: null }], items: [] }], more: false });
    assert.deepEqual(seen.pop(), ['orderDetails', 'GA2', true]);

    res = await call('GET', '/factory/details/order_facts?id=' + ids.GA2, null, 'c2');
    assert.equal(res.status, 404, 'another company\'s order');
    res = await call('GET', '/factory/details/order_view?id=' + ids.GA2);
    assert.equal(res.status, 404);
    assert.match(res.body.message, /no details/);
  });

  await t.test('...a function that stops being registered fails by name', async function() {
    actions.clear();
    var res = await call('POST', '/factory/buttons/order_actions/packed', { id: ids.GA1 });
    assert.equal(res.status, 500);
    res = await call('GET', '/factory/rows/orders_board');
    assert.equal(res.status, 500);
    registerAll();
  });
});
