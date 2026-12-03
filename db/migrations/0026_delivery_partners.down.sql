-- Rollback of 0026_delivery_partners.sql: the driver list and the link from orders to it go.
-- Orders keep "deliveryAgentName" (the name typed or chosen), so dispatch history stays readable.

ALTER TABLE orders DROP COLUMN IF EXISTS "deliveryPartnerId";
DROP TABLE IF EXISTS delivery_partners;
