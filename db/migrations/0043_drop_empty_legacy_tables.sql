-- detect: select to_regclass(current_schema() || '.legacy_scans') is null and to_regclass(current_schema() || '.article_duplicate_archive') is null as present
-- requires-backup
--
-- Drop two empty tables left from the first release (audit Stage 6, 15 Dec 2026):
--   legacy_scans               the old scanner's rows (renamed in 0002); imported once, empty since 18 Nov
--   article_duplicate_archive  made by 0004 for a duplicate clean-up that was replaced by a fresh article load
-- Checked 15 Dec 2026 on TEST and LIVE: 0 rows each, no table points to them, no view uses them; no app code
-- reads them (only one-time release scripts, updated in the same change).
--
-- Safety: refuses to drop a table that has any rows. Undo: 0043_drop_empty_legacy_tables.down.sql (empty
-- tables with the original columns).

DO $$
BEGIN
  IF to_regclass('legacy_scans') IS NOT NULL AND EXISTS (SELECT 1 FROM legacy_scans) THEN
    RAISE EXCEPTION 'legacy_scans has rows: export them before dropping (0043 stopped, nothing changed).';
  END IF;
  IF to_regclass('article_duplicate_archive') IS NOT NULL AND EXISTS (SELECT 1 FROM article_duplicate_archive) THEN
    RAISE EXCEPTION 'article_duplicate_archive has rows: export them before dropping (0043 stopped, nothing changed).';
  END IF;
END $$;

DROP TABLE IF EXISTS legacy_scans;
DROP TABLE IF EXISTS article_duplicate_archive;
