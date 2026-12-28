// Records, in the entity's REAL table.
//
// A screen's `source` is a table ("employees") and each of its fields is a
// column named exactly as the field. Records are read and written with plain
// select / insert / update — no JSON, nothing a report cannot query.
//
// ── what a request may touch ─────────────────────────────────────────────
// Table and column names come ONLY from a PUBLISHED screen, never from the
// request: a request names a screen, the screen names its table and columns,
// and every name is checked against the table's real columns before it reaches
// knex (as an identifier, never interpolated into SQL). Values are checked
// against the screen's own rules with @xeplr/schema-handler's applySchema — the
// same rules the form enforced in the browser.

var { generateId } = require('@xeplr/utils/lib/helpers');
var { applySchema } = require('@xeplr/schema-handler');
var { getMtContext } = require('@xeplr/db');
var { scope, stampTenant, stampAudit } = require('./tenancy');
var { reject, quietly, eventsFor } = require('./hooks');
var factoryModel = require('./model');

/** Columns the factory writes itself; a hook may not set them. */
var RESERVED = new Set(['id', 'isActive', 'mtId1', 'mtId2', 'mtId3', 'mtId4', 'recordCreatedDate', 'recordModifiedDate', 'recordCreatedBy', 'recordModifiedBy']);

function clone(v) { return v === undefined ? {} : JSON.parse(JSON.stringify(v)); }
function deepFreeze(o) {
  Object.values(o).forEach(function(v) { if (v && typeof v === 'object') deepFreeze(v); });
  return Object.freeze(o);
}

var LIST_LIMIT = 1000;

