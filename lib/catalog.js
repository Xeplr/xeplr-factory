// What the factory router serves, by group — for the app that mounts it.
//
// The app mounts `router()` and this list together (@xeplr/base-apis 3.3:
// `routes: { '/api': { router: factory.router(opts), catalog: factory.catalog } }`),
// and base-apis registers each route with the app's auth, with the app's
// prefix in front. Auth adds the rows it lacks, mapped to Super Admin only;
// the app grants these groups to its roles (its migrations-auth/, or the
// Access Matrix). The groups are the ones migrations-auth/ already uses, so a
// host that applied those rows has granted them already.
//
// Each route's group is the group of the label row (API_NAMES) that guards it
// in lib/router.js, and its `label` names that row: auth (1.11) gives a new
// path row exactly that label row's role grants, not the whole group's.
// The router serves the same routes whatever its options ({ auth, access }):
// options change who passes, never which routes exist.
//
// Every route lib/router.js serves is here, and nothing else:
// test/catalog.test.js lists the real router and fails when they differ.
//
//   factory:view    see screens, records, lists a function works out, files
//   factory:write   save or delete records, upload a file, press a button
//   factory:view    (also) see message designs, their samples and channels
//   factory:design  draft, publish, create or delete a form; list functions;
//                   save a message design, send a test of one
module.exports = {
  source: '@xeplr/factory',
  groups: ['factory:view', 'factory:write', 'factory:design'],
  routes: [
    { method: 'GET',    path: '/factory/screens',                       group: 'factory:view', label: 'List factory screens' },
    { method: 'GET',    path: '/factory/screens/:key',                  group: 'factory:view', label: 'Get factory screen' },
    { method: 'GET',    path: '/factory/tables',                        group: 'factory:view', label: 'List factory tables' },
    { method: 'GET',    path: '/factory/options/:table',                group: 'factory:view', label: 'List factory options' },
    { method: 'GET',    path: '/factory/fields/:key/:field/options',    group: 'factory:view', label: 'List factory options' },
    { method: 'GET',    path: '/factory/records/:key',                  group: 'factory:view', label: 'List factory records' },
    { method: 'GET',    path: '/factory/records/:key/:id',              group: 'factory:view', label: 'Get factory record' },
    { method: 'GET',    path: '/factory/rows/:key',                     group: 'factory:view', label: 'List factory rows' },
    { method: 'GET',    path: '/factory/rows/:key/details',             group: 'factory:view', label: 'List factory rows' },
    { method: 'GET',    path: '/factory/download/:key',                 group: 'factory:view', label: 'List factory rows' },
    { method: 'GET',    path: '/factory/feed/:key',                     group: 'factory:view', label: 'List factory rows' },
    { method: 'GET',    path: '/factory/details/:key',                  group: 'factory:view', label: 'List factory rows' },
    { method: 'GET',    path: '/factory/suggest/:key',                  group: 'factory:view', label: 'List factory rows' },
    // A stored file back: the rest of the URL is its path ('Get factory record').
    { method: 'GET',    path: '/factory/files/*',                       group: 'factory:view', label: 'Get factory record' },
    { method: 'POST',   path: '/factory/records/:key/save',             group: 'factory:write', label: 'Save factory record' },
    { method: 'POST',   path: '/factory/records/:key/delete',           group: 'factory:write', label: 'Delete factory record' },
    { method: 'POST',   path: '/factory/files/:key/:field',             group: 'factory:write', label: 'Save factory record' },
    { method: 'POST',   path: '/factory/buttons/:key/:button',          group: 'factory:write', label: 'Press factory button' },
    { method: 'GET',    path: '/factory/buttons/:key/:button/options',  group: 'factory:write', label: 'Press factory button' },
    { method: 'POST',   path: '/factory/buttons/:key/:button/files',    group: 'factory:write', label: 'Press factory button' },
    { method: 'POST',   path: '/factory/upload-link/:key',              group: 'factory:write', label: 'Get factory upload link' },
    { method: 'PUT',    path: '/factory/screens/:key/draft',            group: 'factory:design', label: 'Save factory screen draft' },
    { method: 'POST',   path: '/factory/screens/:key/publish',          group: 'factory:design', label: 'Publish factory screen' },
    { method: 'POST',   path: '/factory/entities',                      group: 'factory:design', label: 'Create factory form' },
    { method: 'GET',    path: '/factory/functions',                     group: 'factory:design', label: 'List factory functions' },
    { method: 'DELETE', path: '/factory/screens/:key',                  group: 'factory:design', label: 'Delete factory form' },
    // The Slack designer's (lib/designRoutes.js).
    { method: 'GET',    path: '/factory/slack/designs',                 group: 'factory:view', label: 'View factory designs' },
    { method: 'GET',    path: '/factory/slack/designs/:id',             group: 'factory:view', label: 'View factory designs' },
    { method: 'GET',    path: '/factory/slack/calls',                   group: 'factory:view', label: 'View factory designs' },
    { method: 'GET',    path: '/factory/slack/channels',                group: 'factory:view', label: 'View factory designs' },
    { method: 'POST',   path: '/factory/slack/designs',                 group: 'factory:design', label: 'Save factory design' },
    { method: 'PUT',    path: '/factory/slack/designs/:id',             group: 'factory:design', label: 'Save factory design' },
    { method: 'POST',   path: '/factory/slack/test',                    group: 'factory:design', label: 'Send factory design test' },
    { method: 'GET',    path: '/factory/text/designs',                  group: 'factory:view', label: 'View factory designs' },
    { method: 'GET',    path: '/factory/text/designs/:id',              group: 'factory:view', label: 'View factory designs' },
    { method: 'GET',    path: '/factory/text/calls',                    group: 'factory:view', label: 'View factory designs' },
    { method: 'GET',    path: '/factory/text/channels',                 group: 'factory:view', label: 'View factory designs' },
    { method: 'POST',   path: '/factory/text/designs',                  group: 'factory:design', label: 'Save factory design' },
    { method: 'PUT',    path: '/factory/text/designs/:id',              group: 'factory:design', label: 'Save factory design' },
    { method: 'POST',   path: '/factory/text/test',                     group: 'factory:design', label: 'Send factory design test' }
  ],
  // migrations-auth/ inserts no menu rows: the app names its own screens.
  menus: []
};
