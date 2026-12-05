-- Rollback of 0028_order_billed_on.sql: drops the link from a matched order to its Direct bill.
-- Matched orders stay cancelled; only the "Billed on bill …" note is lost.

DROP INDEX IF EXISTS orders_billed_on_key;
ALTER TABLE orders DROP COLUMN IF EXISTS "billedOnOrderId";
