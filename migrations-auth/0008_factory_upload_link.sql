-- 0008_factory_upload_link.sql
--
--   POST /factory/upload-link/:key   'Get factory upload link'   factory:write
--        a signed link a recorder sends its whole video to (event
--        "uploadLink", the recorder's uploadFrom)
--
-- Granted like pressing a button: to everyone who writes records (Super
-- Admin, CompanyAdmin, Creator). An app gives a person who has only one
-- screen — a candidate on a link — "Get factory upload link: <screen>"
-- instead (formApiName); where the video may go is the function's to decide,
-- and it is given the caller.
--
-- Idempotent.

INSERT INTO "apis" (id, name, "apiGroup", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), 'Get factory upload link', 'factory:write', true, '*', now(), now()
WHERE NOT EXISTS (SELECT 1 FROM "apis" a WHERE a."apiGroup" = 'factory:write' AND a.name = 'Get factory upload link');

INSERT INTO "apisRolesMapping" (id, "roleId", "apiId", "isActive", "mtId1", "recordCreatedDate", "recordModifiedDate")
SELECT encode(gen_random_bytes(12), 'hex'), r.id, a.id, true, '*', now(), now()
FROM "roles" r CROSS JOIN "apis" a
WHERE r.name IN ('Super Admin', 'CompanyAdmin', 'Creator')
  AND a.name = 'Get factory upload link' AND a."apiGroup" = 'factory:write'
  AND NOT EXISTS (SELECT 1 FROM "apisRolesMapping" m WHERE m."roleId" = r.id AND m."apiId" = a.id);
