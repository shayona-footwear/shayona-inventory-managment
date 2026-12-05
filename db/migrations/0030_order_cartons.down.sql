-- Rollback of 0030_order_cartons.sql: orders lose the cartons count. Bundles are not affected.

ALTER TABLE orders DROP COLUMN IF EXISTS "totalCartons";
