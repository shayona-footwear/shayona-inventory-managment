-- detect: select exists (select 1 from information_schema.columns where table_name = 'orders' and column_name = 'totalCartons') as present
--
-- Cartons next to bundles (owner, 5 Dec 2026): some bills go out as bundles plus cartons. The biller
-- and the dispatcher type both (two boxes); the bill, the receiving copy and the Dispatcher show them
-- as "7B/2K" (7 bundles, 2 cartons; lib/billing/bundles.ts).
--
-- orders."totalCartons"   integer, NULL = none given (every existing order). Bundles stay in
--                         orders."totalBundles".
--
-- Read with the order row the screens already load (no extra query). Additive only; no data changed.
-- Rollback: 0030_order_cartons.down.sql.

ALTER TABLE orders ADD COLUMN "totalCartons" integer;
