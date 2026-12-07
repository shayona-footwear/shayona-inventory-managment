-- Rollback of 0032_order_client_id.sql: orders lose the phone's id (a resend could then make a second order).

DROP INDEX IF EXISTS orders_client_id_unique;
ALTER TABLE orders DROP COLUMN IF EXISTS "clientId";
