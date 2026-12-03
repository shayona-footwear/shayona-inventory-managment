-- Rollback of 0024_bill_transport.sql: drops the Safexpress tracking answers kept on each bill.
-- Nothing else depends on them; the next "Check transport" after re-applying fills them again.

ALTER TABLE purchase_bills
  DROP COLUMN IF EXISTS "transportWaybill",
  DROP COLUMN IF EXISTS "transportStatus",
  DROP COLUMN IF EXISTS "transportNote",
  DROP COLUMN IF EXISTS "transportAt",
  DROP COLUMN IF EXISTS "transportEta",
  DROP COLUMN IF EXISTS "transportCheckedAt";
