-- detect: select exists (select 1 from information_schema.columns where table_name = 'orders' and column_name = 'splitFromOrderId') and exists (select 1 from information_schema.columns where table_name = 'bill_lines' and column_name = 'brand') as present
--
-- Split bills (owner, 11–15 Dec 2026; lib/billing/bill-split.ts): other brands (OD, Alora, Rub,
-- Oxford …) never go on a Shayona Shoe Palace GST bill. A mixed bill is made as two bills in one save:
-- the Shayona bill (Relaxo: Sparx, Flite EVA, Flite PU, Bahamas) and a Sai bill (no GST) for the
-- other brands. Every bill is an orders row, so the Sai bill is a second orders row that points to
-- the first:
--   orders."splitFromOrderId"  the Shayona bill this Sai bill was split from (NULL = not split)
--   bill_lines.brand           the brand a hand-added line was billed as (OD, ALORA …); NULL = Relaxo /
--                              not given. Remembers an article's brand for next time and lets sales
--                              reports count brands that are not in the article master.
-- The two bills are cancelled and dispatched separately.
--
-- Additive only: two nullable columns (no table rewrite) and a small partial index.
-- Rollback: 0044_split_bills.down.sql.

ALTER TABLE orders ADD COLUMN "splitFromOrderId" integer REFERENCES orders(id);
CREATE INDEX orders_split_from_idx ON orders ("splitFromOrderId") WHERE "splitFromOrderId" IS NOT NULL;
ALTER TABLE bill_lines ADD COLUMN brand text;
