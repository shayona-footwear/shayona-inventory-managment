-- Rollback of 0044_split_bills.sql (Sai bills lose the link to their Shayona bill; lines lose their brand).
DROP INDEX IF EXISTS orders_split_from_idx;
ALTER TABLE orders DROP COLUMN IF EXISTS "splitFromOrderId";
ALTER TABLE bill_lines DROP COLUMN IF EXISTS brand;
