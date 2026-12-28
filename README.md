# @xeplr/factory

**The server side of [`@xeplr/ui-factory`](https://www.npmjs.com/package/@xeplr/ui-factory).** It keeps versioned screen designs, and saves the records those screens create into **real tables** — one table per entity, one column per field — with the screen's own validation.

```sql
select e."firstName", d."name", e."startDate"
from employees e join departments d on d.id = e."departmentId"
where e."isActive"
```

Records are never stored as JSON. Every entity is an ordinary table your reports can query.

## How the pieces fit

| what | where |
|---|---|
| Screen designs (layout, labels, validation, styles) | `factory_screens` — one row per screen per version, draft or published |
| Records | the entity's own table: `employees`, `departments`, … |
| Creating and changing those tables | **Publish** — directly, in the publish transaction; dropping a column needs confirmation |
| Forms, lists, the designer | `@xeplr/ui-factory` in the browser, talking to these routes |
| Anything an entity needs beyond save / get / delete | functions named in the screen's [events](#events--the-apps-code-picked-by-name-in-the-screen) |

## Install

```sh
npm i @xeplr/factory @xeplr/ui-factory
```

Node 22.12 or later. Peer: `express`.

```js
var factory = require('@xeplr/factory')

await factory.init({ knex: appKnex })               // the app database — the entity tables live here
// or: await factory.init({ database: 'myapp', connection: process.env.APP_CONNECTION })

app.use(factory.router({ access: true, auth: auth.mtMembershipGate }))
// or per area: factory.router({ access: true, auth: { view, write, design } })
```

Mount it after `mtMiddleware()`: every query is scoped to the request's tenant (`mtId1…`), exactly like `BaseModel`. An app without tenancy (no `registerMTs`) gets no tenant filter. A level the request leaves **open** with `'*'` (`@xeplr/db`, *An open level*) is not filtered while another level of the table is pinned to a real id, and then the pinned levels match that id only, plus the rows `'*'` at every level (shared with everyone), which are read but never patched or deleted that way. Every level open → only those shared rows; a level left out → no rows. Saving a new record with a level open is refused, `403 TENANT_OPEN_WRITE`, and so is a file, whose folder needs every level.

Once:

```sh
DB_FACTORY=myapp xeplr-factory-migrate up        # creates factory_screens
```

or, in an app that runs its own migrations, put `factory.migrationsDir` first in its `sqlMigrator.up`. Add `factory.authMigrationsDir` (`node_modules/@xeplr/factory/migrations-auth`) to `XEPLR_AUTH_MIGRATIONS` for the route permissions.

### Access

Every route is a row in the auth database's `apis` catalog — `factory:view` (screens, records, options), `factory:write` (save, delete records), `factory:design` (drafts, new forms, **publish — which changes tables**) — granted to Super Admin and CompanyAdmin (all), Creator (view, write) and Viewer (view).

With `{ access: true }` each route answers only a caller whose `req.access.apis` (put on the request by the auth gate, from `/auth/api/me`) names it; anyone else gets 403 `Access denied: Publish factory screen`. A request with no `req.access` at all is refused too — the router is then mounted where no gate ran. The names are `factory.API_NAMES`.

**One form's records.** `Save factory record` lets a role save records on *every* published screen. To let a role add one form's records and nobody else's, grant the same name **for that screen**: `Save factory record: movement_edit` (`factory.formApiName(name, screenKey)`). The record routes — list, get, save, delete and a file field's upload — each accept either their own name or their name for the screen in the URL. The app adds those rows to `apis` and grants them; nothing else opens per form (publishing, buttons and rows keep their one name).

```sql
INSERT INTO "apis" (id, name, "apiGroup", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), 'Save factory record: movement_edit', 'factory:write', true, '*', now(), now()
WHERE NOT EXISTS (SELECT 1 FROM "apis" a WHERE a.name = 'Save factory record: movement_edit');
```

The two file routes add no rows of their own: a file field's value is a record's value, so uploading one is `Save factory record` and reading it back is `Get factory record`. Nothing new to migrate.

The functions a screen's controls name have two rows (migration 0006): `List factory rows` (`factory:view` — a list's worked-out rows and a cell's hover box, to everyone who reads records) and `Press factory button` (`factory:write` — to everyone who writes them). What a button may then do is its function's to decide: it is given the caller.

### Every route is registered

`factory.catalog` lists every route `router()` serves, with its group — the groups above, the ones `migrations-auth/` already grants. Mount the two together with `@xeplr/base-apis` 3.3 and each route is registered with the app's own auth under the app's own prefix (Taskie mounts at `/api`, BI at `/factory`):

```js
routes: { '/api': { router: factory.router({ access: true, auth: { view, write, design } }), catalog: factory.catalog } }
```

Auth adds the rows it lacks mapped to Super Admin only; the app grants the groups to its roles (its `migrations-auth/`, or the Access Matrix). A route's group is that of the row that guards it (`factory.API_NAMES`). The router serves the same routes whatever its options — `access` and `auth` change who passes, never which routes exist — so the catalog is the full set. `test/catalog.test.js` lists the real router and fails when the two differ.

| group | routes |
|---|---|
| `factory:view` | `GET /factory/screens`, `/factory/screens/:key`, `/factory/tables`, `/factory/options/:table`, `/factory/fields/:key/:field/options`, `/factory/records/:key`, `/factory/records/:key/:id`, `/factory/rows/:key`, `/factory/rows/:key/details`, `/factory/feed/:key`, `/factory/details/:key`, `/factory/suggest/:key`, `/factory/files/*` |
| `factory:write` | `POST /factory/records/:key/save`, `/factory/records/:key/delete`, `/factory/files/:key/:field`, `/factory/buttons/:key/:button`, `/factory/buttons/:key/:button/files`, `/factory/upload-link/:key`; `GET /factory/buttons/:key/:button/options` |
| `factory:design` | `PUT /factory/screens/:key/draft`; `POST /factory/screens/:key/publish`, `/factory/entities`; `GET /factory/functions`; `DELETE /factory/screens/:key` |

Each route also carries `label`, the `apis` row that guards it today (`factory.API_NAMES`, e.g. `Delete factory form`): auth 1.11 gives a new path row exactly that row's role grants rather than the whole group's, since hosts grant rows unevenly inside a group. The test checks each label is a `migrations-auth/` row in the route's group.

No menus: the app names its own screens.

| export | what |
|---|---|
| `router(options)` | the routes below |
| `catalog` | `{ source: '@xeplr/factory', groups, routes, menus }` — every route `router()` serves, by group |
| `API_NAMES`, `formApiName()` | the `apis` row names each route checks with `{ access: true }` |
| `migrationsDir`, `authMigrationsDir` | `factory_screens`; the access rows |

### The screens an app ships with

```js
await factory.publishScreens([require('./screens/task/task-edit.screen.json'), require('./screens/task/task-list.screen.json')])
```

At startup, for each screen:

- **Never published:** it is published, and its table is created.
- **Published from the file, and nobody has touched it since:** when the file has changed, the new file is published. A restart is how a changed screen reaches every server.
- **Kept as it is** when anyone has published a version of their own or left a draft, in any company. A restart never puts a file back over a design someone changed.
- **Refused, not failed,** when the new file would be destructive (it drops a column that holds data). The draft is discarded and the app starts with the published version.

```js
var r = await factory.publishScreens(docs)
// { published: [ids], updated: [ids], kept: [ids], refused: [{ id, reason }] }
```

Log `updated` and `refused`, so a refused screen is seen. Screens are ordered for you: a table comes before the dropdowns that point at it, and lists come last. They are published for every tenant (`'*'`); a company's own later version wins for that company.

## A new entity, start to finish

Usually done by Claude from a request like *"a form for farming departments with name, region and head"*:

```sh
npx xeplr-factory screens farming-department.entity.json -o src/screens/farming-department
```

Save the two screens as drafts and **Publish** them (from the designer, or `PUT …/draft` then `POST …/publish`). **Publishing creates the table** — no migration files. Nothing else to deploy: the routes below serve every screen by its id.

## Changing a form later

Edit the draft and publish again. The table is compared with the screen **as the table really is** in the database, and changed in the same transaction that publishes — both happen or neither:

| change | on publish |
|---|---|
| new field | `ADD COLUMN` |
| wider (varchar 80 → 120, varchar → text, integer → numeric) | `ALTER COLUMN … TYPE` |
| narrower, a foreign key moved, timestamp → date | **refused** (409), nothing runs |
| a field that changed kind (text → number, date, yes/no; number → text; decimal → whole) | **a conversion.** Every saved value is checked first, across every company: if any will not fit, 409 with `wontFit: [{ column, from, to, failing, samples }]` and nothing runs. If all fit, it **asks first** (409 with `convert: [{ column, from, to, records }]`); publish again with `{ "confirmConvert": ["age"] }` to `ALTER … TYPE … USING`, blanks becoming NULL |
| field removed | **asks first** (409 with `confirm: [{ column, records }]`); publish again with `{ "confirmDrop": ["phone"] }` to `DROP COLUMN` — the column and all its values, for every company |
| a column no screen created, or one another company's screen still uses | never dropped (reported in `keep`) |
| field renamed | field names that are already columns are **locked** in the designer (`lockedNames`) — a rename would drop the old column's data |

The database user needs permission to create and alter tables in the app database. `npx xeplr-factory migration edit.screen.json` previews the SQL without running it.

## Columns

| control | column |
|---|---|
| text | `varchar(maxLength)` (255 without one) |
| textarea | `text` |
| number | `integer` if whole numbers only, else `numeric` |
| date | `date` |
| date & time | `timestamp` |
| checkbox | `boolean NOT NULL DEFAULT false` |
| dropdown / radio from a table | `varchar(25) REFERENCES "<table>"("id")` — a real foreign key |
| dropdown / radio with fixed options | `varchar(50)` |
| multi-select | `text` — every chosen id, joined by commas |
| file | `varchar(255)` — the stored file's path, not its bytes |
| stepper, label | **no column** — they hold no value |

Plus every xeplr table's `id`, `isActive`, `mtId1–4`, `recordCreated/Modified Date/By`. A table a dropdown, radio or multi-select reads needs an `id` and a `name` column.

A **stepper** is a way through one form, not several forms. The step a field sits on is `node.step` beside its `x/y/w/h` — nothing a table knows about — so every field is a column, is checked and is saved whichever step is showing, including a step nobody opened. Holding back at a step until its own fields are filled in is the browser's job; a save that arrives without a required field on a later step is refused here like any other, naming that field.

**Two of them do not go into their column as they are read**, and the conversion is `@xeplr/ui-factory`'s (`toDbValue` / `fromDbValue`), so the browser and the server cannot drift apart:

| | on the wire | in the column |
|---|---|---|
| multi-select | `["soil", "water"]` | `soil,water` — one column, so an option id may not contain a comma |
| date & time | `"2026-10-01T09:30"` | `timestamp`, read back **as text**, like a `date`: no timezone may move the moment that was typed in |

A choice from a **fixed** list is checked against that list on the server too — `@xeplr/schema-handler`'s `options` compares one value, so it covers a dropdown and a radio but cannot check a multi-select's array. An id nobody offered is 400, naming the field. Options that come from a table are left to the column's foreign key.

A **dependent dropdown** — `data.filterBy: { field, column }`, a defect sub type narrowed by the failure type chosen above it — is checked too: the chosen row, read in this company's scope, must hold in `column` the value saved in `field`. A pair that does not belong, or a sub type with nothing chosen above it, is 400 on the field. Publishing a screen whose `column` the options' table does not have is 422, naming it.

## Files

A **file** field stores one thing in its column: the path the upload answered with — or, with `multiple`, several paths in one `text` column, comma separated, read back as a list (its `maxFiles` is checked on save like any rule). The bytes live in the folder of the tenant the request is for, under **`XEPLR_DATA_DIR`** (required — `@xeplr/actions`' `requiredEnv`; the app calls `registerApplication()`), in `screens/`, a folder per table:

```
<XEPLR_DATA_DIR>/<app>/<mtId1>/<mtId2>/screens/<table>/<id>__<name>     column: surveys/9f3c…__Field_notes.txt
```

The id in front keeps two people's `scan.pdf` apart; the name after `__` is what the form shows and what the download is called (`fileLabel()` in `@xeplr/ui-factory` reads it, on both sides). A name is reduced to letters, digits, dot, dash and underscore — nothing that could become a directory of its own.

**From 2.x (3.0.0):** `filesDir` and `FACTORY_FILES_DIR` are gone — `init()` refuses `filesDir`, because a folder named for the app puts every company's files side by side. Uploading needs **`multer`** (`npm i multer`) — an optional peer, loaded on the first upload, so an app with no file fields never installs it.

**The field's own rules decide, and the extension is the authority.** `POST /factory/files/:key/:field` looks the screen up, finds that `file` field, and checks the file against *its* `accept` (a list of extensions) and `maxSize` (megabytes) — 400 either way, with the field's label in the message. A browser's content type is the sender's word for it and is not consulted at all. Anything refused is deleted, not left in a corner of the disk.

**Nothing is served from the disk.** There is no static directory: the only way back out is `GET /factory/files/<path>`, behind the same guard as reading a record. The path is resolved inside the **reader's own** `screens/` folder and anything that climbs out of it is refused (400); a path with nothing at it is 404. **Another company's path is 404 as well** — it is read in this company's folder, where it names nothing — so a path is not a permission just because someone has it.

**A button's files** (its `ask.file`) are uploaded before the press to `POST /factory/buttons/:key/:button/files`, checked against `ask.file`'s `accept` and `maxSize` from the published screen, and kept in a folder of their own — the button's, and inside it the person's:

```
<XEPLR_DATA_DIR>/<app>/<mtId1>/<mtId2>/screens/<table>/_buttons/<button id>/<user id>/<id>__<name>
```

The press then names them (`files`). Only paths **this person stored for this button** are taken — another field's file, another button's, another person's, or one that climbs out is refused (400) before the function runs. `required`, `multiple` and `maxFiles` are checked again. The function gets the paths as `input.files` and `system.files` = `[{ path, name, size, fullPath }]` to read the bytes from.

**A button on a feed's entry** (a feed's `entryButtons`, @xeplr/ui-factory) is pressed with `{ id, entry }` — the record, and the entry's id. Before the function runs, the feed's function (`entriesFrom`) is asked again for the record, and the press is refused — 400 without `entry`, 409 when that entry is gone or no longer offers the button (`entry.buttons`). The function gets the entry, as the feed draws it, in `system.entry` (null for every other button).

One limit worth knowing: within a company the route checks **access, not ownership** — a caller who may read that table's records may fetch any of its stored paths. And a file whose record is deleted, or whose value is replaced, stays on disk; tidying those up is the app's to schedule.

## Events — the app's code, picked by name in the screen

> **A tag field** (an autocomplete with `multiple: true`) has **no column**: its chips — `[{ value, label, sub?, image?, fill?, qty? }]`, checked first (at most `maxTags`, a `value` each, a whole `qty` with `quantity`; 400 on that field otherwise) — reach `beforeSave` and `afterSave` as `ctx.values.<name>` and are never written. What to keep of them (a row per product in a table of its own) is the app's, usually in `afterSave`, where `ctx.result.id` is the saved record.

When an entity needs more than the generic save — a code worked out on save, an email after, a list only managers see — write a **function**, register it with `@xeplr/actions` under the **event** it is for, and name it in the screen:

```js
// functions/employees.js — loaded once at startup
var { register } = require('@xeplr/actions')

register({
  name: 'checkSalaryBand', event: 'beforeSave',
  description: 'Refuses a salary outside the grade band',
  execute: function(ctx) {
    if (ctx.values.salary > 200000) ctx.reject('Above the band for this grade', { field: 'salary' })
    return Object.assign({}, ctx.values, { employeeCode: String(ctx.values.employeeCode).toUpperCase() })
  }
})
register({ name: 'notifyHR', event: 'afterSave', execute: async function(ctx) { if (ctx.isNew) await mail.welcome(ctx.result) } })
register({ name: 'ownDepartmentOnly', event: 'beforeLoad', execute: function(ctx) { if (!ctx.user.isManager) ctx.query.where('employees.departmentId', ctx.user.departmentId) } })
```

```json
"events": { "beforeSave": "checkSalaryBand", "afterSave": "notifyHR", "beforeLoad": "ownDepartmentOnly" }
```

The designer offers each event the functions written for it (`GET /factory/functions`); a screen saved by hand or by Claude names them the same way.

| event | runs | `ctx` adds | return |
|---|---|---|---|
| `beforeLoad` | before the list, and one record for Edit, are read | `query` (knex — narrow it), `id` / `many` | nothing, or a new query |
| `beforeSave` | before create and update — the screen's rules then check what it returns | `values`, `isNew`, `previous` (update) | the values to save, or nothing |
| `afterSave` | once saved | `result` (the saved row) | ignored. If it throws, the save **still happened**: it is logged and `onError` is told |
| `beforeDelete` | before a delete (`isActive = false`) | `previous` | nothing |
| `onError` | when loading, saving or deleting failed | `error` | ignored — the original error is still the response |

Anywhere, `ctx.reject(message, { field })` stops with a 422 whose message the form shows **on that field**.

**The rules:**

- **One way.** The screen is the one place that says what runs — one function per event, named there. There are no hook files beside it.
- **Every event runs on the server.** A rule in the browser is one a person can skip.
- **A list screen runs the events of the screen it edits in**, so one set covers an entity.
- **Nothing fails quietly.** Publishing refuses a screen that names a function nobody registered, or one written for another event — by name (422, `body.missingFunctions`). A function that later stops being registered fails the operation with its name (500), rather than saving without its rule.
- `@xeplr/actions` (`^1.4.0`) is a **peer** dependency: the app's one registry, shared with `@xeplr/workflow-engine`, whose flows pick `decide` functions from it the same way. An app whose screens name no functions does not need it.

`ctx` always holds:

| field | |
|---|---|
| `op`, `screenKey`, `screen`, `table` | what is running, and the published screen |
| `user`, `tenant` | `req.user` and the request's `mtId1…` |
| `knex` | the app database — for your own queries |
| `db()` | `factory.table()` on this form's table: this company, active rows, audit, the model |
| `input` | what the UI sent, read-only |
| `id` | the record; `null` for a new record or a list |
| `reject(message, { field })` | refuse, with the message on a field |

## Buttons and worked-out lists — functions a screen's controls name

Beyond its events, a screen's **controls** can name functions too — each
registered with `@xeplr/actions` and an `event` saying what it is for:

| event | named in | runs on | is given | returns |
|---|---|---|---|---|
| `listRows` | a list's `rowsFrom` | `GET /factory/rows/:screen` | `ctx.query` (`{ q, filter, pick, kpi, from, to }` — what was typed; the list's dropdown (`pick`, a list with `props.pick` only), as chosen, `''` at first; the chip: always one of the list's own, the first when none or an unknown one is asked; the KPI card clicked: one of the list's own `kpis` or `''`; the date range's days, `YYYY-MM-DD`, `''` for an open end — a range that is not two real days in order is refused, 400), `ctx.node`, `ctx.user`, `ctx.tenant`, `ctx.db(table)`, `ctx.knex` | rows, or `{ rows, counts: { chipKey: n }, kpis: { cardKey: n }, pick: { options: [{ key, label }], value } }` — a list with several dropdowns (`props.pick` as `[{ key, label }]`) is given `ctx.query.pick` as `{ key: choice }` and answers `pick: { key: { options, value } }` |
| `rowDetails` | a list column's `details` | `GET /factory/rows/:screen/details` | `ctx.id` (the row), `ctx.column`, and the same | `[{ text, sub?, at?, open? }]` (at most 50) |
| `suggest` | an autocomplete field's `suggestFrom` | `GET /factory/suggest/:screen` | `ctx.query` (`{ q }` — what was typed, trimmed, at most 200 characters; never asked below the field's `minChars`, default 2), `ctx.node`, `ctx.user`, `ctx.tenant`, `ctx.db(table)`, `ctx.knex` | `[{ value, label?, sub?, image?, fill? }]` — at most 20 are sent; one without a `value` is dropped, `fill` keeps plain values |
| `fieldOptions` | a dropdown / radio / multi-select whose `data` is `{ "source": "function", "function": "<name>" }` (ui-factory ≥ 1.39) — for options not in one of the app's tables | `GET /factory/fields/:screen/:field/options` | `ctx.field` (its name), `ctx.node`, `ctx.user`, `ctx.access`, `ctx.tenant`, `ctx.db(table)`, `ctx.knex`; `ctx.values` — with `"dependsOn": ["connectionInfoId"]` (ui-factory ≥ 1.43), those fields' values and nothing else (plain values only; `{}` when none); `ctx.signal`, aborted when the caller leaves: pass it to what you read | `[{ id, name }]` — a name alone (or a bare string) is its own id; repeats and extra keys dropped, at most 500. The column is text (200). Publishing refuses a screen whose function is not registered for `fieldOptions` |
| `feedEntries` | a feed's `entriesFrom` | `GET /factory/feed/:screen` | `ctx.record` and `ctx.id` (the record the screen is about — read here, this company's and active; another company's id is a 404 before the function runs), `ctx.node`, `ctx.user`, `ctx.tenant`, `ctx.db(table)`, `ctx.knex` | `[{ id, kind: 'comment' \| 'event', text, author?: { name, badge? }, at?, files?: [{ path, name? }], sub? }]` or `{ entries }` — cleaned by `entriesOf`: no id, a repeated id or nothing to show is dropped, at most 500 |
| `recordDetails` | a details panel's `detailsFrom` | `GET /factory/details/:screen` | `ctx.record`, `ctx.id` (read as for a feed), `ctx.query.more` (true when "More" was pressed), `ctx.node`, and the same | `{ sections: [{ title?, rows?: [{ label?, text, href?, tone? }], items?: [{ src?, name?, detail?, qty? }] }], more? }` — cleaned by `detailsOf`: empty rows and sections dropped, a link other than http(s) / tel: / mailto: dropped |
| `buttonOptions` | a checklist's or a choice's `optionsFrom` (ask fields) | `GET /factory/buttons/:screen/:button/options` (the popup, as it opens) — and again on the press | what a press gets (`ctx.record`, `ctx.id`, `ctx.user`, `ctx.access`, `ctx.button`, `ctx.db(table)`, `ctx.knex`, `ctx.tenant`, `ctx.reject`) and `ctx.field` (the ask field) | `[{ id, label?, sub?, image? }]` — at most 200; one without an `id` is dropped, `label` falls back to the id |
| `uploadLink` | a recorder's `uploadFrom` (ui-factory: the whole video straight to storage from the browser) | `POST /factory/upload-link/:screen` | `ctx.query` (`{ contentType, bytes, origin }` — the video's type, trimmed, at most 100 characters; its size, a whole number or `null`; the asking page, `scheme://host[:port]` from the request's `Origin` header, or `null`), `ctx.node`, `ctx.user`, `ctx.access`, `ctx.tenant`, `ctx.db(table)`, `ctx.knex` | `{ url, method?, headers?, key? }` — a signed link, e.g. `@xeplr/actions` `s3-upload-link`'s output; cleaned by ui-factory `uploadLinkOf` (http(s) only, PUT or POST, text headers); no usable link → 502, and the recorder sends its pieces the usual way. Where the video may go is the function's to decide (it is given the caller) |
| `button` | a button's `action` | `POST /factory/buttons/:screen/:button` | `input`: the button's `params` from the screen, `note` when it asks for one, `files` (stored paths) when its `ask.file` takes them, and each of its `ask.fields` under its name (checked against the published button — required, number, min, max; a checklist's ids, or a fed choice's value, against what its `optionsFrom` offers for this record **now** — 400 with `fields` otherwise; `params` always win) — checked against the function's `inputSchema`; `system`: `{ record, id, user, access, tenant, knex, db, screen, screenKey, button, files, reject }` (`files`: `[{ path, name, size, fullPath }]`) | `{ message? }` — shown to the person |

