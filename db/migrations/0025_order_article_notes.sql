-- detect: select exists (select 1 from information_schema.columns where table_name = 'orders' and column_name = 'articleNotes') as present
--
-- A note per article on an order (owner, 3 Dec 2026): some parties want one MRP of an article
-- ("MRP 499 only") or a mix of MRPs, or something else in words. The salesman sets it in New Order;
-- the picker, the printed pick list and the biller / admin see it, and billing warns on a box of
-- another MRP when one MRP was asked for (lib/orders/article-notes.ts).
--
-- orders."articleNotes"   jsonb, { "<ARTICLE NAME>": { "mrp": 499 } | { "mix": true }, + "text" }
--                         keyed like order_items."artNumber". Empty for every existing order.
--
-- Read with the order row the screens already load (no extra query). Additive only; no data changed.
-- Rollback: 0025_order_article_notes.down.sql.

ALTER TABLE orders ADD COLUMN "articleNotes" jsonb NOT NULL DEFAULT '{}'::jsonb;
