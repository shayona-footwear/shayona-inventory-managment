-- Rollback of 0025_order_article_notes.sql: every order loses its article notes (MRP / Mix / text).
-- Orders, items and bills are not affected.

ALTER TABLE orders DROP COLUMN IF EXISTS "articleNotes";
