// Tenancy and audit for RAW knex queries.
//
// The entity tables are the app's own (employees, departments …), so there is
// no BaseModel class for them — and raw knex gets none of BaseModel's automatic
// scoping. This applies the same rules by hand, on every statement:
//
//   read / update / delete   (mtIdN = current OR mtIdN = '*') for each registered
//                            level, and isActive = true
//   insert                   mtIdN stamped from the request's context
//
// Exactly BaseModel's semantics (see @xeplr/db BaseModel.js): a level with no
// value in the request matches NOTHING rather than everything, and an app that
// never called registerMTs gets no tenant filter at all.
//
// An OPEN level (the request sent '*', @xeplr/db openLevels) is not filtered,
// only while another of the table's levels is pinned to a real id — and then
// the pinned levels match exactly, without OR '*'. An insert with a level
// open is refused (403 TENANT_OPEN_WRITE): '*' never names a row's owner.

var { getMtContext, getMtConfig, openLevels, whereTenant } = require('@xeplr/db');

/**
 * [[column, value], …] to filter on, for the levels this table has; null for
 * nothing. `.exact` when a level was left open. @xeplr/db tenantWhere's rule,
 * over the columns that exist rather than levels 1..n.
 */
function tenantPairs(cfg, ctx, columns) {
  var open = openLevels(ctx);
  var pairs = [];
  var skipped = false;
  var cols = [];
  for (var level = 1; level <= cfg.levels; level++) {
    var col = 'mtId' + level;
    if (!columns.has(col)) continue;
    cols.push(col);
    if (ctx[col]) { pairs.push([col, ctx[col]]); continue; }
    if (open.indexOf(level) > -1) { skipped = true; continue; }
    return null;
  }
  pairs.exact = skipped && cols.length > 0;   // no tenant columns: not filtered, as before
  pairs.columns = cols;
  return pairs;
}

/**
 * Narrow a query to the current tenant and to active rows.
 * @param query    a knex builder on `table`
 * @param columns  Set of the table's column names — only columns that exist are used
 */
function scope(query, table, columns, options) {
  var cfg = getMtConfig();
  var ctx = getMtContext();
  if (cfg.enabled) {
    var pairs = tenantPairs(cfg, ctx, columns);
    // a level with no tenant: nothing. Open levels: the pinned rows, and the
    // rows '*' at every level (everyone's) — read, never written through it.
    whereTenant(query, table, pairs, pairs ? pairs.columns : []);
    if (options && options.write) keepToPinned(query, table, pairs);
  }
  if (columns.has('isActive')) query.where(table + '.isActive', true);
  return query;
}

/**
 * A patch or delete through an open level: never the rows shared with
 * everyone, which it may only read (@xeplr/db does the same).
 */
function keepToPinned(query, table, pairs) {
  if (!pairs || !pairs.exact) return query;
  return query.whereNot(function() { var w = this; pairs.columns.forEach(function(c) { w.where(table + '.' + c, '*'); }); });
}

/** Is the current request's filter one with a level open? */
function writeScope(query, table, columns) {
  var cfg = getMtConfig();
  if (!cfg.enabled) return query;
  return keepToPinned(query, table, tenantPairs(cfg, getMtContext(), columns));
}

/**
 * The tenant ids for a new row. Throws — naming the header — when the request
 * does not carry one the app requires, like BaseModel's $beforeInsert.
 * @param shared  levels the table is shared at (its model's sharedLevels):
 *                stored '*' there, whatever the request says — even open.
 */
function stampTenant(row, columns, shared) {
  var cfg = getMtConfig();
  if (!cfg.enabled) return row;
  var ctx = getMtContext();
  for (var level = 1; level <= cfg.levels; level++) {
    var col = 'mtId' + level;
    if (!columns.has(col)) continue;
    if (shared && shared.indexOf(level) > -1) { row[col] = '*'; continue; }
    if (!ctx[col]) {
      var slot = cfg.slots['l' + level] || {};
      if (openLevels(ctx).indexOf(level) > -1) {
        var open = new Error('Refused: the request says "*" for ' + (slot.header || col) + ', so a new row has no ' + (slot.name || col) + ' to belong to — "*" only widens a read, never names the owner of a write.');
        open.status = 403;
        open.code = 'TENANT_OPEN_WRITE';
        throw open;
      }
      var err = new Error('Tenant context (' + col + ') is required — the request has no ' + (slot.header || col) + ' header');
      err.status = 400;
      throw err;
    }
    row[col] = ctx[col];
  }
  return row;
}

/** Audit columns for an insert or an update, where the table has them. */
function stampAudit(row, columns, user, isInsert) {
  var now = new Date();
  var who = user && (user.id || user.userId) ? String(user.id || user.userId).slice(0, 25) : null;
  if (isInsert) {
    if (columns.has('recordCreatedDate')) row.recordCreatedDate = now;
    if (columns.has('recordCreatedBy') && who) row.recordCreatedBy = who;
    if (columns.has('isActive')) row.isActive = true;
  }
  if (columns.has('recordModifiedDate')) row.recordModifiedDate = now;
  if (columns.has('recordModifiedBy') && who) row.recordModifiedBy = who;
  return row;
}

module.exports = { scope: scope, writeScope: writeScope, stampTenant: stampTenant, stampAudit: stampAudit };
