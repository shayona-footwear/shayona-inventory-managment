-- detect: select to_regclass('public.receipt_messages') is not null as present
-- requires-backup
--
-- Salesman collections (owner, 26 Nov – 6 Dec 2026). Was 9001 on the test branch; the development
-- database already has it from there, so every statement here is safe to run again (IF NOT EXISTS /
-- OR REPLACE).
--
-- A salesman records the cash / UPI / cheque a shopkeeper hands him (payments.source = 'salesman',
-- status 'pending': NOT counted, no ledger entry — the columns exist since 0017). The shopkeeper is
-- sent a receipt, so a salesman who writes ₹4,000 for ₹5,000 is caught by the shopkeeper. The office
-- then accepts it (counted, onto that day's cash / bank slip) or marks it "not handed over" (never
-- counted; the shopkeeper gets a correction).
--
-- receipt_messages  one row per message to a shopkeeper (receipt / correction), with its delivery
--                   state. The money row never depends on the message: a failed send is retried.
-- payments_guard    one more allowed move: when the office accepts a salesman's collection
--                   (pending → active), the same update may put it on that day's slip (slipId,
--                   bankAccountId, both empty before). Everything else stays unchangeable.
-- payments_collected_idx  a salesman's collections by day.
--
-- No existing row changes. Rollback: 0031_salesman_collections.down.sql (drops receipt_messages).

CREATE TABLE IF NOT EXISTS receipt_messages (
  id                bigserial PRIMARY KEY,
  "paymentId"       bigint  NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  kind              text    NOT NULL CHECK (kind IN ('receipt', 'correction')),
  channel           text    NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  "toAddress"       text    NOT NULL DEFAULT '',             -- the party's address ('' = none on file)
  "testInbox"       boolean NOT NULL DEFAULT false,          -- sent to the shop's own inbox instead
  subject           text    NOT NULL DEFAULT '',
  body              text    NOT NULL CHECK (body <> ''),
  status            text    NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'no_address')),
  attempts          integer NOT NULL DEFAULT 0,
  "lastError"       text    NOT NULL DEFAULT '',
  "sentTo"          text    NOT NULL DEFAULT '',             -- where it actually went
  "sentAt"          timestamptz,
  "createdAt"       timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("paymentId", kind, channel),
  CONSTRAINT receipt_messages_sent CHECK ((status = 'sent') = ("sentAt" IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS receipt_messages_unsent_idx ON receipt_messages ("createdAt") WHERE status IN ('queued', 'failed');

CREATE INDEX IF NOT EXISTS payments_collected_idx ON payments ("receivedOn" DESC, "collectedBy", id DESC) WHERE source = 'salesman';

CREATE OR REPLACE FUNCTION payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE keep text[] := ARRAY['status','countedOn','countedBy','countedByName','reversedAt','reversedBy','reversedByName','reversalReason'];
BEGIN
  IF coalesce(current_setting('shayona.restore', true), '') = 'on' THEN RETURN coalesce(NEW, OLD); END IF;  -- db:restore
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'payments are never deleted. Reverse the payment instead.'; END IF;
  IF OLD."statementLineId" IS NULL AND NEW."statementLineId" IS NOT NULL
     AND (to_jsonb(NEW) - 'statementLineId') = (to_jsonb(OLD) - 'statementLineId') THEN
    RETURN NEW;  -- linked to its statement line (0020)
  END IF;
  -- 0031: a salesman's collection accepted by the office goes onto that day's slip in the same update.
  IF OLD.source = 'salesman' AND OLD.status = 'pending' AND NEW.status = 'active'
     AND OLD."slipId" IS NULL AND OLD."bankAccountId" IS NULL THEN
    keep := keep || ARRAY['slipId', 'bankAccountId'];
  END IF;
  IF NOT ((OLD.status = 'pending' AND NEW.status IN ('active', 'returned'))
       OR (OLD.status = 'active'  AND NEW.status IN ('bounced', 'reversed')))
     OR (to_jsonb(NEW) - keep) IS DISTINCT FROM (to_jsonb(OLD) - keep)
     OR (OLD."countedOn" IS NOT NULL AND NEW."countedOn" IS DISTINCT FROM OLD."countedOn") THEN
    RAISE EXCEPTION 'payments cannot be edited; only the status moves pending → deposited / returned, deposited → bounced / reversed.';
  END IF;
  RETURN NEW;
END $$;
