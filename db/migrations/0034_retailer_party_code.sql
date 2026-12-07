-- detect: select exists (select 1 from information_schema.columns where table_name = 'retailers' and column_name = 'partyCode') as present
--
-- Party code (owner, 7 Dec 2026): the code each party had in the old billing software
-- (350014, 35A022, …), so a party can be found by the code the office still knows.
--
-- retailers."partyCode"   '' = none. Unique when given (one code, one party).
--                         Filled for existing parties by scripts/db/fill-party-codes.ts.
--
-- Additive only; no data changed. Rollback: 0034_retailer_party_code.down.sql.

ALTER TABLE retailers ADD COLUMN "partyCode" text NOT NULL DEFAULT '';
CREATE UNIQUE INDEX retailers_party_code_key ON retailers ("partyCode") WHERE "partyCode" <> '';