- **A ready-made `uploadLink` function, for an S3 bucket or a Google Drive folder:** `factory.uploadLinkFunction({ name, connection, folder?, fileName?, expiresIn? })` gives `{ name, event: 'uploadLink', execute }` to register with `@xeplr/actions`. `connection` is a saved S3 or Google Drive connection's id (`@xeplr/connections`, Settings → Connections), or `(ctx) => id` — e.g. the bucket the person's own record keeps; `folder` a string or `(ctx) => string` under the connection's own folder; `fileName` `(ctx) => string`, by default the caller's id with `.webm` or `.mp4` from `ctx.query.contentType`; `expiresIn` seconds, 3600 by default. It opens the connection here (the browser never sees the key) and signs with `@xeplr/actions` `s3-upload-link` (**2.19** or later, with `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` installed): one PUT, of that type and, when the recorder says it, that size. A missing or unopenable connection, or one that is neither, gives no link.
- **A Google Drive connection** (a service account's shared drive, or Sign in with Google: told apart by what its login holds) gets `@xeplr/actions` `drive-upload-link`'s link (**2.19.3** or later): Google's resumable upload, opened here with the connection's sign-in and `ctx.query.origin`, the page that asked — Google lets a browser page read its answer only for a session opened with that page's address. Drive has one folder per connection, so `folder`, when given, goes in front of the name (`<folder> — <name>`); the answered `key` is the file's name. Google keeps the address a week (`expiresIn` is S3's). After the upload, `actions.builtins.driveUploadLink.fileNamed(connection, name)` gives the file Google made (`id`, `webViewLink`).

  ```js
  actions.register(factory.uploadLinkFunction({ name: 'interviewUploadLink',
    connection: async (ctx) => (await interviewOf(ctx.user)).storageId, folder: 'interviews' }))
  ```

- **Every one is given the caller's access** — `ctx.access` (a button's `system.access`): the auth gate's `req.access`, `{ roles, apis }`, frozen, or `null` when there is none. A button only some people may press — Reopen, for admins — checks it, because roles are on the access, not on the user: `if (!system.access || system.access.roles.indexOf('Super Admin') === -1) system.reject('Only an admin can reopen it')`. The screen's events (`beforeSave`, `afterSave`, …) get `ctx.access` too.
- **A checklist in a button's popup** (`ask.fields` `type: "checklist"`, `optionsFrom`): the popup asks the options route as it opens; the press asks the function again and refuses an id it no longer offers (400 on that field) — a product already back cannot be ticked by sending the request. The button's function takes it as an `array` input.
- **A choice fed by a function** (`type: "choice"`, `optionsFrom` instead of `options` — the customer to merge into this one) works the same way: one value, which must be one the function offers now; the function takes it as a `string` input.
- **The function and its parameters come from the published screen, never the request.** A press names a button by id and carries the record's id, the note and the files it stored first; anything else in the body is ignored. A list request carries the search and the chip.
- **The record decides.** A button acts on one record of the screen's table (`source`), read here — this company, active rows; another company's id is 404. Its `when` / `disabledWhen` are checked again on that row, so a hidden or greyed-out button pressed by hand is refused (409, "does not apply to this record now").
- **A list without a table** (no `source`; its rows from `rowsFrom` — runs of a workflow, rows in another database) can still have row buttons (`rowMenu`). The row a press acts on is the one the list's own function gives for that id **now**: it is asked again with `ctx.query.row` set to the id (so a function that pages can answer for just that row), and the press is refused — 404 when the row is not among its answer (another company's, or gone), 409 when the button's `when` / `disabledWhen` no longer allow it. The function gets that row as `system.record`. Such a button takes no files. Any other button on a screen without a table is still refused (409).
- **Runs through `runAction`**, so `inputSchema` checks the parameters exactly as a job or a workflow step's are (`options` = values allowed). `reject(message, { field })` refuses with a 422 like a form rule.
- **Publishing checks them.** A screen whose controls name a function nobody registered, one registered for another event, or a button whose parameters its function does not take (one it does not take, a required one missing, a value outside `options`, a note it has no input for) is refused, saying which (`body.missingFunctions`, each with `at`: `nodes[2].props.buttons[1].action`).
- Needs `@xeplr/ui-factory` **1.9.0** or later for feeds, details, a list on a record's screen, rows fields and fed choices; **1.8.12** or later for checklists and tag fields; **1.8.7** or later — the model that knows buttons, function-fed lists with KPI cards and a date range, a button's `ask.fields` and `ask.file`, and fields holding several files.
- `GET /factory/functions` lists each function's `inputSchema` (names, types, `required`, `options`, descriptions — never code), so the designer offers a button's parameters.

