-- Rollback of 0027_bill_waybill_date.sql: drops the waybill date kept on each bill.
-- Nothing else depends on it; the next "Check transport" after re-applying fills it again.

ALTER TABLE purchase_bills DROP COLUMN IF EXISTS "transportWaybillOn";
