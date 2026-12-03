-- detect: select exists (select 1 from information_schema.tables where table_name = 'delivery_partners') as present
--
-- Delivery partners (owner, 4 Dec 2026): the tempo drivers who take bills to the shops. Kept in
-- Master → Delivery partners: name, contact number and the areas each one goes to (an area can have
-- several drivers). On Pick Up the dispatcher is offered the drivers who go to the bill's area; any
-- other name can still be typed (a one-off driver). Several ready bills can go to one driver at once.
--
-- delivery_partners             name (unique, any case), phone, areas (as typed), status, notes.
-- orders."deliveryPartnerId"    the saved driver who took the bill; NULL for a typed name and for
--                               every existing order. orders."deliveryAgentName" keeps the name as
--                               it was, so history never changes when a driver is renamed.
--
-- Small reference table (tens of rows), read in one query by the Dispatcher screen and Master.
-- Additive only; no existing data changed. Rollback: 0026_delivery_partners.down.sql.

CREATE TABLE delivery_partners (
  id          serial PRIMARY KEY,
  name        text NOT NULL,
  phone       text NOT NULL DEFAULT '',
  areas       text[] NOT NULL DEFAULT '{}',
  notes       text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX delivery_partners_name_key ON delivery_partners (lower(name));

-- A driver who took bills cannot be deleted (make them inactive instead): the default NO ACTION.
ALTER TABLE orders ADD COLUMN "deliveryPartnerId" integer REFERENCES delivery_partners(id);