### From 1.x

1.x attached **hook files** per screen (`init({ hooks })`, `registerHooks`, `save.before` / `get.after` / `override`). 2.0 removes them, and passing them **stops startup** with a message saying so — a rule that silently stopped running would be worse. Move each hook into a registered function and name it in the screen's events: `save.before` → `beforeSave`, `save.after` → `afterSave`, `get.before` → `beforeLoad`, `delete.before` → `beforeDelete`, `error` → `onError`. `get.after` and `override` have no event: shape a record with the table's model (`FactoryModel`) instead.

## Models

How a form's values are shaped between your code and its table — like Sequelize's getters and setters. One file per form (`api/screens/task/task.model.js`):

```js
var { FactoryModel } = require('@xeplr/factory')

class TaskModel extends FactoryModel {
  static table = 'tasks'
  static fields = {
    tags: {
      set: (value) => (Array.isArray(value) ? value.join(',') : value),   // before it is written
      get: (value) => (value ? value.split(',') : [])                     // after it is read
    }
  }
  // More than one field at a time: override and call super.
  static toDb(values) { return super.toDb(values) }
  static fromDb(row) { return super.fromDb(row) }
}

await factory.init({ knex, models: [TaskModel] })     // or factory.registerModel(TaskModel)
```

Every path uses it: the screens' routes (setters after `beforeSave` and before the screen's rules; getters as records are read) and `factory.table()`. A table with no model is left as it is. **Models shape data; events decide behaviour.**

