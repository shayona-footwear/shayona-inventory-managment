-- Rollback of 0034_retailer_party_code.sql (drops the old-software party codes).
DROP INDEX IF EXISTS retailers_party_code_key;
ALTER TABLE retailers DROP COLUMN IF EXISTS "partyCode";
