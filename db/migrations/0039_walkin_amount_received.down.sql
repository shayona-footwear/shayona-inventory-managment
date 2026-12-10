-- Rollback of 0039_walkin_amount_received.sql. Fails while a walk-in bill has an amount received more
-- than 99 paise below its bill: cancel or edit those bills first.
ALTER TABLE sale_bills DROP CONSTRAINT "sale_bills_roundOffPaise_check";
ALTER TABLE sale_bills ADD CONSTRAINT "sale_bills_roundOffPaise_check" CHECK ("roundOffPaise" BETWEEN -99 AND 99);
