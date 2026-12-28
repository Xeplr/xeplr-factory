# @xeplr/factory — map

Server side of `@xeplr/ui-factory`: versioned screen documents (`factory_screens`), and records saved
to the entity's REAL table (one column per field), validated with the screen's own rules. Used by
apps made with `@xeplr/cli` (and their phone apps). Not a form renderer — the screen model itself
lives in `@xeplr/ui-factory/model` and is loaded from there.

## Where things are
- `index.js` — `init({knex | database, connection, models, filesDir, hooks})` builds the stores; `router()`, `stores()`, `publishScreens(docs)` → `{ published, updated, kept, refused }` (boot-time publish of shipped screens, as every tenant `'*'`, forms ordered by `orderForPublish()`), `registerModel()`, `table()`, `FactoryModel`, `migrationsDir`, `authMigrationsDir`, `API_NAMES`, `formApiName`, `catalog`
- `lib/router.js` — `createFactoryRouter(stores, {auth, access})`: every `/factory/*` route (list at top of file), `API_NAMES` (catalog names), `formApiName()` (per-form `'Save factory record: <key>'`), `requireApi()`, `sendError()`, `receive()` (multer, optional peer)
- `lib/catalog.js` — every route `createFactoryRouter` serves with its group (`factory:view|write|design`) and `label` (the `API_NAMES` row guarding it; auth 1.11 copies that row's grants), no menus; exported as `catalog`, registered with the host's auth by base-apis `createApp` routes `{ router, catalog }`. Same routes whatever the router's options
- `lib/screens.js` — `createScreensStore(knex)`: `published`, `draft`, `list`, `allPublished`, `saveDraft`, `publishDraft`, `forgetScreen`, `publishedOnTableAllTenants`, `touchedByOthers(key, userId)` (all tenants: a draft, or a publish by someone else), `discardDraft(key)`
- `lib/records.js` — `createRecordsStore()`: `resolve(screenKey)` (screen → table/columns), `get`, `list`, `save`, `remove` (soft), `publish()` (draft → version AND create/alter the table; `confirmDrop`/`confirmConvert`), `removeScreen`, `options`, `describeTable`, `tablesForPicker`, codes via `freeCode()`
- `lib/functions.js` — `createFunctionsStore()`: app functions a screen names — `rows`, `details`, `feed`, `recordDetails`, `suggest`, `fieldOptions` (a choice with `data.source: 'function'`, or a text field's `insertValues` — ui-factory `optionsSourceOf`, found by field name on the published screen; `ctx.values` = `dependsValuesOf(dependsOn, ?values)`, `ctx.signal` from `lib/stopWhenGone.js`), `buttonOptions`, `uploadLink` (a recorder's `uploadFrom`: a signed link for its whole video, cleaned by ui-factory `uploadLinkOf`; `POST /factory/upload-link/:key`, per screen), `press` (function + params come from the published screen only; on a list with no `source`, `pressedRow()` asks its `rowsFrom` again with `query.row` — that row is the record)
- `lib/hooks.js` — events by name (`beforeLoad/beforeSave/afterSave/beforeDelete/onError`) registered via `@xeplr/actions`; `eventsFor()`, `resolve()`, `reject()`, `refuseHookFiles()` (1.x hook files refused)
- `lib/files.js` — `createFilesStore(records, { models })`: file fields and button files in the tenant's `screens/` (dataDir); `dir(table)`/`inFolderOf()` — a table's `sharedLevels` (and, for the incoming scratch, open levels) are `'*'` → `_all`; `store`, `download`, `inside()` path check (table = the stored path's first segment), `safeName`/`safeSegment`. `test/shared-levels.test.js`
- `lib/entities.js` — `createEntitiesStore()`: `create(spec)` makes a new form's list + edit screens as drafts
- `lib/factoryModel.js` — `FactoryModel` (per-field `set`/`get`), `createModels()`; `lib/table.js` — `scopedTable()` behind `factory.table()`
- `lib/designs.js` — `createDesignsStore(knex)`: MESSAGE DESIGNS in `factory_designs` by kind (`KINDS`: `slack` → ui-factory `validateSlack`, `text` → `validateText` (1.29+)); `list/get/save/remove/checked(kind, …)`, tenancy via `tenancy.js`. Exported as `factory.designs()`
- `lib/designRoutes.js` — `mountDesignRoutes()` → `mountKind()` per `KINDS` entry: `/factory/<kind>/designs|calls|channels|test` — PLAIN JSON (ui-factory `createDesignApi` reads it), not `{dataArray}`; channels = `@xeplr/connections` `slackChannels.find`, test = `TESTS[kind]`: slack → `slack-send`, text → `notify` (sender `slack`, actions 2.9) — the host registers them; `ASKED` codes → 400, else 502; `options.samples(req, kind)`
- `lib/designFunctions.js` — `designFunctions(designsOf, { kind, list, remove?, usedBy?, when? })`: listRows + delete button for a designs list screen; `factory.designFunctions(opts)`
- `lib/uploadLinkFunction.js` — `uploadLinkFunction({ name, connection, folder?, fileName?, expiresIn? })`: a ready `uploadLink` function (a recorder's `uploadFrom`) — opens the saved connection (`@xeplr/connections` `resolveConnection`; `connection` an id or `(ctx) => id`); an S3 one is signed with `@xeplr/actions` `s3-upload-link` (2.19+), a Google Drive one (`storageOf`: key / clientId / refreshToken) gets `drive-upload-link` (2.19.3+) with `ctx.query.origin` (the router passes the request's `Origin`; `functions.js` `originOf`); `factory.uploadLinkFunction(opts)`. Test: `test/uploadLinkFunction.test.js`
- `lib/tenancy.js` — raw-knex tenancy: `scope()` (mtIdN = current or `'*'`, `isActive`; an open level via db `openLevels`: `tenantPairs()` skips it, then db `whereTenant` — pinned exact or everyone's rows; `{ write: true }` / `writeScope()` keep patches off everyone's rows), `stampTenant(row, cols, shared)` (open level → 403 `TENANT_OPEN_WRITE`; a model's `sharedLevels` → `'*'` there, never refused), `stampAudit()`. Needs `@xeplr/db` ≥ 1.3; `test/open-level.test.js` (SQL only, no DB)
- `lib/model.js` — `load()`: `import('@xeplr/ui-factory/model')` once (ESM from CJS)
- `migrations/` (factory_screens, factory_designs), `migrations-auth/` (apis rows for every route), `bin/migrate.js`

## Flow
- Save a record: `POST /factory/records/:key/save` → `auth.write(saveRecord, PER_FORM)` → `records.save()` → `resolve(key)` (published screen → table, real columns) → `beforeSave` event → `applySchema` (schema-handler) → `stampTenant`/`stampAudit` → insert/update → `afterSave`.
- Publish: `POST /factory/screens/:key/publish` → `records.publish()` → model validation → ALTER/CREATE table → `screens.publishDraft()`.
- Button: `POST /factory/buttons/:key/:button` → `functions.press()` → record read in caller's company → the registered function.

## To change X, edit Y
- A new route → `lib/router.js` (+ `API_NAMES`) + its line in `lib/catalog.js` (`test/catalog.test.js` fails otherwise) + `migrations-auth/000N_*.sql` (group + role mappings) in the same change
- How a record is validated/written → `lib/records.js` → `save()`
- Column types / table changes on publish → `lib/records.js` → `publish()`, `checkTable()`
- What a screen document may contain → `@xeplr/ui-factory` model, not here
- A new function kind (`event`) for controls → `lib/functions.js`
- Event names / order → `lib/hooks.js` → `BY_OPERATION`, `EVENT_KEYS`
- Tenancy on entity tables → `lib/tenancy.js`
- Upload limits / folders → `lib/files.js`
- A new message designer → a `KINDS` entry in `lib/designs.js` (routes follow) + a `TESTS` entry in `lib/designRoutes.js` + its seven lines in `lib/catalog.js` (same API names, no new migrations-auth rows); sending stays in `@xeplr/actions`
- Getter/setter shaping → `lib/factoryModel.js`

## Rules and traps
- Table and column names come only from a PUBLISHED screen, checked against real columns, never from the request (`records.js`, `functions.js`).
- Entity tables are raw knex: tenancy is applied by hand in `lib/tenancy.js` — any new query must go through `scope()`/`stampTenant()` or `factory.table()`.
- Delete is soft (`isActive = false`).
- `API_NAMES` strings must match `migrations-auth` rows exactly; change both together.
- `init()` needs `knex` or a DB name; it does not run migrations itself — the host applies `migrationsDir`.
- `publishScreens()` updates a published screen from its file ONLY when `screens.touchedByOthers(id, user)` is false — checked across ALL tenants, because a company's own version has a higher number than `'*'`'s and a shared update would otherwise outrank it. Same document (`sameDocument`, key-sorted JSON) → kept. A publish that throws (column dropped) → `discardDraft`, listed in `refused`, boot goes on.
- `multer` is an optional peer: file routes need it installed.
- Never write send code in `designRoutes.js`: a test goes through the real sending step (`slack-send`, `notify`), so test == real send.

## Test
- `npm test` (`node --test test/*.test.js`). Needs a Postgres reachable via standard libpq env (`PGHOST=localhost PGPORT=5432 PGUSER=vikasbhandari`); creates throwaway DBs; skipped (reported) without one.
- `factory.test.js` routes/publish/records; `functions.test.js` rows/buttons; `events.test.js` events; `files.test.js` uploads (sets `XEPLR_DATA_DIR`); `table.test.js` `factory.table()`; `stepper.test.js` stepper screens (every step's fields saved); `tagsChecklist.test.js` tag fields, button checklists, caller access in function context; `boot.test.js` `publishScreens` + routes guarded by the access catalog (tenancy on). `catalog.test.js` (catalog == real router, via devDep `@xeplr/auth` `catalogCheck`; the RegExp file route maps to `/factory/files/*`) needs no DB. `designs.test.js` (slack and text design routes, real Postgres + connections + `slack-send` / `notify` against a local fake Slack), `designAccess.test.js` (`migrations-auth` over auth's own migrations: roles).
