-- Rollback of 0033_salesman_day_sheets.sql: salesmen's expenses / other firms' money and the
-- deposit links are dropped. Cash collections already counted stay counted (payments, ledger).

DROP TABLE IF EXISTS salesman_day_entries;
DROP TABLE IF EXISTS salesman_deposits;
