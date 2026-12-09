-- detect: select exists (select 1 from information_schema.columns where table_name = 'carton_receipts' and column_name = 'waitingSizes') as present
--
-- Stocktake cartons waiting for the article master (owner, 9 Dec 2026). A sealed carton whose
-- article + colour (or a size) is not in the master is no longer refused: the worker confirms its
-- pairs per size and the carton is kept, not yet in stock. When the article is added, its pairs go
-- into stock (lib/inventory/waiting-cartons.ts), so the carton never has to be scanned again.
--
-- carton_receipts."waitingSizes"  [{size, pairs}] chosen at the count. Waiting = "postedAt" IS NULL.
--                                 Kept after posting (what was counted). NULL for every other carton.
--
-- Additive only; no data changed. Rollback: 0035_carton_waiting.down.sql.

ALTER TABLE carton_receipts ADD COLUMN "waitingSizes" jsonb;
CREATE INDEX carton_receipts_waiting ON carton_receipts ("articleCode", "colourCode")
  WHERE "waitingSizes" IS NOT NULL AND "postedAt" IS NULL AND status = 'active';
