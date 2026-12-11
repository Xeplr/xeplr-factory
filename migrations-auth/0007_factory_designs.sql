-- 0007_factory_designs.sql
--
-- The message designers' routes (lib/designRoutes.js):
--
--   GET  /factory/slack/designs, /designs/:id, /calls, /channels   'View factory designs'      factory:view
--   POST /factory/slack/designs, PUT /factory/slack/designs/:id    'Save factory design'       factory:design
--   POST /factory/slack/test                                       'Send factory design test'  factory:design
--
-- Who: the admins (Super Admin; CompanyAdmin, the company admin of BI and CLI
-- apps; auth's own Admin) and those who make things (Creator, Editor) get all
-- three; Viewer may look. A role an auth database does not have is skipped —
-- none is created here.
--
-- Idempotent.

INSERT INTO "apis" (id, name, "apiGroup", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), v.name, v."group", true, '*', now(), now()
FROM (VALUES
  ('View factory designs', 'factory:view'),
  ('Save factory design', 'factory:design'),
  ('Send factory design test', 'factory:design')
) AS v(name, "group")
WHERE NOT EXISTS (SELECT 1 FROM "apis" a WHERE a."apiGroup" = v."group" AND a.name = v.name);

INSERT INTO "apisRolesMapping" (id, "roleId", "apiId", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), r.id, a.id, true, '*', now(), now()
FROM "roles" r CROSS JOIN "apis" a
WHERE a.name IN ('View factory designs', 'Save factory design', 'Send factory design test')
  AND a."apiGroup" IN ('factory:view', 'factory:design')
  AND (r.name IN ('Super Admin', 'CompanyAdmin', 'Admin', 'Creator', 'Editor')
       OR (r.name = 'Viewer' AND a.name = 'View factory designs'))
  AND NOT EXISTS (SELECT 1 FROM "apisRolesMapping" m WHERE m."roleId" = r.id AND m."apiId" = a.id);
