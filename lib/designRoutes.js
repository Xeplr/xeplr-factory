// THE MESSAGE DESIGNERS' ROUTES — what @xeplr/ui-factory's Slack designer
// (SlackDesignerPage, createSlackApi with base '<prefix>/factory/slack') asks
// for. Added to the factory router by lib/router.js:
//
//   GET  /factory/slack/designs        the company's designs, A→Z (a dropdown)   View factory designs
//   GET  /factory/slack/designs/:id    one design                                 View factory designs
//   POST /factory/slack/designs        { document } → a new design                Save factory design
//   PUT  /factory/slack/designs/:id    { document } → the design, changed         Save factory design
//   GET  /factory/slack/calls          { samples } — what senders really posted,
//                                      from the host's samples(req, 'slack')      View factory designs
//   GET  /factory/slack/channels       every saved Slack connection's channels
//                                      and webhooks (@xeplr/connections)          View factory designs
//   POST /factory/slack/test           { document, payload, connectionId, channelId }
//                                      → posted by @xeplr/actions' slack-send,
//                                      the very step that sends it for real      Send factory design test
//
// These answer PLAIN JSON, not the { dataArray } of the other factory routes:
// the designers' client (ui-factory jsonApi.js) reads the body as it is.
// SENDING is never written here: the test goes through slack-send, so a test
// and a real send are the same code.

var fail = require('./designs').fail;

function stopWhenGone(req, res) {
  var ctl = new AbortController();
  res.on('close', function() { if (!res.writableFinished) ctl.abort(new Error('The request was closed')); });
  return ctl.signal;
}

function answer(fn) {
  return function(req, res) {
    Promise.resolve().then(function() { return fn(req, res); }).then(function(out) {
      if (!res.headersSent) res.json(out === undefined ? { ok: true } : out);
    }).catch(function(err) {
      if (res.headersSent) return;
      var status = err.status && err.status < 600 ? err.status : err.name === 'SlackError' ? 502 : 500;
      if (status === 500) console.error('[factory designs]', err.stack || err.message);
      res.status(status).json({ message: status === 500 ? 'Something went wrong' : err.message, code: err.code || null, field: err.field || null, errors: err.errors || null });
    });
  };
}

function optional(name, why) {
  try {
    return require(name);
  } catch (err) {
    if (err && err.code === 'MODULE_NOT_FOUND' && err.message.indexOf(name) !== -1) throw fail(500, '@xeplr/factory: ' + why + ' needs ' + name + ' installed');
    throw err;
  }
}

function connections() {
  return optional('@xeplr/connections', 'the Slack channel list and a test');
}

/**
 * @param router   the factory router
 * @param designs  lib/designs.js store
 * @param auth     { view(name), write(name) } → middleware lists, as lib/router.js builds them.
 *                 Saving and testing a design use the WRITE area, not design: a
 *                 message design changes no table, and hosts keep the design
 *                 area for what does (an app's Super Admin only). Their catalog
 *                 rows are still factory:design — who may, is the rows' to say.
 * @param names    { viewDesigns, saveDesign, testDesign } — API_NAMES
 * @param samples  host's (req, kind) → [{ id, label, payload }], or none
 */
function mountDesignRoutes(router, designs, auth, names, samples) {
  var kind = 'slack';
  var base = '/factory/slack';

  router.get(base + '/designs', auth.view(names.viewDesigns), answer(async function(req) {
    return { designs: await need(designs).list(kind, { q: req.query.q }) };
  }));

  router.get(base + '/designs/:id', auth.view(names.viewDesigns), answer(function(req) {
    return need(designs).get(kind, req.params.id);
  }));

  router.post(base + '/designs', auth.write(names.saveDesign), answer(function(req) {
    return need(designs).save(kind, null, req.body && req.body.document, req.user);
  }));

  router.put(base + '/designs/:id', auth.write(names.saveDesign), answer(function(req) {
    return need(designs).save(kind, req.params.id, req.body && req.body.document, req.user);
  }));

  router.get(base + '/calls', auth.view(names.viewDesigns), answer(async function(req) {
    var list = typeof samples === 'function' ? await samples(req, kind) : [];
    return { samples: (Array.isArray(list) ? list : []).filter(function(s) { return s && s.payload && typeof s.payload === 'object'; }).slice(0, 100) };
  }));

  router.get(base + '/channels', auth.view(names.viewDesigns), answer(async function(req, res) {
    var found = await connections().slackChannels.find(req.query.q, { signal: stopWhenGone(req, res) });
    return { channels: found.channels.slice(0, 200), problems: found.problems, connections: found.connections };
  }));

  router.post(base + '/test', auth.write(names.testDesign), answer(async function(req, res) {
    var b = req.body || {};
    if (!b.connectionId) throw fail(400, 'Choose where the test goes', 'channel', 'CHANNEL_MISSING');
    var checked = await need(designs).checked(kind, b.document);
    var login = await connections().resolveConnection(String(b.connectionId));
    if (!login) throw fail(400, 'That Slack connection is gone. Choose where the test goes again.', 'channel', 'CONNECTION_NOT_FOUND');
    var run = await optional('@xeplr/actions', 'a Slack test').runAction({
      name: 'slack-send',
      input: { slackConnection: login, channel: b.channelId ? String(b.channelId) : '', message: checked.doc, data: b.payload && typeof b.payload === 'object' ? b.payload : {} },
      system: { signal: stopWhenGone(req, res) }
    });
    var line = (run.output && run.output.lines && run.output.lines[0]) || {};
    if (run.status !== 'success') {
      // What was asked was wrong (no channel, a broken design): 400. Slack said no: 502.
      var code = line.code || (run.error && run.error.code) || null;
      var asked = /^(CHANNEL_MISSING|CONNECTION_NOT_FOUND|SLACK_SEND_INVALID)$/.test(code || '');
      throw fail(asked ? 400 : 502, run.error ? run.error.message : 'Slack did not take it', asked && code === 'CHANNEL_MISSING' ? 'channel' : null, code);
    }
    return { ok: true, channel: line.channel || null, ts: line.ts || null };
  }));
}

// The catalog test builds the router with no stores: a route then says so, rather than crashing.
function need(designs) {
  if (!designs) throw fail(500, '@xeplr/factory: call init() before the designs routes are used');
  return designs;
}

module.exports = { mountDesignRoutes: mountDesignRoutes };
