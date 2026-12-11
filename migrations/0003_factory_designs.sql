-- 0003_factory_designs.sql
--
-- MESSAGE DESIGNS — what a message looks like, made in @xeplr/ui-factory's
-- message designers (the Slack designer today; email and text to follow). One
-- row per design, kept the way screens are: as the designer's own document,
-- checked with the designer's own rules (lib/designs.js).
--
--   kind       which designer made it: 'slack'. The document says it too
--              (document.kind 'xeplr-slack'); this column makes "the Slack
--              designs" a query.
--   name       what people call it; a dropdown of designs shows it
--   document   the design itself
--   isActive   a removed design stays, turned off — a sent message's log can
--              still say which design it was
--
-- Whose it is: mtId1–mtId4, stamped and filtered like factory_screens
-- (lib/tenancy.js).
CREATE TABLE IF NOT EXISTS "factory_designs" (
  "id"        varchar(25) PRIMARY KEY,
  "kind"      varchar(20) NOT NULL,
  "name"      varchar(200) NOT NULL,
  "document"  jsonb NOT NULL,
  "isActive"  boolean DEFAULT true,
  "mtId1"     varchar(25),
  "mtId2"     varchar(25),
  "mtId3"     varchar(25),
  "mtId4"     varchar(25),
  "recordCreatedDate"  timestamp DEFAULT now(),
  "recordModifiedDate" timestamp DEFAULT now(),
  "recordCreatedBy"    varchar(25),
  "recordModifiedBy"   varchar(25)
);

CREATE INDEX IF NOT EXISTS "factory_designs_kind_index"
  ON "factory_designs" ("kind", "mtId1", "mtId2", "isActive");
