-- Rollback of 0031_salesman_collections. Take a backup first. Salesman collections
-- already recorded stay in payments (source 'salesman'); only their message log is dropped.

-- payments_guard: back to the 0020 rules.
CREATE OR REPLACE FUNCTION payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE keep text[] := ARRAY['status','countedOn','countedBy','countedByName','reversedAt','reversedBy','reversedByName','reversalReason'];
BEGIN
  IF coalesce(current_setting('shayona.restore', true), '') = 'on' THEN RETURN coalesce(NEW, OLD); END IF;  -- db:restore
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'payments are never deleted. Reverse the payment instead.'; END IF;
  IF OLD."statementLineId" IS NULL AND NEW."statementLineId" IS NOT NULL
     AND (to_jsonb(NEW) - 'statementLineId') = (to_jsonb(OLD) - 'statementLineId') THEN
    RETURN NEW;  -- linked to its statement line
  END IF;
  IF NOT ((OLD.status = 'pending' AND NEW.status IN ('active', 'returned'))
       OR (OLD.status = 'active'  AND NEW.status IN ('bounced', 'reversed')))
     OR (to_jsonb(NEW) - keep) IS DISTINCT FROM (to_jsonb(OLD) - keep)
     OR (OLD."countedOn" IS NOT NULL AND NEW."countedOn" IS DISTINCT FROM OLD."countedOn") THEN
    RAISE EXCEPTION 'payments cannot be edited; only the status moves pending → deposited / returned, deposited → bounced / reversed.';
  END IF;
  RETURN NEW;
END $$;
DROP INDEX IF EXISTS payments_collected_idx;
DROP TABLE IF EXISTS receipt_messages;
DELETE FROM schema_migrations WHERE version = '0031';
