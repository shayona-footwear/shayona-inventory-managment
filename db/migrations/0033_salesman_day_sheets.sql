-- detect: select to_regclass('public.salesman_day_entries') is not null as present
--
-- Salesman day sheets (owner, 6 Dec 2026). A salesman's day: the cash he collected (salesman
-- collections, 0031) minus his expenses plus money he carries for another firm = what he deposits
-- in the bank. The bank statement's cash-deposit line confirms the day: its cash collections are
-- counted then (no more Accept button; UPI and cheques are confirmed line by line from the statement).
--
-- salesman_day_entries  his expenses (diesel, food …) and other firms' money, typed on the phone
--                       (clientId: a resend from the phone's outbox saves once). Only a record here:
--                       the accounts stay in the old software. Removed (not deleted) while undeposited.
-- salesman_deposits     a bank statement line that is (part of) a salesman's deposit for a day; the
--                       entries it covered point at it. A day may be deposited in parts.
--
-- No existing row changes. Rollback: 0033_salesman_day_sheets.down.sql.

CREATE TABLE salesman_deposits (
  id                bigserial PRIMARY KEY,
  "statementLineId" bigint  NOT NULL REFERENCES bank_statement_lines(id) ON DELETE RESTRICT,
  "salesmanId"      text    NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT,
  day               date    NOT NULL,
  "cashPaise"       bigint  NOT NULL,                     -- cash collections counted by this deposit
  "expensesPaise"   bigint  NOT NULL,
  "otherPaise"      bigint  NOT NULL,                     -- other firms' money in it
  "depositPaise"    bigint  NOT NULL CHECK ("depositPaise" = "cashPaise" - "expensesPaise" + "otherPaise"),
  "createdAt"       timestamptz NOT NULL DEFAULT now(),
  "createdBy"       text REFERENCES "user"(id) ON DELETE SET NULL,
  "createdByName"   text NOT NULL DEFAULT ''
);
CREATE INDEX salesman_deposits_day_idx ON salesman_deposits ("salesmanId", day);
CREATE INDEX salesman_deposits_line_idx ON salesman_deposits ("statementLineId");

CREATE TABLE salesman_day_entries (
  id                bigserial PRIMARY KEY,
  "clientId"        uuid    NOT NULL UNIQUE,
  "salesmanId"      text    NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT,
  "salesmanName"    text    NOT NULL DEFAULT '',
  day               date    NOT NULL,
  kind              text    NOT NULL CHECK (kind IN ('expense', 'other_firm')),
  label             text    NOT NULL CHECK (label <> ''),  -- the expense ("Diesel") / whose money
  "amountPaise"     bigint  NOT NULL CHECK ("amountPaise" > 0),
  note              text    NOT NULL DEFAULT '',
  "depositId"       bigint  REFERENCES salesman_deposits(id) ON DELETE RESTRICT,
  "removedAt"       timestamptz,
  "removedByName"   text,
  "createdAt"       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT salesman_day_entries_removed CHECK ("removedAt" IS NULL OR "depositId" IS NULL)
);
CREATE INDEX salesman_day_entries_day_idx ON salesman_day_entries ("salesmanId", day) WHERE "removedAt" IS NULL;
