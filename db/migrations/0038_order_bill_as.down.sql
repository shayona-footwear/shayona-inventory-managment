-- Rollback of 0038_order_bill_as.sql (orders lose their Shayona / Sai / Cash mark).
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_bill_as_check;
ALTER TABLE orders DROP COLUMN IF EXISTS "billAs";
