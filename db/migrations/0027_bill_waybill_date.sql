-- detect: select exists (select 1 from information_schema.columns where table_name = 'purchase_bills' and column_name = 'transportWaybillOn') as present
--
-- The day Safexpress generated the waybill for a Relaxo bill (owner, 4 Dec 2026): the date of the
-- "Waybill Generated at …" event in Safexpress's tracking answer (lib/purchases/safexpress.ts).
--
-- purchase_bills."transportWaybillOn"  date (India), null until a "Check transport" finds it
--
-- Nullable without a default: existing bills are untouched (catalogue only, no table rewrite).
-- Nothing else reads it; stock and receiving do not depend on it.
--
-- Rollback: 0027_bill_waybill_date.down.sql (drops the column; the next "Check transport" fills it again).

ALTER TABLE purchase_bills ADD COLUMN "transportWaybillOn" date;