**A table shared at a tenancy level** says so on its model: `static sharedLevels = [1]`. Its rows store `'*'` at that level whoever writes them, so they belong to the levels below. With levels (studio, project), a project's tasks are stamped (`'*'`, project), and every studio on the project and its client read the same rows. The client sends studio `'*'` (an open level), and their writes are not refused, because the table names no studio. Its files are kept in the folder with `'*'` there (`<root>/<app>/_all/<project>/screens/…`). Reads are unchanged: each level matches the request's value OR `'*'` already. A level not 1–4 stops startup.

## Your own queries: `factory.table()`

The form tables are ordinary tables, so plain `knex('tasks')` works — but then the factory's rules are yours to remember. `factory.table()` is knex with them applied:

```js
var open = await factory.table('tasks').where({ status: 'todo' })             // this company's active rows, through the getters
await factory.table('tasks', { user: req.user }).insert({ title: 'Plant seeds' })   // id, company, audit filled in; setters
await factory.table('tasks', { user: req.user }).where({ id }).update({ status: 'done' })   // audit; cannot change the company
await factory.table('tasks').where({ id }).del()                              // soft: isActive = false
```

Everything else is knex (`join`, `orderBy`, `count`, `first` …). Inside a hook it is `ctx.db()`. Use plain `knex('tasks')` only for work that must see every company.

