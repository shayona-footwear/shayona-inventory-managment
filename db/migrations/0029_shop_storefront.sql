-- detect: select exists (select 1 from information_schema.tables where table_name = 'shop_pages') as present
--
-- Retailer shop as an online store (owner, 4 Dec 2026): menu by division, segment and type, an
-- "Extra discount" section, and a home page staff change without code (Puck editor).
--
-- articles."productType"   Sandal, Slipper, School, Shoes … from the owner's Excel (Master → Shop →
--                          Types) or typed there. NULL = not given yet. Never guessed from the code
--                          or name (owner rule, 18 Nov 2026).
-- shop_discounts           Extra discount % off MRP for an article name (all colours, color = '') or
--                          one colour of it; the same for every retailer; optional last day. Tens of
--                          rows, read with the cached shop catalogue.
-- shop_pages               The shop home page made in the editor (JSON): a draft that staff work on
--                          and the published copy retailers see. One row ('home').
--
-- Additive only; no existing data changed. Rollback: 0029_shop_storefront.down.sql.

ALTER TABLE articles ADD COLUMN "productType" text;

CREATE TABLE shop_discounts (
  id          serial PRIMARY KEY,
  "artName"   text NOT NULL CHECK (btrim("artName") <> ''),
  color       text NOT NULL DEFAULT '',
  pct         numeric(5, 2) NOT NULL CHECK (pct > 0 AND pct <= 90),
  "endsOn"    date,
  note        text NOT NULL DEFAULT '',
  "createdBy" text REFERENCES "user"(id) ON DELETE SET NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedBy" text REFERENCES "user"(id) ON DELETE SET NULL,
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

-- One discount per article name + colour ('' = all colours), whatever the spelling case.
CREATE UNIQUE INDEX shop_discounts_name_colour_key ON shop_discounts (upper(btrim("artName")), lower(btrim(color)));

CREATE TABLE shop_pages (
  slug          text PRIMARY KEY,
  draft         jsonb,
  published     jsonb,
  "draftAt"     timestamptz,
  "draftBy"     text REFERENCES "user"(id) ON DELETE SET NULL,
  "publishedAt" timestamptz,
  "publishedBy" text REFERENCES "user"(id) ON DELETE SET NULL
);
