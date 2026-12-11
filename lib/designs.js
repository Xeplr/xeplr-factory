// MESSAGE DESIGNS — the factory_designs table: what @xeplr/ui-factory's
// message designers make. Read and written only inside the current work's
// company (lib/tenancy.js, the screens' rule).
//
//   list(kind, { q })              [{ id, name, changedAt }] A→Z — a dropdown's options
//   get(kind, id)                  { id, name, document, changedAt }; 404 when not this company's
//   save(kind, id|null, document, user)  checked with the designer's own rules; a new one when no id
//   remove(kind, id)               turned off (isActive false); the row stays
//   checked(kind, document)        { doc, name }, or a 400 naming what is wrong
//
// A KIND is a designer: its document kind and its check, from the model in
// @xeplr/ui-factory — the same code the designer runs, so what it accepts and
// what is saved here cannot drift. A new designer is a new entry here.

var { generateId } = require('@xeplr/utils/lib/helpers');
var { scope, stampTenant, stampAudit } = require('./tenancy');
var factoryModel = require('./model');

var TABLE = 'factory_designs';
var COLUMNS = new Set(['id', 'kind', 'name', 'document', 'isActive', 'mtId1', 'mtId2', 'mtId3', 'mtId4',
  'recordCreatedDate', 'recordModifiedDate', 'recordCreatedBy', 'recordModifiedBy']);

var KINDS = {
  slack: {
    label: 'Slack',
    documentKind: function(m) { return m.SLACK_KIND; },
    validate: function(m, doc) { return m.validateSlack(doc); }
  },
  // Plain words with {{values}}, for any sender (Slack today) — ui-factory 1.29.
  text: {
    label: 'Text',
    documentKind: function(m) { return m.TEXT_KIND; },
    validate: function(m, doc) { return m.validateText(doc); }
  }
};

function fail(status, message, field, code) {
  var e = new Error(message);
  e.status = status;
  e.field = field || null;
  e.code = code || null;
  return e;
}

function kindOf(kind) {
  var k = KINDS[kind];
  if (!k) throw fail(400, 'No designer makes "' + kind + '" designs', 'kind', 'DESIGN_KIND');
  return k;
}

function createDesignsStore(knex) {
  function active(kind) {
    return scope(knex(TABLE).where(TABLE + '.kind', kind), TABLE, COLUMNS);
  }

  function notFound(kind) {
    return fail(404, 'No such ' + kindOf(kind).label + ' design', 'designId', 'DESIGN_NOT_FOUND');
  }

  async function list(kind, opts) {
    kindOf(kind);
    var q = opts && opts.q ? String(opts.q).trim() : '';
    var query = active(kind).orderBy('name').select('id', 'name', 'recordModifiedDate');
    if (q) query.whereILike('name', '%' + q.replace(/[%_\\]/g, '\\$&') + '%');
    var rows = await query;
    return rows.map(function(r) { return { id: r.id, name: r.name, changedAt: r.recordModifiedDate }; });
  }

  async function get(kind, id) {
    kindOf(kind);
    if (!id) throw notFound(kind);
    var row = await active(kind).where('id', String(id)).first();
    if (!row) throw notFound(kind);
    return { id: row.id, name: row.name, document: row.document, changedAt: row.recordModifiedDate };
  }

  async function checked(kind, document) {
    var k = kindOf(kind);
    var m = await factoryModel.load();
    var code = kind.toUpperCase() + '_INVALID';
    var given = document && typeof document === 'object' && !Array.isArray(document) ? document : null;
    if (!given || given.kind !== k.documentKind(m)) throw fail(400, 'That is not a ' + k.label + ' message design', 'document', code);
    // A design not saved yet has no id: checked with a stand-in, which save() replaces.
    var doc = given.id ? given : Object.assign({}, given, { id: 'new' });
    var v = k.validate(m, doc);
    if (!v.ok) {
      var e = fail(400, v.errors[0].message, v.errors[0].path || null, code);
      e.errors = v.errors;
      throw e;
    }
    var name = String(doc.name || '').trim().slice(0, 200);
    if (!name) throw fail(400, 'Give the design a name', 'name', code);
    return { doc: doc, name: name };
  }

  async function save(kind, id, document, user) {
    var c = await checked(kind, document);
    if (id) {
      var patch = stampAudit({ name: c.name, document: Object.assign({}, c.doc, { id: String(id) }) }, COLUMNS, user, false);
      var n = await active(kind).where('id', String(id)).update(patch);
      if (!n) throw notFound(kind);
      return get(kind, id);
    }
    var newId = generateId();
    var row = { id: newId, kind: kind, name: c.name, document: Object.assign({}, c.doc, { id: newId }) };
    stampTenant(row, COLUMNS);
    stampAudit(row, COLUMNS, user, true);
    await knex(TABLE).insert(row);
    return get(kind, newId);
  }

  async function remove(kind, id) {
    var n = await active(kind).where('id', String(id)).update(stampAudit({ isActive: false }, COLUMNS, null, false));
    if (!n) throw notFound(kind);
  }

  return { list: list, get: get, save: save, remove: remove, checked: checked, TABLE: TABLE };
}

module.exports = { createDesignsStore: createDesignsStore, KINDS: KINDS, fail: fail };
