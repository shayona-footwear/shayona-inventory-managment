-- Rollback of 0023_item_discounts.sql: open drafts lose their per-row discounts (they bill at the
-- draft's one line discount). Generated bills are not affected (bill_lines keep their own discount).

-- Credit notes printed afterwards show every returned row at the note's one discount.

ALTER TABLE direct_bill_drafts DROP COLUMN IF EXISTS "lineDiscounts";
ALTER TABLE credit_note_lines DROP COLUMN IF EXISTS "lineDiscPct";
