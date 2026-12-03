-- detect: select exists (select 1 from information_schema.columns where table_name = 'purchase_bills' and column_name = 'transportStatus') as present
--
-- Where a Relaxo bill's goods are on the way (owner, 2 Dec 2026). Relaxo sends every bill through
-- Safexpress; the app looks each open bill up on Safexpress's public tracking by its RV invoice
-- number (lib/purchases/safexpress.ts) and keeps only the latest answer on the bill:
--
-- purchase_bills."transportWaybill"    Safexpress waybill (the "GR No" on Relaxo's dispatch sheet)
-- purchase_bills."transportStatus"     BOOKED | IN-TRANSIT | ARRIVED AT DESTINATION | OUT FOR DELIVERY
--                                      | DELIVERED as Safexpress says it, or NOT_FOUND (not booked yet)
-- purchase_bills."transportNote"       latest event, e.g. "Consignment Arrived at AHMEDABAD"
-- purchase_bills."transportAt"         time of that event
-- purchase_bills."transportEta"        Safexpress's expected delivery date
-- purchase_bills."transportCheckedAt"  when the app last asked Safexpress
--
-- All nullable without a default: existing bills are untouched (catalogue only, no table rewrite).
-- Nothing else reads them; stock and receiving do not depend on them.
--
-- Rollback: 0024_bill_transport.down.sql (drops the six columns; only tracking answers are lost).

ALTER TABLE purchase_bills
  ADD COLUMN "transportWaybill"   text,
  ADD COLUMN "transportStatus"    text,
  ADD COLUMN "transportNote"      text,
  ADD COLUMN "transportAt"        timestamptz,
  ADD COLUMN "transportEta"       date,
  ADD COLUMN "transportCheckedAt" timestamptz;
