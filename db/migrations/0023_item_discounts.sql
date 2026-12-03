-- detect: select exists (select 1 from information_schema.columns where table_name = 'direct_bill_drafts' and column_name = 'lineDiscounts') as present
--
-- Item-wise discount on Direct Billing (owner, 2 Dec 2026). The bill keeps one line discount
-- (default 30 %), and each row of the bill may have its own. The rows changed by hand are kept on
-- the draft until the bill is generated:
--
-- direct_bill_drafts."lineDiscounts"   jsonb, { "<ARTICLE>|<MRP in paise>": percent, … }; only the rows
--                                      whose discount differs from the bill's. Empty for every
--                                      existing draft (they bill exactly as before).
--
-- credit_note_lines."lineDiscPct"    numeric(5,2), nullable: the % a returned row was sold at (its bill
--                                      row's own). Null on existing notes = the note's lineDiscPct,
--                                      exactly as they print today.
--
-- The generated bill needs no new column: bill_lines."lineDiscPct" is already one per row.
-- Additive only, no data changed. Rollback: 0023_item_discounts.down.sql.

ALTER TABLE direct_bill_drafts ADD COLUMN "lineDiscounts" jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE credit_note_lines ADD COLUMN "lineDiscPct" numeric(5,2);
