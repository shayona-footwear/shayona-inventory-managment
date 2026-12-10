-- detect: select exists (select 1 from information_schema.tables where table_name = 'order_picker_splits') as present
--
-- Two or more pickers on one bill (owner, 10 Dec 2026). A big order picked by two people: the biller
-- names the main picker (orders."pickerId", as before) and adds each helper with the pairs he wrote on
-- his boxes. The main picker gets the rest of the bill's pairs (lib/orders/picker-splits.ts,
-- lib/reports/pickers.ts), so an edited bill still adds up.
--
-- order_picker_splits  one row per helper of an order: who and how many pairs.
--
-- Additive only; no data changed. Bills without helpers have no rows. Rollback: 0037_order_picker_splits.down.sql.

CREATE TABLE order_picker_splits (
  id          serial PRIMARY KEY,
  "orderId"   integer NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  "pickerId"  text REFERENCES "user"(id) ON DELETE SET NULL,
  pairs       integer NOT NULL CHECK (pairs > 0),
  "createdAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX order_picker_splits_order_picker ON order_picker_splits ("orderId", "pickerId");
CREATE INDEX order_picker_splits_picker ON order_picker_splits ("pickerId");
