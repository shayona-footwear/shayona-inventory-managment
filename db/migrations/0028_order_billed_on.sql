-- detect: select exists (select 1 from information_schema.columns where table_name = 'orders' and column_name = 'billedOnOrderId') as present
--
-- A salesman's order that was billed on a Direct bill instead (owner, 4 Dec 2026): too many orders,
-- or the order was forgotten, and the biller billed the party directly. An admin matches the order to
-- that Direct bill (lib/billing/order-match.ts): the order is closed (status cancelled) and points at
-- the bill, so it is not picked or billed a second time and the salesman sees where it went.
--
-- orders."billedOnOrderId"  integer, the Direct bill's own order row; null for every other order.
-- orders_billed_on_key      one order per Direct bill (a bill is matched once).
--
-- Nullable without a default: existing orders are untouched (catalogue only, no table rewrite).
-- The unique index is partial (non-null rows only), so it starts empty.
-- Bills, amounts, the party ledger and stock do not read it.
--
-- Rollback: 0028_order_billed_on.down.sql (drops the index and the column; matched orders stay cancelled).

ALTER TABLE orders ADD COLUMN "billedOnOrderId" integer REFERENCES orders(id);
CREATE UNIQUE INDEX orders_billed_on_key ON orders ("billedOnOrderId") WHERE "billedOnOrderId" IS NOT NULL;