## Routes

All under `/factory`; responses are xeplr's `{ code, message, error, dataArray }`.

| route | does |
|---|---|
| `GET /factory/screens` | every screen: latest published version, draft waiting? |
| `GET /factory/screens/:key` | latest published (`?draft=true` for the draft), with `lockedNames` |
| `PUT /factory/screens/:key/draft` | save the draft `{ document }` — refused (422) if it does not validate |
| `POST /factory/screens/:key/publish` | draft → next version, table created / changed to match; `{ confirmDrop }` to allow dropping columns, `{ confirmConvert }` to allow converting them |
| `POST /factory/entities` | a new form `{ key, label? }` — the key (`farming_department`) names the screens and the table and is fixed once published; the label is what people see: its list and edit screens as drafts, with a starter Name field. Refused (409) if the screens or the table already exist |
| `DELETE /factory/screens/:key` | remove a form. The design always goes; its table is dropped only when it is **empty** and no other screen reads it, otherwise it is kept and the answer says how many rows kept it. Refused while another form's dropdown points at the table, or while another form shows it inside itself (a subform), naming that form. Group `factory:design` (migration 0004) |
| `GET /factory/functions` | the app's registered functions a screen's events, its controls (`listRows`, `rowDetails`, `suggest`, `button`) and a flow's `decide` can pick: `[{ name, event, description, inputSchema }]`, never code. Group `factory:design` (migration 0005) |
| `GET /factory/rows/:key` | a list's rows worked out by its `rowsFrom` function: `[{ rows, counts, kpis, pick?, q, filter, kpi, from, to }]`. `?node=` (the list, when the screen has more than one), `&q=` (at most 200 characters), `&filter=` (a chip key), `&pick=` (the dropdown's choice; several dropdowns' as one text, `year:2027;person:s12`, each value URI-encoded — a key the list does not name is 400; only for a list with a `pick`, 400 otherwise — `pick` comes back as the function gave it, keys as text, blanks and repeats dropped, at most 200), `&kpi=` (a KPI card's key), `&from=&to=` (`YYYY-MM-DD`; only for a list with a `dateRange`), `&id=` (on a screen with a `source`: the record it is about — the function gets `ctx.record` / `ctx.id`; another company's or an inactive one is 404, and on a screen with no source 400). `List factory rows`, `factory:view` (migration 0006) |
| `GET /factory/download/:key` | a list's **Download** (`props.download: { label, from }`): its function (event `listDownload`, given the same `ctx.query` as the rows) answers `{ filename, title?, subtitle?, columns: [{ header, kind?, numFmt?, width? }], rows: [{ values, kind? }] }`; written as an .xlsx (a value `{ formula: 'C{row}/30*B{row}' }` is a formula, `{first}`/`{prev}` for totals) and answered `[{ filename, contentType, base64 }]`. At most 20,000 rows (413). `List factory rows`, `factory:view` |
| `POST /factory/upload-link/:key` | a recorder's signed link: `{ node?, contentType, bytes }` (and the request's `Origin`, passed on as `ctx.query.origin`) → `[{ url, method, headers, key }]` from its `uploadFrom` function (event `uploadLink`). `node` names the recorder (the screen's only one when left out); a screen with no recorder that names `uploadFrom`: 404. `Get factory upload link`, `factory:write` (migration 0008), per screen: a person who has only one screen — a candidate on a link — is given `Get factory upload link: <screen>` (`formApiName`) |
| `GET /factory/suggest/:key` | an autocomplete field's suggestions: `?node=<the field>&q=<typed>` → its `suggestFrom` function's answer, cleaned (`[{ value, label, sub?, image?, fill? }]`). A screen without that autocomplete field: 404. The same catalog row as rows — an app adds none |
| `GET /factory/feed/:key` | a record's comments and history: `?node=<the feed, when the screen has more than one>&id=<the record>` → `[{ entries }]` from its `entriesFrom` function. The screen needs a `source`; a record that is not this company's, or not active: 404. The same catalog row as rows — an app adds none. A comment is posted through the compose form's own `POST /factory/records/:key/save` |
| `GET /factory/details/:key` | what is known about a record, for a details panel: `?node=&id=&more=1` → `[{ sections, more }]` from its `detailsFrom` function. As for a feed: a `source` needed, another company's record 404. Same catalog row as rows |
| `GET /factory/buttons/:key/:button/options` | `?id=&field=` — a checklist's or a fed choice's entries (its `optionsFrom`), or a rows field's starting rows (its `startFrom`, cleaned by `startRowsOf`): what was given last time for that record |
| `GET /factory/rows/:key/details` | one cell's hover box: `?node=&column=<field>&id=<row id>` → the column's `details` function's entries. Same catalog row |
| `POST /factory/buttons/:key/:button` | press a button on one record: `{ id, note?, files?, values? }` (`files`: paths this person stored for this button; `values`: what its `ask.fields` asked for) (a note is text, at most 1000 characters) → `[{ button, message, output }]`. 404 for a button the published screen does not have or a record this company does not have; 409 when the button does not apply to the record now. `Press factory button`, `factory:write` (migration 0006) |
| `GET /factory/buttons/:key/:button/options` | what a checklist in the button's popup offers for one record: `?id=<record>&field=<the ask field>` → its `optionsFrom` function's answer, cleaned (`[{ id, label, sub?, image? }]`). The record is read and the button's `when` / `disabledWhen` checked as a press does (404, 409). 404 for a field that is neither a checklist nor a fed choice. Part of pressing it: `Press factory button`, no row of its own |
| `POST /factory/buttons/:key/:button/files` | a file the button's `ask.file` takes, stored before the press (multipart, field `file`) → `[{ path, name, size }]`. 400 when it is not a type or size `ask.file` takes, or the button takes no files. Part of pressing it: guarded by the same `Press factory button` row, no row of its own |
| `GET /factory/tables` | tables a dropdown can point at: **masters first**, by the name people know them as ("Departments"), then every other table a published screen reads |
| `GET /factory/options/:table` | `[{ id, name }]` for a dropdown. `?with=<column>` adds that column to each row, as text — only a column a published screen narrows this table by (a dependent dropdown's `filterBy`), else 404 |
| `GET /factory/fields/:key/:field/options` | the options of that screen's choice field whose options a function works out — or (ui-factory 1.48) the `{{values}}` a text field's `insertValues` offers, the same way (ui-factory `optionsSourceOf` says which function feeds a field): the function is the one the PUBLISHED screen names, never the request. `?values=<JSON>`: the fields it depends on (`dependsOn`); only those names reach the function; not JSON: 400. No such screen or field: 404. Catalog row `List factory options` — an app adds none |
| `GET /factory/records/:key` | a screen's records (a list screen reads its edit screen's fields). `?belongsTo=departmentId&belongsToId=<id>` returns only the rows whose column equals that id — a sub-table on a form. No id means **no rows**, never every row |
| `GET /factory/records/:key/:id` | one record — what Edit opens |
| `POST /factory/records/:key/save` | `{ id?, values }` → create or update; 422 with `fields` if a rule or a hook's `reject` fails |
| `POST /factory/records/:key/delete` | `{ id }` → `isActive = false` |
| `POST /factory/files/:key/:field` | one file (multipart, field `file`) for that screen's file field → `{ path, name, size }`; `path` is what the column stores |
| `GET /factory/files/<path>` | that file back, under the name it was uploaded with |

**What a request can reach:** table and column names come only from a published screen, and are checked against the table's real columns before any query. A request names a screen — never a table or a column. Values go through `@xeplr/schema-handler`'s `applySchema` with the screen's own rules, so the server accepts exactly what the form does.

### Sub-tables, codes and masters

- **A sub-table is one equality.** `belongsTo` names a column of the listed table; it is checked against the table's real columns, and the rows returned are those whose value equals `belongsToId` — the parent record's `id`. No general filter reaches the server: a query language nobody designed is a way to ask about anything.
- **Codes are minted on the server, on the first save.** A field the screen marks as a generated code (`CMP-7K3QF9`, with its own prefix) is filled in here, once — a browser cannot be trusted to mint one, and a code that changed on edit could not be quoted. A **counted** identifier is the database's own identity column and is never written from here, on create or update.
- **Masters** are forms marked `master` in the builder (Departments, statuses). They come first in `GET /factory/tables`, named, so a dropdown points at them by choice.

## Message designs

The message designers in `@xeplr/ui-factory` save their designs here, in `factory_designs` (migration `0003`), one **kind** per designer:

| kind | designer | checked with | a test is sent by |
|---|---|---|---|
| `slack` | `SlackDesignerPage` (Slack's blocks) | `validateSlack` | `@xeplr/actions`' `slack-send` |
| `text` | `TextDesignerPage` (plain words with `{{values}}`, for any sender) — 3.6 | `validateText` (ui-factory 1.29+) | `@xeplr/actions`' `notify` step, sender `slack` (2.9+) |

They are kept like screens: the designer's own document, checked on the server with the designer's own rules, and each company sees only its own. A deleted design is turned off, not removed. Each kind has the same routes under `/factory/<kind>/`; a design of one kind is not found under another.

**Sending is not done here.** A design's document is what the sending step takes (`slack-send`'s `message`, a `notify` line's `design`). The designer's test goes through that same step, so a test and a real send run the same code. The host registers those steps, as it does for real sends (the workflow engine registers `slack-send`, `notify` and `notifySlack`).

```js
var factory = require('@xeplr/factory')
app.use('/api', factory.router({ access: true, samples: async (req, kind) => [{ id, label, payload }] }))
var design = await factory.designs().get('slack', id)          // { id, name, document }, in the work's company
factory.designFunctions({ kind: 'slack', list: 'designList', remove: 'removeDesign',
                          usedBy: async (id) => ['Shipping → #ops'] }).forEach(actions.register)
```

- **`samples`:** what senders really posted. The designer offers it as the sample a design is filled with. Without it the designer still works, from a typed sample.
- **`designFunctions`:** a `listRows` function for a screen that lists the designs of one kind, with each design's block count (a text design: its words, cut short), what uses it and when it changed. Also a delete button, which refuses while `usedBy` names anything.
- **Channels and tests need `@xeplr/connections`** (the `slack` type listed in `configure({ types })`) and **`@xeplr/actions` 2.8 or later** (2.9 for text designs). Both are optional peers. Without them, only those two routes refuse.
- **The client:** point it at the routes with `createSlackApi({ fetch: authFetch, base: '/api/factory/slack' })`, or `createTextApi({ …, base: '/api/factory/text' })`. These routes answer plain JSON, not `{ dataArray }`, because that client reads the body as it is.

| route | does | catalog row (group) |
|---|---|---|
| `GET /factory/slack/designs` | `{ designs: [{ id, name, changedAt }] }` A→Z; `?q=` searches names | `View factory designs` (`factory:view`) |
| `GET /factory/slack/designs/:id` | `{ id, name, document, changedAt }`; another company's is 404 | `View factory designs` |
| `POST /factory/slack/designs` | `{ document }` → the new design. A design the designer would refuse is 400, with `errors` | `Save factory design` (`factory:design`) |
| `PUT /factory/slack/designs/:id` | `{ document }` → the design, changed | `Save factory design` |
| `GET /factory/slack/calls` | `{ samples }` from the host's `samples(req, 'slack')` | `View factory designs` |
| `GET /factory/slack/channels` | every saved Slack connection's channels, plus each webhook as one choice. No token is sent | `View factory designs` |
| `POST /factory/slack/test` | `{ document, payload, connectionId, channelId }` → `{ ok, channel, ts }`. 400 when the request was wrong (no channel, a gone connection); 502 when Slack refused | `Send factory design test` (`factory:design`) |
| `… /factory/text/…` | the same seven routes for text designs; the test posts the filled words through `notify`'s `slack` sender (`&`, `<`, `>` escaped) | the same rows |

`migrations-auth/0007` grants the view row to Super Admin, CompanyAdmin, Admin, Creator, Editor and Viewer, and the save and test rows to all of those except Viewer.

## In the browser

```js
import { createFactoryApi, FactoryScreen, FactoryBuilder } from '@xeplr/ui-factory'
import { authFetch } from '@xeplr/ui-account'

const api = createFactoryApi({ fetch: authFetch })

<FactoryScreen document={employeeList} {...api.screenProps} />
<FactoryBuilder document={draft.document} lockedNames={draft.lockedNames} {...api.builderProps} />
```

## Tests

```sh
npm test
```

Runs against a real Postgres (the usual `PG*` variables): a throwaway database, the routes over HTTP, tables created and changed by publishing, records in real tables. Skipped — and reported as skipped — when no Postgres is reachable.

## License

MIT
