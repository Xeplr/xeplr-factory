// factory_screens — the designs, versioned.
//
//   draft      at most one per screen: what the designer autosaves into
//   published  every version ever published; screens render the latest
//
// Every query is tenant-scoped (lib/tenancy.js); a row with mtIdN = '*' is a
// screen shared by every tenant.

var { generateId } = require('@xeplr/utils/lib/helpers');
var { scope, stampTenant, stampAudit } = require('./tenancy');
var factoryModel = require('./model');

var TABLE = 'factory_screens';
var COLUMNS = new Set([
  'id', 'screenKey', 'version', 'status', 'name', 'description', 'source', 'document', 'publishedAt', 'publishedBy',
  'isActive', 'mtId1', 'mtId2', 'mtId3', 'mtId4',
  'recordCreatedDate', 'recordModifiedDate', 'recordCreatedBy', 'recordModifiedBy'
]);

function createScreensStore(knex) {
  function q() { return scope(knex(TABLE), TABLE, COLUMNS); }

  function shape(row) {
    if (!row) return null;
    return {
      id: row.id,
      screenKey: row.screenKey,
      version: row.version,
      status: row.status,
      name: row.name,
      source: row.source,
      document: typeof row.document === 'string' ? JSON.parse(row.document) : row.document,
      publishedAt: row.publishedAt,
      publishedBy: row.publishedBy,
      recordModifiedDate: row.recordModifiedDate,
      mt: [row.mtId1, row.mtId2, row.mtId3, row.mtId4]
    };
  }

  /** The latest published version of a screen, or null. */
  async function published(screenKey) {
    var row = await q().where({ screenKey: screenKey, status: 'published' }).orderBy('version', 'desc').first();
    return shape(row);
  }

  async function draft(screenKey) {
    return shape(await q().where({ screenKey: screenKey, status: 'draft' }).first());
  }

  /** One row per screen: its latest published version, and whether a draft is waiting. */
  /**
   * Every screen, latest first — with enough to tell two of the same name
   * apart.
   *
   * WHO MADE IT comes from the EARLIEST version, not the newest: the question
   * a listing answers is "whose form is this", and the last person to touch a
   * draft is a different question with a different answer. The rows arrive
   * newest first, so the creator is simply overwritten down to the oldest.
   */
  async function list() {
    var rows = await q().select('screenKey', 'version', 'status', 'name', 'description', 'source',
      'recordModifiedDate', 'recordCreatedDate', 'recordCreatedBy')
      .orderBy('screenKey').orderBy('version', 'desc');
    var byKey = new Map();
    rows.forEach(function(r) {
      var entry = byKey.get(r.screenKey) || {
        screenKey: r.screenKey, name: r.name, description: r.description, source: r.source,
        version: null, hasDraft: false, createdBy: null, createdDate: null
      };
      if (r.status === 'draft') { entry.hasDraft = true; if (!entry.name) entry.name = r.name; }
      else if (entry.version === null) { entry.version = r.version; entry.name = r.name; entry.source = r.source; }
      // The newest version that HAS one wins for the description — it is what
      // the form is for now, not what it was for when it was made.
      if (!entry.description && r.description) entry.description = r.description;
      entry.createdBy = r.recordCreatedBy || entry.createdBy;
      entry.createdDate = r.recordCreatedDate || entry.createdDate;
      byKey.set(r.screenKey, entry);
    });
    return Array.from(byKey.values());
  }

  /** Every published screen's latest document — for "which tables may be read". */
  async function allPublished() {
    var rows = await q().where({ status: 'published' }).orderBy('screenKey').orderBy('version', 'desc');
    var seen = new Set();
    return rows.filter(function(r) {
      if (seen.has(r.screenKey)) return false;
      seen.add(r.screenKey);
      return true;
    }).map(shape);
  }

  /**
   * Save the draft. Refuses a document that does not validate, or whose id is
   * not the screen it is saved as.
   */
  async function saveDraft(screenKey, document, user) {
    var model = await factoryModel.load();
    if (!document || document.id !== screenKey) {
      throw badRequest('The document\'s id "' + (document && document.id) + '" is not the screen "' + screenKey + '"');
    }
    var check = model.validateDocument(document);
    if (!check.ok) throw invalidDocument(check.errors);

    return knex.transaction(async function(trx) {
      var scoped = function() { return scope(trx(TABLE), TABLE, COLUMNS); };
      var existing = await scoped().where({ screenKey: screenKey, status: 'draft' }).first();
      // Copied out of the document like `name` and `source`, so a listing can
      // say what each form is for without reading every document.
      var patch = {
        name: document.name,
        description: document.description || null,
        source: document.source || null,
        document: JSON.stringify(document)
      };
      if (existing) {
        stampAudit(patch, COLUMNS, user, false);
        await scoped().where({ id: existing.id }).update(patch);
        return shape(await scoped().where({ id: existing.id }).first());
      }
      var top = await scoped().where({ screenKey: screenKey }).max('version as v').first();
      var row = Object.assign({ id: generateId(), screenKey: screenKey, version: (top && top.v ? Number(top.v) : 0) + 1, status: 'draft' }, patch);
      stampTenant(row, COLUMNS);
      stampAudit(row, COLUMNS, user, true);
      await trx(TABLE).insert(row);
      return shape(row);
    });
  }

  /**
   * Every published version of every screen on a table, IN EVERY TENANT.
   *
   * Deliberately unscoped: a table is one table for all companies, so whether a
   * column may be dropped depends on screens this request cannot see. Used only
   * for that decision — nothing here is returned to a client.
   */
  async function publishedOnTableAllTenants(source) {
    var rows = await knex(TABLE).where({ source: source, status: 'published', isActive: true })
      .orderBy('screenKey').orderBy('version', 'desc');
    return rows.map(shape);
  }

  /**
   * FORGET A SCREEN — every version of it, draft and published.
   *
   * Soft, like everything else here: the rows are marked inactive rather than
   * removed, so a design somebody spent a week on is recoverable by whoever
   * looks after the database. Nothing in the app reads them again.
   *
   * The TABLE is a separate decision and not this function's — see
   * records.removeScreen, which drops it only when it is empty and nothing
   * else reads it.
   */
  /**
   * Has anyone but `userId` worked on this screen — a version they published,
   * or a draft open — IN ANY COMPANY? A company's own version is the newest it
   * sees by number, so a shared update would land over it.
   */
  async function touchedByOthers(screenKey, userId) {
    var row = await knex(TABLE).where({ screenKey: screenKey, isActive: true })
      .andWhere(function() { this.where({ status: 'draft' }).orWhereNot('publishedBy', String(userId)).orWhereNull('publishedBy'); })
      .first('id');
    return Boolean(row);
  }

  /**
   * Drop the waiting draft (soft, like forgetScreen): a boot-time update that
   * could not be published leaves nothing behind for the designer to open.
   */
  async function discardDraft(screenKey) {
    return scope(knex(TABLE), TABLE, COLUMNS).where({ screenKey: screenKey, status: 'draft', isActive: true }).update({ isActive: false, recordModifiedDate: new Date() });
  }

  async function forgetScreen(screenKey, user, trx) {
    if (!trx) return knex.transaction(function(t) { return forgetScreen(screenKey, user, t); });
    return (async function() {
      var scoped = function() { return scope(trx(TABLE), TABLE, COLUMNS); };
      var rows = await scoped().where({ screenKey: screenKey, isActive: true });
      if (!rows.length) throw notFound('No screen "' + screenKey + '"');
      var patch = { isActive: false };
      stampAudit(patch, COLUMNS, user, false);
      await scoped().where({ screenKey: screenKey, isActive: true }).update(patch);
      return rows.map(shape);
    })();
  }

  /** The draft becomes the next published version. Pass `trx` to publish inside a larger transaction. */
  async function publishDraft(screenKey, user, trx) {
    if (!trx) return knex.transaction(function(t) { return publishDraft(screenKey, user, t); });
    return (async function() {
      var scoped = function() { return scope(trx(TABLE), TABLE, COLUMNS); };
      var row = await scoped().where({ screenKey: screenKey, status: 'draft' }).first();
      if (!row) throw notFound('Screen "' + screenKey + '" has no draft to publish');
      var patch = { status: 'published', publishedAt: new Date() };
      if (user && user.id) patch.publishedBy = String(user.id).slice(0, 25);
      stampAudit(patch, COLUMNS, user, false);
      await scoped().where({ id: row.id }).update(patch);
      return shape(await scoped().where({ id: row.id }).first());
    })();
  }

  return { touchedByOthers: touchedByOthers, discardDraft: discardDraft, published: published, draft: draft, list: list, allPublished: allPublished, publishedOnTableAllTenants: publishedOnTableAllTenants, saveDraft: saveDraft, publishDraft: publishDraft, forgetScreen: forgetScreen };
}

function badRequest(message) { var e = new Error(message); e.status = 400; return e; }
function notFound(message) { var e = new Error(message); e.status = 404; return e; }
function invalidDocument(errors) {
  var e = new Error('The screen has ' + errors.length + ' problem' + (errors.length === 1 ? '' : 's') + ': ' + errors.slice(0, 3).map(function(x) { return (x.path || '(screen)') + ' ' + x.message; }).join('; '));
  e.status = 422;
  e.fields = errors;
  return e;
}

module.exports = { createScreensStore: createScreensStore, TABLE: TABLE };
