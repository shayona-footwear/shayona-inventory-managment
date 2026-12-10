-- detect: select exists (select 1 from information_schema.columns where table_name = 'orders' and column_name = 'billAs') as present
--
-- Bill as (owner, 10 Dec 2026): each order is marked Shayona Shoe Palace, Sai or Cash when it is
-- placed (salesman) or later (admin / biller), so the bill opens in the right series
-- (lib/orders/bill-as.ts):
--   'shayona'  GST bill, the party's own GST type (default; every existing order)
--   'sai'      Sai bill without GST
--   'cash'     cash walk-in bill (W number, paid at once, not on the party's ledger)
-- The biller can still change the type on the bill.
--
-- (0036 is taken by the delivery-confirm branch, 0037 by order picker splits.)
-- Additive only: a column with a constant default (no table rewrite). Rollback: 0038_order_bill_as.down.sql.

ALTER TABLE orders ADD COLUMN "billAs" text NOT NULL DEFAULT 'shayona';
ALTER TABLE orders ADD CONSTRAINT orders_bill_as_check CHECK ("billAs" IN ('shayona', 'sai', 'cash'));
