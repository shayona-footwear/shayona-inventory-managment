-- detect: select exists (select 1 from information_schema.columns where table_name = 'orders' and column_name = 'clientId') as present
--
-- Orders with no signal (owner, 6 Dec 2026): a salesman's new order is saved on the phone first and
-- sent when the phone is online (lib/outbox.ts). A resend after a lost answer must not make a second
-- order, so the phone gives each order its own id.
--
-- orders."clientId"   uuid from the phone, NULL for every existing order and for orders made
--                     elsewhere (Direct bill, retailer shop). Unique when given: createOrder inserts
--                     with ON CONFLICT DO NOTHING and returns the order already saved.
--
-- Additive only; no data changed. Rollback: 0032_order_client_id.down.sql.

ALTER TABLE orders ADD COLUMN "clientId" uuid;
CREATE UNIQUE INDEX orders_client_id_unique ON orders ("clientId") WHERE "clientId" IS NOT NULL;
