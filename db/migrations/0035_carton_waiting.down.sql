-- Rollback of 0035_carton_waiting.sql. Cartons still waiting lose their pairs per size: undo them first.
DROP INDEX IF EXISTS carton_receipts_waiting;
ALTER TABLE carton_receipts DROP COLUMN IF EXISTS "waitingSizes";
