-- detect: select exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid where t.relname = 'sale_bills' and c.conname = 'sale_bills_roundOffPaise_check' and pg_get_constraintdef(c.oid) like '%retailerId%') as present
--
-- Walk-in "Amount received" (owner, 10 Dec 2026). A walk-in customer pays a round amount (bill ₹1,437,
-- paid ₹1,400): the bill total becomes the amount received and the gap is saved as the round off
-- (lib/billing/bill-totals.ts withReceived; at most 10 % below the bill, never above it).
--
-- sale_bills."roundOffPaise" was limited to −99..99 paise. Party bills keep that limit. A walk-in bill
-- (no retailer, no ledger entry) may also round DOWN by more. The total check
-- (grandTotal = taxable + GST + round off) is unchanged.
--
-- No data changed; every existing row already passes. Rollback: 0039_walkin_amount_received.down.sql.

ALTER TABLE sale_bills DROP CONSTRAINT "sale_bills_roundOffPaise_check";
ALTER TABLE sale_bills ADD CONSTRAINT "sale_bills_roundOffPaise_check"
  CHECK ("roundOffPaise" BETWEEN -99 AND 99 OR ("retailerId" IS NULL AND "roundOffPaise" < 0));
