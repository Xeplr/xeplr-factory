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
// in lib/router.js. The router serves the same routes whatever its options
// ({ auth, access }) — options change who passes, never which routes exist.
//
// Every route lib/router.js serves is here, and nothing else:
// test/catalog.test.js lists the real router and fails when they differ.
//
//   factory:view    see screens, records, lists a function works out, files
//   factory:write   save or delete records, upload a file, press a button
//   factory:design  draft, publish, create or delete a form; list functions
module.exports = {
  source: '@xeplr/factory',
  groups: ['factory:view', 'factory:write', 'factory:design'],
  routes: [
    { method: 'GET',    path: '/factory/screens',                       group: 'factory:view' },
    { method: 'GET',    path: '/factory/screens/:key',                  group: 'factory:view' },
    { method: 'GET',    path: '/factory/tables',                        group: 'factory:view' },
    { method: 'GET',    path: '/factory/options/:table',                group: 'factory:view' },
    { method: 'GET',    path: '/factory/records/:key',                  group: 'factory:view' },
    { method: 'GET',    path: '/factory/records/:key/:id',              group: 'factory:view' },
    { method: 'GET',    path: '/factory/rows/:key',                     group: 'factory:view' },
    { method: 'GET',    path: '/factory/rows/:key/details',             group: 'factory:view' },
    { method: 'GET',    path: '/factory/feed/:key',                     group: 'factory:view' },
    { method: 'GET',    path: '/factory/details/:key',                  group: 'factory:view' },
    { method: 'GET',    path: '/factory/suggest/:key',                  group: 'factory:view' },
    // A stored file back: the rest of the URL is its path ('Get factory record').
    { method: 'GET',    path: '/factory/files/*',                       group: 'factory:view' },
    { method: 'POST',   path: '/factory/records/:key/save',             group: 'factory:write' },
    { method: 'POST',   path: '/factory/records/:key/delete',           group: 'factory:write' },
    { method: 'POST',   path: '/factory/files/:key/:field',             group: 'factory:write' },
    { method: 'POST',   path: '/factory/buttons/:key/:button',          group: 'factory:write' },
    { method: 'GET',    path: '/factory/buttons/:key/:button/options',  group: 'factory:write' },
    { method: 'POST',   path: '/factory/buttons/:key/:button/files',    group: 'factory:write' },
    { method: 'PUT',    path: '/factory/screens/:key/draft',            group: 'factory:design' },
    { method: 'POST',   path: '/factory/screens/:key/publish',          group: 'factory:design' },
    { method: 'POST',   path: '/factory/entities',                      group: 'factory:design' },
    { method: 'GET',    path: '/factory/functions',                     group: 'factory:design' },
    { method: 'DELETE', path: '/factory/screens/:key',                  group: 'factory:design' }
  ],
  // migrations-auth/ inserts no menu rows: the app names its own screens.
  menus: []
};
