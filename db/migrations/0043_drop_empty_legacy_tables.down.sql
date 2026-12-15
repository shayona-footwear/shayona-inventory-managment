-- Rollback of 0043_drop_empty_legacy_tables.sql: the two tables come back EMPTY with their original columns
-- (they were empty when dropped; any rows would be in the backup taken before 0043).

CREATE TABLE IF NOT EXISTS legacy_scans (
  id serial PRIMARY KEY,
  "entryType" text NOT NULL DEFAULT 'scan',
  "rawQrCode" text,
  "boxCodes" jsonb DEFAULT '[]'::jsonb,
  "artNumber" text,
  "colorNumber" text,
  "sizeNumber" text,
  division text,
  mrp numeric,
  "mfgMonth" integer,
  "mfgYear" integer,
  "scannedByName" text,
  notes text,
  quantity integer NOT NULL DEFAULT 1,
  "scannedAt" timestamp NOT NULL DEFAULT now(),
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
COMMENT ON TABLE legacy_scans IS 'Read-only. Merged scan rows from the old scanner (before 0002).';

CREATE TABLE IF NOT EXISTS article_duplicate_archive (
  id               serial PRIMARY KEY,
  "articleId"      integer NOT NULL,
  action           text NOT NULL CHECK (action IN ('merged', 'codes_cleared')),
  "keptArticleId"  integer,
  "row"            jsonb NOT NULL,
  sizes            jsonb NOT NULL DEFAULT '[]'::jsonb,
  colours          jsonb NOT NULL DEFAULT '[]'::jsonb,
  reason           text NOT NULL,
  "archivedBy"     text NOT NULL DEFAULT '',
  "archivedAt"     timestamptz NOT NULL DEFAULT now()
);