function createRecordsStore(knex, screens, models) {
  if (!models) models = require('./factoryModel').createModels([]);
  // table → { at, columns: Map(name → { dataType, udtName }) }
  var columnCache = new Map();
  var COLUMN_TTL = 30000;

  /** The table's real columns. Cached briefly; forget() after a migration or publish. */
  async function columnsOf(table) {
    var hit = columnCache.get(table);
    if (hit && Date.now() - hit.at < COLUMN_TTL) return hit.columns;
    var rows = await knex('information_schema.columns')
      .select('column_name', 'data_type', 'udt_name')
      .where({ table_schema: knex.raw('current_schema()'), table_name: table });
    var columns = new Map(rows.map(function(r) { return [r.column_name, { dataType: r.data_type, udtName: r.udt_name }]; }));
    columnCache.set(table, { at: Date.now(), columns: columns });
    return columns;
  }

  /**
   * The select list for id + fields. A DATE column is read as text: pg would
   * otherwise hand back a JavaScript Date at local midnight, and turning that
   * back into "YYYY-MM-DD" can move it a day in any timezone east or west of UTC.
   * A TIMESTAMP is read as text for the same reason: "2026-10-01 09:30" is the
   * moment that was typed in, and no timezone may move it on the way back.
   */
  var READ_AS_TEXT = { date: true, timestamp: true, timestamptz: true };

  function selectList(table, fields, columns) {
    return ['id'].concat(fields).map(function(f) {
      var info = columns.get(f);
      if (info && READ_AS_TEXT[info.udtName]) return knex.raw('??::text as ??', [table + '.' + f, f]);
      return table + '.' + f;
    });
  }

  /** The screen's input nodes by field name — what each column holds. */
  function nodesOf(r) {
    var byName = {};
    r.model.inputNodes(r.fieldsDoc).forEach(function(n) { byName[n.props.name] = n; });
    return byName;
  }

  /**
   * A choice from a FIXED list must be one of that list's ids. schema-handler's
   * `options` compares ONE value, so it covers a dropdown and a radio but cannot
   * check a multi-select, whose value is an array — and an array of ids is
   * exactly what a request could make up. Options that come from a table are
   * left to the column's foreign key.
   */
  function checkChoices(r, nodes, values) {
    Object.keys(values).forEach(function(f) {
      var node = nodes[f];
      if (!node || (node.type !== 'multiselect' && node.type !== 'radio')) return;
      var allowed = r.model.chooseable(node);            // null unless the list is the screen's own
      if (!allowed) return;
      var chosen = Array.isArray(values[f]) ? values[f] : [values[f]];
      var stray = chosen.filter(function(v) {
        if (v === null || v === undefined || v === '') return false;
        return !allowed.some(function(o) { return r.model.sameId(o.id, v); });
      });
      if (!stray.length) return;
      var e = badRequest('"' + (node.props.label || f) + '" must be chosen from its options: ' + stray.join(', ') + (stray.length === 1 ? ' is not one of them' : ' are not among them'));
      e.fields = [{ field: f, message: e.message }];
      throw e;
    });
  }

  /** A node's filterBy — { field, column } — when it is a dependent dropdown, else null. */
  function filterOf(node) {
    var d = node && node.props && node.props.data;
    var f = d && d.source === 'table' ? d.filterBy : null;
    return f && typeof f.field === 'string' && typeof f.column === 'string' ? f : null;
  }

  function blank(v) { return v === undefined || v === null || v === ''; }

  /**
   * A DEPENDENT DROPDOWN'S CHOICE must belong to the choice above it: the
   * defect sub type's row must hold, in its filterBy column, the failure type
   * this record has. The form only OFFERS matching rows; this is what holds
   * for a request made up by hand, or a form an older app draws.
   *
   * Judged on what will be written: a save writes every field (one not sent
   * is emptied), so the pair sent is the pair kept. The options' row is read
   * in this company's scope: a row of another company is no choice at all.
   */
  async function checkDependents(r, nodes, values) {
    var names = Object.keys(nodes);
    for (var i = 0; i < names.length; i++) {
      var node = nodes[names[i]];
      var by = filterOf(node);
      if (!by) continue;
      var own = node.props.name;
      var chosen = values[own];
      if (blank(chosen)) continue;
      var above = values[by.field];
      var label = node.props.label || own;
      var aboveNode = nodes[by.field];
      var aboveLabel = (aboveNode && aboveNode.props.label) || by.field;
      var problem = null;
      if (blank(above)) problem = '"' + label + '" needs "' + aboveLabel + '" chosen first';
      else {
        var table = node.props.data.table;
        var cols = new Set((await columnsOf(table)).keys());
        if (!cols.has(by.column)) throw conflict('Table "' + table + '" has no column "' + by.column + '" — "' + label + '" is narrowed by it');
        var row = await scope(knex(table).select(knex.raw('??::text as ??', [table + '.' + by.column, 'v'])), table, cols).whereRaw('??::text = ?', [table + '.id', String(chosen)]).first();
        if (!row || row.v === null || row.v !== String(above)) problem = '"' + label + '" must be one of the options for the "' + aboveLabel + '" chosen';
      }
      if (problem) {
        var e = badRequest(problem);
        e.fields = [{ field: own, message: problem }];
        throw e;
      }
    }
  }

  /**
   * A row as the database hands it back → what a model, a hook and the form see.
   * numeric comes back from pg as a string (it can exceed a JS number); the form
   * wants a number. Then every field goes through the screen's own fromDbValue,
   * BEFORE the model: a multi-select is an array again, not "a,b", and a
   * date-and-time is "YYYY-MM-DDTHH:mm", whatever the column wrote.
   */
  function shapeRow(row, columns, r, nodes) {
    if (!row) return row;
    var out = {};
    Object.keys(row).forEach(function(k) {
      var info = columns.get(k);
      var v = row[k];
      if (info && info.udtName === 'numeric' && v !== null && v !== undefined) v = Number(v);
      out[k] = nodes && nodes[k] ? r.model.fromDbValue(nodes[k], v) : v;
    });
    return out;
  }

  function forget(table) {
    if (table) columnCache.delete(table); else columnCache.clear();
  }

  /**
   * The published screen a request names, and the edit screen whose fields
   * describe the table — itself, or for a list screen, the screen it edits in.
   */
  async function resolve(screenKey) {
    var model = await factoryModel.load();
    var screen = await screens.published(screenKey);
    if (!screen) throw notFound('Screen "' + screenKey + '" is not published');
    var doc = screen.document;
    var fieldsDoc = doc;
    if (!model.inputNodes(doc).length) {
      // A screen with no fields of its own — a list screen, or a record's VIEW
      // (details, buttons, lists) — is described by a form ON ITS OWN TABLE:
      // a list's edit screen when that one is (a list screen), else a
      // published form of the table (its _edit first). Never a list's form of
      // another table: a movement's view lists movement items, whose fields
      // are not columns of movements.
      fieldsDoc = null;
      var lists = doc.nodes.filter(function(n) { return n.type === 'list' && n.props.editScreen; });
      for (var i = 0; i < lists.length && !fieldsDoc; i++) {
        var edit = await screens.published(lists[i].props.editScreen);
        if (edit && model.inputNodes(edit.document).length && (!doc.source || edit.document.source === doc.source)) fieldsDoc = edit.document;
      }
      if (!fieldsDoc && doc.source) {
        var forms = (await screens.allPublished()).filter(function(sc) {
          return sc.screenKey !== screenKey && sc.document && sc.document.source === doc.source && model.inputNodes(sc.document).length;
        });
        var form = forms.find(function(sc) { return /_edit$/.test(sc.screenKey); }) || forms[0];
        if (form) fieldsDoc = form.document;
      }
      if (!fieldsDoc) throw conflict('Screen "' + screenKey + '" has no fields, and no published form of its table describes it');
    }
    var table = doc.source || fieldsDoc.source;
    if (!table) throw conflict('Screen "' + screenKey + '" does not say which table its records are in (source)');
    return { model: model, doc: doc, fieldsDoc: fieldsDoc, table: table };
  }

  /**
   * The fields that must be columns, and the ones that are missing.
   * @returns {{ fields, columns, missing }}
   */
  async function checkTable(model, fieldsDoc, table) {
    // Only fields that are columns: a tag field's chips (and a table's ticked
    // rows) reach the screen's events and are never written.
    var fields = model.storedNodes(fieldsDoc).map(function(n) { return n.props.name; });
    var columns = await columnsOf(table);
    if (!columns.size) return { fields: fields, columns: columns, missing: fields, noTable: true };
    return { fields: fields, columns: columns, missing: fields.filter(function(f) { return !columns.has(f); }), noTable: false };
  }

  function tableProblem(table, check) {
    var e = conflict(check.noTable
      ? 'Table "' + table + '" does not exist — publish the screen that saves to it'
      : 'Table "' + table + '" has no column for: ' + check.missing.join(', ') + ' — publish the screen to add them');
    e.missing = check.missing;
    return e;
  }

  // ── hooks context ───────────────────────────────────────────────────────

  /**
   * What every hook receives. `input` is exactly what the UI sent, frozen.
   * `access` is the caller's req.access ({ roles, apis }) from the auth gate,
   * frozen — or null.
   */
  function baseContext(op, r, screenKey, user, extra, access) {
    return Object.assign({
      op: op,
      screenKey: screenKey,
      screen: r.doc,
      table: r.table,
      user: user || null,
      access: access && typeof access === 'object' ? deepFreeze(clone(access)) : null,
      tenant: getMtContext(),
      knex: knex,
      // factory.table for this form's table: this company, active rows, audit, the model.
      db: function(options) { return require('./table').scopedTable(knex, models, r.table, Object.assign({ user: user }, options)); },
      reject: reject
    }, extra);
  }

  // The screen's EVENTS for this operation — a list runs those of the screen
  // it edits in (fieldsDoc), so one set covers an entity. See lib/hooks.js.
  function hooksFor(op, r) {
    return eventsFor(op, r.fieldsDoc);
  }

  /** error(ctx, err) — told, never allowed to replace the real error. */
  async function tellError(h, ctx, err) {
    if (h.error) await quietly(function() { return h.error(ctx, err); }, ctx.screenKey + '.' + ctx.op + '.error');
  }

  /**
   * after(ctx) — runs once the operation succeeded. A value it returns replaces
   * the result. If it throws, the operation still happened: the error hook is
   * told, it is logged, and the result stands.
   */
  async function runAfter(h, ctx) {
    if (!h.after) return ctx.result;
    try {
      var out = await h.after(ctx);
      return out === undefined ? ctx.result : out;
    } catch (err) {
      console.error('[factory] ' + ctx.screenKey + '.' + ctx.op + '.after failed:', err);
      await tellError(h, ctx, err);
      return ctx.result;
    }
  }

  // ── get: the list, or one record ──────────────────────────────────────────

  /**
   * A screen's records (no id) or one record (id).
   *
   * get.before(ctx) may narrow ctx.query — a knex builder already scoped to the
   * tenant and to active rows — e.g. ctx.query.where('departmentId', …).
   */
  async function get(screenKey, id, user, opts, access) {
    var r = await resolve(screenKey);
    var h = hooksFor('get', r);
    var one = id !== undefined && id !== null && id !== '';
    var ctx = baseContext('get', r, screenKey, user, { id: one ? String(id) : null, many: !one, input: Object.freeze(one ? { id: String(id) } : {}) }, access);

    try {
      var check = await checkTable(r.model, r.fieldsDoc, r.table);
      if (check.noTable || check.missing.length) throw tableProblem(r.table, check);
      var cols = new Set(check.columns.keys());
      var nodes = nodesOf(r);
      ctx.query = scope(knex(r.table).select(selectList(r.table, check.fields, check.columns)), r.table, cols);
      if (one) ctx.query.where(r.table + '.id', ctx.id);
      else if (cols.has('recordModifiedDate')) ctx.query.orderBy(r.table + '.recordModifiedDate', 'desc');

      // ROWS THAT BELONG TO ONE RECORD — a sub-table on a form: this
      // material's characteristics, this order's lines.
      //
      // One column, one value, equality: the narrowest thing that answers the
      // question. A general filter reaching the browser is a query language
      // nobody designed, and the column is checked against the table's real
      // columns because a name from a request is otherwise a way to ask about
      // whatever the caller likes.
      if (!one && opts && opts.belongsTo) {
        if (!cols.has(opts.belongsTo)) {
          throw badRequest('"' + opts.belongsTo + '" is not a column of ' + r.table);
        }
        // No value is NO ROWS, not every row. A sub-table on a record that
        // has not been saved yet belongs to nothing, and showing the whole
        // table there is how somebody edits another record's lines.
        var owner = opts.belongsToId;
        if (owner === undefined || owner === null || owner === '') ctx.query.whereRaw('1 = 0');
        else ctx.query.where(r.table + '.' + opts.belongsTo, String(owner));
      }
      if (h.before) {
        var replaced = await h.before(ctx);
        if (replaced && typeof replaced.then === 'function' && typeof replaced.where === 'function') ctx.query = replaced;
      }
      var Model = models.forTable(r.table);
      var rows = (await ctx.query.limit(one ? 1 : LIST_LIMIT)).map(function(row) { return Model.fromDb(shapeRow(row, check.columns, r, nodes)); });
      if (one && !rows.length) throw notFound('No ' + r.table + ' record "' + ctx.id + '"');
      ctx.result = one ? rows[0] : rows;
    } catch (err) {
      await tellError(h, ctx, err);
      throw err;
    }
    return runAfter(h, ctx);
  }

  function list(screenKey, user, opts) {
    return get(screenKey, null, user, opts);
  }

  // ── save ──────────────────────────────────────────────────────────────────

  /**
   * Create (no id) or update (id) a record.
   *
   *   save.before(ctx)  ctx.values — what the UI sent — and ctx.previous on update.
   *                     Return new values to replace them; they are checked
   *                     against the screen's rules AFTER, so a value a hook
   *                     fills in is validated like a typed one.
   *   [rules → insert / update, in a transaction]
   *   save.after(ctx)   ctx.id, ctx.result (the saved row), ctx.input, ctx.previous
   *
   * A before hook may also set COLUMNS THE FORM DOES NOT HAVE (a computed
   * fullName): written when the table has that column. The UI cannot do the
   * same — a key the UI sent that is not a field is dropped.
   */
  async function save(screenKey, body, user, access) {
    var r = await resolve(screenKey);
    if (r.fieldsDoc !== r.doc) throw badRequest('Screen "' + screenKey + '" is a list — save through the screen it edits in');
    var h = hooksFor('save', r);
    var rawId = body && body.id;
    var id = rawId === undefined || rawId === null || rawId === '' ? null : String(rawId);
    var sent = clone((body && body.values) || {});
    var ctx = baseContext('save', r, screenKey, user, { id: id, isNew: id === null, input: deepFreeze(clone(sent)), values: sent, previous: null }, access);
    // A TAG FIELD'S CHIPS are checked before the events see them — they are
    // what the app keeps, in a table of its own, and no column checks them.
    r.model.inputNodes(r.doc).filter(r.model.isTagField).forEach(function(n) {
      var tags = r.model.tagsOf(n, sent[n.props.name]);
      if (tags.error) {
        var e = badRequest(tags.error);
        e.fields = [{ field: n.props.name, message: tags.error }];
        throw e;
      }
      sent[n.props.name] = tags.tags;
    });

    try {
      var check = await checkTable(r.model, r.doc, r.table);
      if (check.noTable || check.missing.length) throw tableProblem(r.table, check);
      var cols = new Set(check.columns.keys());
      var nodes = nodesOf(r);
      var Model = models.forTable(r.table);
      var readBack = function(q, rowId) {
        return q.select(selectList(r.table, check.fields, check.columns)).where(r.table + '.id', rowId).first();
      };

      if (id !== null) {
        var found = shapeRow(await readBack(scope(knex(r.table), r.table, cols), id), check.columns, r, nodes);
        ctx.previous = found ? Model.fromDb(found) : null;
        if (!ctx.previous) throw notFound('No ' + r.table + ' record "' + id + '"');
      }

      if (h.before) {
        var out = await h.before(ctx);
        if (out !== undefined) {
          if (!out || typeof out !== 'object' || Array.isArray(out)) throw new Error(screenKey + '.save.before must return the values object (or nothing)');
          ctx.values = out;
        }
      }

      // The model's setters first — your code may hand over an array for a
      // column that stores text — then the screen's own rules on what will be written.
      var dbValues = Model.toDb(ctx.values);
      var clean = applySchema(r.model.formSchema(r.doc), dbValues, 'field');
      checkChoices(r, nodes, clean);
      await checkDependents(r, nodes, clean);
      // …and then into what the column holds: a multi-select's ids joined by
      // commas, everything else as it was. See toDbValue in @xeplr/ui-factory.
      var row = {};
      check.fields.forEach(function(f) {
        if (!Object.prototype.hasOwnProperty.call(clean, f)) return;
        row[f] = nodes[f] ? r.model.toDbValue(nodes[f], clean[f]) : clean[f];
      });
      // Columns a hook added that the form does not have — never ones the UI sent.
      var extra = [];
      Object.keys(dbValues).forEach(function(k) {
        if (check.fields.indexOf(k) !== -1 || Object.prototype.hasOwnProperty.call(sent, k)) return;
        if (RESERVED.has(k)) throw new Error(screenKey + '.save.before cannot set "' + k + '" — it is managed by the factory');
        if (!cols.has(k)) throw new Error(screenKey + '.save.before set "' + k + '", but "' + r.table + '" has no such column');
        row[k] = dbValues[k];
        extra.push(k);
      });

      var types = {};
      r.model.inputNodes(r.doc).forEach(function(n) { types[n.props.name] = n.type; });
      // Which fields get a code, and what each starts with.
      var codeCols = r.model.codeFields(r.doc)
        .filter(function(n) { return cols.has(n.props.name); })
        .map(function(n) { return { name: n.props.name, prefix: n.props.codePrefix || '' }; });
      // AND WHICH THE DATABASE COUNTS. Never written from here: the column is
      // an identity, so sending it at all — even as null — is claiming a
      // number nobody chose, and on an update it would renumber a record
      // somebody has already quoted.
      var countedCols = r.model.countedFields(r.doc).map(function(n) { return n.props.name; });
      countedCols.forEach(function(name) { delete row[name]; });
      var savedId = await knex.transaction(async function(trx) {
        if (id === null) {
          row.id = generateId();

          // A CODE PEOPLE CAN READ OUT — CMP-7K3QF9 — for any field the
          // screen says is generated. On the SERVER and on FIRST SAVE only:
          // a browser cannot be trusted to mint one, two browsers would
          // happily mint the same one, and a code that changed when a record
          // was edited would be a code nobody could quote.
          //
          // Left alone if something already sent a value: an import carrying
          // real codes must keep them.
          for (var ci = 0; ci < codeCols.length; ci++) {
            var cf = codeCols[ci];
            if (row[cf.name] !== undefined && row[cf.name] !== null && row[cf.name] !== '') continue;
            row[cf.name] = await freeCode(trx, r.table, cf.name, cf.prefix, r.model);
          }
          check.fields.forEach(function(f) { if (types[f] === 'checkbox' && !Object.prototype.hasOwnProperty.call(row, f)) row[f] = false; });
          stampTenant(row, cols, Model.sharedLevels);
          stampAudit(row, cols, user, true);
          await trx(r.table).insert(row);
          return row.id;
        }
        // AN IDENTIFIER NEVER CHANGES. Not the counted number, and not the
        // code: both are what this record is known by, and a record whose
        // reference changes is a reference nobody can use.
        //
        // Left OUT of the update rather than cleared — the rule below writes
        // every field the form asked for, so an identifier merely deleted
        // here would come straight back as null and wipe itself.
        var untouched = {};
        codeCols.forEach(function(cf) { untouched[cf.name] = true; });
        countedCols.forEach(function(name) { untouched[name] = true; });

        // An update writes every field: a cleared field is saved as empty, and
        // an unticked checkbox as false (its column is NOT NULL).
        check.fields.forEach(function(f) {
          if (untouched[f]) { delete row[f]; return; }
          if (!Object.prototype.hasOwnProperty.call(row, f)) row[f] = types[f] === 'checkbox' ? false : null;
        });
        Object.keys(untouched).forEach(function(name) { delete row[name]; });
        stampAudit(row, cols, user, false);
        var count = await scope(trx(r.table), r.table, cols, { write: true }).where(r.table + '.id', id).update(row);
        if (!count) throw notFound('No ' + r.table + ' record "' + id + '"');
        return id;
      });

      ctx.id = savedId;
      var saved = shapeRow(await readBack(scope(knex(r.table), r.table, cols), savedId), check.columns, r, nodes);
      if (extra.length) {
        var more = await scope(knex(r.table).select(extra.map(function(k) { return r.table + '.' + k; })), r.table, cols).where(r.table + '.id', savedId).first();
        Object.assign(saved, shapeRow(more, check.columns, r, nodes));
      }
      ctx.result = Model.fromDb(saved);
    } catch (err) {
      await tellError(h, ctx, err);
      throw err;
    }
    return runAfter(h, ctx);
  }

  // ── delete ────────────────────────────────────────────────────────────────

  /**
   * Soft delete: isActive = false. The row, and anything pointing at it, stays.
   *   delete.before(ctx)  ctx.id, ctx.previous — reject to refuse
   *   delete.after(ctx)
   */
  async function remove(screenKey, id, user, access) {
    if (id === undefined || id === null || id === '') throw badRequest('An id is required');
    var r = await resolve(screenKey);
    var h = hooksFor('delete', r);
    var ctx = baseContext('delete', r, screenKey, user, { id: String(id), input: Object.freeze({ id: String(id) }), previous: null }, access);

    try {
      var columns = await columnsOf(r.table);
      var cols = new Set(columns.keys());
      if (!cols.has('isActive')) throw conflict('Table "' + r.table + '" has no isActive column, so its records cannot be deleted softly');
      var fields = r.model.inputNodes(r.fieldsDoc).map(function(n) { return n.props.name; }).filter(function(f) { return cols.has(f); });
      var before = shapeRow(await scope(knex(r.table).select(selectList(r.table, fields, columns)), r.table, cols).where(r.table + '.id', ctx.id).first(), columns, r, nodesOf(r));
      ctx.previous = before ? models.forTable(r.table).fromDb(before) : null;
      if (!ctx.previous) throw notFound('No ' + r.table + ' record "' + id + '"');
      if (h.before) await h.before(ctx);
      var patch = { isActive: false };
      stampAudit(patch, cols, user, false);
      var count = await scope(knex(r.table), r.table, cols, { write: true }).where(r.table + '.id', ctx.id).update(patch);
      if (!count) throw notFound('No ' + r.table + ' record "' + id + '"');
      ctx.result = { id: ctx.id };
    } catch (err) {
      await tellError(h, ctx, err);
      throw err;
    }
    return runAfter(h, ctx);
  }

  /** Every table a published screen reads or writes — the only ones this package serves. */
  async function allowedTables() {
    var docs = (await screens.allPublished()).map(function(s) { return s.document; });
    var tables = new Set();
    docs.forEach(function(d) {
      if (d.source) tables.add(d.source);
      d.nodes.forEach(function(n) {
        // Every control that offers options — dropdown, radio, multi-select.
        if (n.props.data && n.props.data.source === 'table' && n.props.data.table) tables.add(n.props.data.table);
        if (n.type === 'list' && n.props.source) tables.add(n.props.source);
      });
    });
    return tables;
  }

  /**
   * DELETE A SCREEN, and its table when nothing is left to lose.
   *
   * Two separate questions, and conflating them is how people lose records:
   *
   *   the DESIGN always goes — it is recoverable in the database, and a form
   *   nobody wants should stop appearing in lists;
   *
   *   the TABLE goes only when it is EMPTY and no other published screen
   *   reads it. A table with rows in it is somebody's data, and no click
   *   should be able to take it. It is left behind, and the answer says how
   *   many rows kept it.
   *
   * Refused outright while another published screen reads the table — a
   * dropdown pointing at this form's records — because deleting it would
   * leave those pickers reading a table this app no longer describes. Named,
   * so whoever is deleting knows what to change first.
   */
  async function removeScreen(screenKey, user) {
    var row = (await screens.published(screenKey)) || (await screens.draft(screenKey));
    if (!row) throw notFound('No screen "' + screenKey + '"');
    var table = row.document && row.document.source;

    var others = table ? (await screens.allPublished()).filter(function(s) {
      return s.screenKey !== screenKey && s.document && s.document.source === table;
    }) : [];

    // A published screen elsewhere reading this table through a dropdown is a
    // different thing from another screen OF this form — that one is simply
    // deleted too, by its own call.
    var readers = table ? (await screens.allPublished()).filter(function(s) {
      if (s.screenKey === screenKey) return false;
      if (s.document && s.document.source === table) return false;
      return (s.document && s.document.nodes || []).some(function(n) {
        return n.props && n.props.data && n.props.data.source === 'table' && n.props.data.table === table;
      });
    }) : [];
    if (readers.length) {
      throw badRequest('"' + readers[0].document.name + '" chooses from this form — change that first. (' +
        readers.map(function(s) { return s.screenKey; }).join(', ') + ')');
    }

    // A form drawn INSIDE another (a subform) is that form's too: deleting it
    // would leave a published screen pointing at nothing. Named, like above.
    var hosts = (await screens.allPublished()).filter(function(s) {
      if (s.screenKey === screenKey) return false;
      return (s.document && s.document.nodes || []).some(function(n) {
        return n.type === 'subform' && n.props && n.props.screen === screenKey;
      });
    });
    if (hosts.length) {
      throw badRequest('"' + hosts[0].document.name + '" shows this form inside it — remove it there first. (' +
        hosts.map(function(s) { return s.screenKey; }).join(', ') + ')');
    }

    await screens.forgetScreen(screenKey, user);

    // Only once nothing describes the table any more.
    if (!table || others.length) return { screenKey: screenKey, table: table || null, tableDropped: false, records: null };

    var rows = 0;
    try {
      var counted = await knex(table).count('* as n').first();
      rows = Number(counted && counted.n) || 0;
    } catch (err) {
      // No table to count is not a failure: a form that was never published
      // never made one.
      return { screenKey: screenKey, table: table, tableDropped: false, records: null };
    }

    if (rows > 0) return { screenKey: screenKey, table: table, tableDropped: false, records: rows };

    // ?? binds an identifier, so a table name can never be a statement.
    await knex.raw('DROP TABLE IF EXISTS ??', [table]);
    forget(table);
    return { screenKey: screenKey, table: table, tableDropped: true, records: 0 };
  }

  /**
   * THE TABLES A DROPDOWN CAN POINT AT, with the masters named and marked.
   *
   * A picker offering thirty raw table names is a picker nobody can read, and
   * nothing in it says which tables are MEANT to be pointed at. A master says
   * so (screen.master), so it can be offered first, by the name a person
   * knows it as — "Departments", not "departments".
   *
   * Everything else is still there, below: a dropdown may legitimately read
   * from any table a published screen reads, and hiding those would replace
   * one confusion with a dead end.
   */
  async function tablesForPicker() {
    var published = await screens.allPublished();
    var named = {};
    published.forEach(function(s) {
      var d = s.document;
      if (!d || !d.master || !d.source) return;
      // The edit screen names the form; the list screen repeats it. Either
      // will do, and the first one wins rather than the alphabetically last.
      if (!named[d.source]) named[d.source] = d.name || d.source;
    });

    return Array.from(await allowedTables()).sort().map(function(t) {
      return { id: t, name: named[t] || t, master: Boolean(named[t]) };
    });
  }

  /**
   * A dropdown's options: id and name from a table some published screen reads.
   *
   * `opts.with`: one more column each row carries — what a dependent dropdown
   * (filterBy) narrows the rows by, in the browser. Only a column a published
   * screen narrows THIS table by: a dropdown is no way to read any column of
   * any table. Sent as text, as the value above it is compared.
   */
  async function options(table, opts) {
    var column = opts && opts.with ? String(opts.with) : null;
    var allowed = await allowedTables();
    if (!allowed.has(table)) throw notFound('No published screen reads options from "' + table + '"');
    if (column && !(await filterColumns(table)).has(column)) throw notFound('No published screen narrows "' + table + '" by "' + column + '"');
    var cols = new Set((await columnsOf(table)).keys());
    if (!cols.size) throw conflict('Table "' + table + '" does not exist');
    if (!cols.has('id') || !cols.has('name')) throw conflict('Table "' + table + '" needs "id" and "name" columns to be used for dropdown options');
    if (column && !cols.has(column)) throw conflict('Table "' + table + '" has no column "' + column + '"');
    var picked = [table + '.id', table + '.name'];
    if (column) picked.push(knex.raw('??::text as ??', [table + '.' + column, column]));
    return scope(knex(table).select(picked), table, cols).orderBy(table + '.name');
  }

  /** The columns published screens narrow a table's options by (filterBy). */
  async function filterColumns(table) {
    var out = new Set();
    (await screens.allPublished()).forEach(function(s) {
      ((s.document && s.document.nodes) || []).forEach(function(n) {
        var by = filterOf(n);
        if (by && n.props.data.table === table) out.add(by.column);
      });
    });
    return out;
  }

  /** The table as Postgres describes it — lengths and foreign keys too — or null if it does not exist. */
  async function describeTable(table) {
    var rows = await knex('information_schema.columns')
      .select('column_name', 'udt_name', 'character_maximum_length')
      .where({ table_schema: knex.raw('current_schema()'), table_name: table })
      .orderBy('ordinal_position');
    if (!rows.length) return null;
    var fks = await knex.raw(
      'SELECT kcu.column_name, ccu.table_name AS ref ' +
      'FROM information_schema.table_constraints tc ' +
      'JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema ' +
      'JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema ' +
      "WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = current_schema() AND tc.table_name = ?", [table]);
    var refs = {};
    fks.rows.forEach(function(r) { refs[r.column_name] = r.ref; });
    return {
      table: table,
      columns: rows.map(function(r) {
        return { name: r.column_name, udtName: r.udt_name, maxLength: r.character_maximum_length, references: refs[r.column_name] };
      })
    };
  }

  /**
   * PUBLISH: the draft becomes the next version, and its table is changed to
   * match — directly, in the same transaction, so either both happen or neither.
   *
   *   refused      a change that would lose or break data (narrowing, a foreign key moved) — 409
   *   won't fit    a field that changed kind (text → number…) where some saved values
   *                cannot become the new kind — 409, naming the column and showing up to
   *                five of the values in the way; nothing is changed
   *   to confirm   columns a removed field would drop, with how many values each holds,
   *                and columns changing kind, with how many values each converts — 409,
   *                until the same request comes back with confirmDrop / confirmConvert
   *                naming every one of them
   *   otherwise    CREATE / ALTER / DROP run, and the screen is published
   */
  async function publish(screenKey, options, user) {
    options = options || {};
    var model = await factoryModel.load();
    var draft = await screens.draft(screenKey);
    if (!draft) throw notFound('Screen "' + screenKey + '" has no draft to publish');
    var doc = draft.document;

    // ITS EVENTS MUST BE ABLE TO RUN. A function the screen names that nobody
    // registered — renamed, deleted, never written — or one written for
    // another event, refuses the publish by name, rather than publishing a
    // screen whose rule would fail on the first save.
    // Its events, and the functions its controls name: a list's rows, a
    // column's hover box, each button — with the button's parameters checked
    // against what its function takes.
    var named = model.screenFunctions(doc).length || (model.nodeFunctions && model.nodeFunctions(doc).length);
    var missing = !named ? [] : model.functionProblems ? model.functionProblems(doc, registeredFunctions()) : model.missingFunctions(doc, registeredFunctions());
    if (missing.length) {
      var unready = new Error('Cannot publish "' + screenKey + '" — ' + missing.map(function(m) { return (m.at || m.event) + ': ' + m.problem; }).join('; '));
      unready.status = 422;
      unready.body = { missingFunctions: missing };
      throw unready;
    }

    // A DEPENDENT DROPDOWN'S COLUMN must be there to narrow by — named, rather
    // than published to fail on the form's first open.
    var unnarrowed = [];
    for (var di = 0; di < doc.nodes.length; di++) {
      var dn = doc.nodes[di];
      var dby = filterOf(dn);
      if (!dby) continue;
      var have = await columnsOf(dn.props.data.table);
      if (have.size && !have.has(dby.column)) unnarrowed.push('"' + (dn.props.label || dn.props.name) + '": table "' + dn.props.data.table + '" has no column "' + dby.column + '" to narrow by');
    }
    if (unnarrowed.length) {
      var nocol = new Error('Cannot publish "' + screenKey + '" — ' + unnarrowed.join('; '));
      nocol.status = 422;
      throw nocol;
    }

    // A screen with no fields (a list) changes no table.
    if (!model.inputNodes(doc).length || !doc.source) {
      var plain = await screens.publishDraft(screenKey, user);
      return { version: plain.version, statements: [] };
    }

    var table = doc.source;
    var current = await describeTable(table);
    var others = await screens.publishedOnTableAllTenants(table);
    var managed = new Set();
    var inUse = new Set();
    var latestSeen = new Set();
    others.forEach(function(s) {
      var names = model.inputNodes(s.document).map(function(n) { return n.props.name; });
      names.forEach(function(n) { managed.add(n); });
      var identity = s.screenKey + '|' + s.mt.join('|');
      if (latestSeen.has(identity)) return;            // rows come newest first: only a screen's latest version is "in use"
      latestSeen.add(identity);
      var isThisScreen = s.screenKey === screenKey && s.mt.join('|') === draft.mt.join('|');
      if (!isThisScreen) names.forEach(function(n) { inUse.add(n); });
    });

    var plan = model.planTableChange(current, doc, { managed: Array.from(managed), inUse: Array.from(inUse), confirmDrop: options.confirmDrop, convert: true, confirmConvert: options.confirmConvert });

    if (plan.refused.length) {
      var refused = conflict('Cannot publish "' + screenKey + '" — ' + plan.refused.map(function(r) { return (r.column ? '"' + r.column + '": ' : '') + r.reason; }).join('; '));
      refused.body = { refused: plan.refused };
      throw refused;
    }

    // A FIELD THAT CHANGED KIND. Every saved value must fit the new kind —
    // across every company, the column is shared. One that does not stops the
    // publish, with the values in the way; nothing is changed.
    var converts = [];
    var wontFit = [];
    // Older @xeplr/ui-factory models plan no conversions (they refuse instead).
    var planned = plan.convert || [];
    for (var v = 0; v < planned.length; v++) {
      var cv = planned[v];
      var failing = Number((await knex.raw(cv.check)).rows[0].n);
      if (failing) {
        var samples = (await knex.raw(cv.sample)).rows.map(function(r) { return r.v; });
        wontFit.push({ column: cv.column, from: cv.from, to: cv.to, failing: failing, samples: samples });
      } else {
        converts.push({ column: cv.column, from: cv.from, to: cv.to, records: Number((await knex.raw(cv.count)).rows[0].n) });
      }
    }
    if (wontFit.length) {
      var blocked = conflict('Cannot publish "' + screenKey + '" — ' + wontFit.map(function(w) {
        return '"' + w.column + '" has ' + w.failing + ' saved value' + (w.failing === 1 ? '' : 's') + ' that cannot become ' + w.to +
          ' (' + w.samples.map(function(x) { return JSON.stringify(x); }).join(', ') + (w.failing > w.samples.length ? ', …' : '') + ')';
      }).join('; ') + '. Correct those records, or change the field back.');
      blocked.body = { wontFit: wontFit };
      throw blocked;
    }

    if (plan.unconfirmed.length || (plan.unconfirmedConvert || []).length) {
      // How much would be lost, across every company — the column is shared.
      var counts = [];
      for (var i = 0; i < plan.drop.length; i++) {
        var name = plan.drop[i].name;
        var c = await knex(table).whereNotNull(name).count({ n: '*' }).first();
        counts.push({ column: name, records: Number(c.n) });
      }
      var parts = [];
      if (counts.length) parts.push('removes ' + counts.length + ' column' + (counts.length === 1 ? '' : 's') + ' from "' + table + '", with all their data: ' +
        counts.map(function(x) { return x.column + ' (' + x.records + ' value' + (x.records === 1 ? '' : 's') + ')'; }).join(', '));
      if (converts.length) parts.push('converts ' + converts.map(function(x) { return x.column + ' (' + x.from + ' → ' + x.to + ', ' + x.records + ' value' + (x.records === 1 ? '' : 's') + ')'; }).join(', '));
      var ask = conflict('Publishing ' + parts.join(', and ') + '. Confirm to continue.');
      ask.body = { confirm: counts, convert: converts, keep: plan.keep };
      throw ask;
    }

    try {
      var published = await knex.transaction(async function(trx) {
        for (var s = 0; s < plan.statements.length; s++) await trx.raw(plan.statements[s]);
        return screens.publishDraft(screenKey, user, trx);
      });
      forget(table);
      return { version: published.version, statements: plan.statements, keep: plan.keep };
    } catch (err) {
      forget(table);
      // 22: a value the database would not convert after all (out of range…).
      if (err.code && /^(42|23|22)/.test(err.code)) {
        // A table this screen points at does not exist (42P01), a value that
        // does not fit, … — the database's own reason, and nothing was changed.
        var failed = conflict('Could not change "' + table + '": ' + err.message + ' — nothing was changed');
        failed.body = { statements: plan.statements };
        throw failed;
      }
      throw err;
    }
  }

  return { get: get, list: list, save: save, remove: remove, removeScreen: removeScreen, options: options, allowedTables: allowedTables, tablesForPicker: tablesForPicker, publish: publish, describeTable: describeTable, columnsOf: columnsOf, forget: forget, resolve: resolve };
}

/**
 * A code nothing in this table is using yet.
 *
 * Random, so there is no counter to contend over — but random is not unique,
 * so it is checked. Inside the caller's transaction, because the row is about
 * to be inserted there and a code that was free a moment ago is not a promise.
 *
 * Five tries, then it gives up rather than looping: at that point the table
 * is either enormous or something else is wrong, and a request that hangs is
 * worse than one that says so.
 */
async function freeCode(trx, table, column, prefix, model) {
  for (var attempt = 0; attempt < 5; attempt++) {
    var code = model.generateCode(prefix);
    var taken = await trx(table).where(column, code).first();
    if (!taken) return code;
  }
  throw badRequest('Could not assign a code for "' + column + '" — try again');
}

/** What the app registered — only asked when a screen names a function. */
function registeredFunctions() {
  try {
    return require('@xeplr/actions').list();
  } catch (err) {
    return [];   // nothing is registered without the registry, so every name is missing
  }
}

function badRequest(message) { var e = new Error(message); e.status = 400; return e; }
function notFound(message) { var e = new Error(message); e.status = 404; return e; }
function conflict(message) { var e = new Error(message); e.status = 409; return e; }

module.exports = { createRecordsStore: createRecordsStore };
