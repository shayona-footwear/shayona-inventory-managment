// Salesman collections (owner 26 Nov – 6 Dec 2026; migration 0031). Server only.
//
//   recordCollection   the salesman, at the shop: cash / UPI / cheque the shopkeeper handed him.
//                      Saved as a payment with source 'salesman', status 'pending' (NOT counted, no
//                      ledger entry) plus the shopkeeper's receipt message, queued. One transaction,
//                      6 statements. The browser's clientId makes a retry or double tap record once.
//                      The salesman cannot edit or delete it.
//   sendMessage        sends one queued / failed email. Runs after the save has answered
//                      (next/server after), so the salesman never waits for Gmail. 2 statements
//                      around the send. The WhatsApp copy (when switched on, +1 statement) is sent
//                      by the office PC: lib/payments/whatsapp.ts.
//   (counting)         the bank statement shows the money: a UPI / cheque line links its collection, a
//                      cash deposit line counts the salesman's day (lib/payments/statements.ts,
//                      lib/payments/day-sheets.ts) — on the statement date, oldest bills first.
//   notHandedOver      the office did NOT get it: never counted (status 'returned', with the reason) and
//                      the shopkeeper is sent a correction — he knows at once if he did pay.
//
// Where messages go: Master → Settings (lib/settings/messages.ts). Until "Receipt emails to parties"
// is on, every email goes to the shop's own Gmail — the bill email sender — headed with the party
// address it would have gone to; the same for WhatsApp (the shop's own chat).

import { sql } from 'drizzle-orm'
import type { Actor, DbOrTx, Tx } from '@/lib/db/types'
import { audit } from '@/lib/audit'
import { normalizeBillTemplate, SETTING_BILL_TEMPLATE } from '@/lib/bill-template'
import { SETTING_BILL_EMAIL_SENDER, senderFromSetting, sendMail } from '@/lib/bill-email'
import { isEmail } from '@/lib/email-address'
import { cleanPaymentInput } from './payments'
import { queueWhatsApp } from './whatsapp'
import { SETTING_MESSAGES, normalizeMessageSettings, type MessageSettings } from '@/lib/settings/messages'
import { correctionText, receiptText, testInboxText, textToHtml, type CollectMode, type ReceiptFacts } from './receipt-message'

export const COLLECT_MODES: readonly CollectMode[] = ['cash', 'upi', 'cheque']

/** Today in India (YYYY-MM-DD). */
export function istDay(now = Date.now()): string {
  return new Date(now + 5.5 * 3600_000).toISOString().slice(0, 10)
}

export type MessageStatus = 'queued' | 'sent' | 'failed' | 'no_address'

export interface RecordedCollection {
  paymentId: number
  receiptNo: string
  partyName: string
  amountPaise: number
  mode: CollectMode
  receivedOn: string
  /** The receipt message (null only for an old row without one). */
  messageId: number | null
  messageStatus: MessageStatus | null
  /** The party's email on file ('' = none). */
  toAddress: string
  testInbox: boolean
  /** The WhatsApp copy (null = WhatsApp off, or a repeat). */
  whatsapp: { messageId: number; status: 'queued' | 'no_address'; toAddress: string; testInbox: boolean } | null
  /** True when this clientId was already recorded (a retry): nothing new was written. */
  repeated: boolean
}

type PartyRow = { id: string; partyName: string; email: string; phone: string; shopPhone: string; tpl: unknown; msg: unknown }

/** The party (locked) with its email, the shop's name / phone from the bill template and the message settings. 1 statement. */
async function lockPartyForMessage(tx: Tx, retailerId: string): Promise<PartyRow> {
  const r = (await tx.execute<PartyRow>(sql`
    SELECT r.id, r."partyName", r.email, r.phone, r."shopPhone", (SELECT value FROM app_settings WHERE key = ${SETTING_BILL_TEMPLATE}) AS tpl,
           (SELECT value FROM app_settings WHERE key = ${SETTING_MESSAGES}) AS msg
    FROM retailers r WHERE r.id = ${retailerId} FOR UPDATE OF r`)).rows[0]
  if (!r) throw new Error('This party is not in the retailer master.')
  return r
}

function shopOf(tpl: unknown): { shopName: string; shopPhone: string } {
  const t = normalizeBillTemplate(tpl)
  return { shopName: t.shopName, shopPhone: t.phone }
}

/** Queue the email for a payment (1 statement) and its WhatsApp copy when that is on (+1). */
async function queueMessage(tx: Tx, paymentId: number, kind: 'receipt' | 'correction', party: PartyRow, m: { subject: string; text: string }) {
  const settings: MessageSettings = normalizeMessageSettings(party.msg)
  const whatsapp = await queueWhatsApp(tx, paymentId, kind, [party.phone, party.shopPhone], m.text, settings.whatsappToParties)
  const to = isEmail(party.email) ? party.email.trim().toLowerCase() : ''
  const test = !settings.emailToParties
  // While testing, the shop inbox gets it even when the party has no email (so it can be checked).
  const status: MessageStatus = to || test ? 'queued' : 'no_address'
  const row = (await tx.execute<{ id: string }>(sql`
    INSERT INTO receipt_messages ("paymentId", kind, channel, "toAddress", "testInbox", subject, body, status)
    VALUES (${paymentId}, ${kind}, 'email', ${to}, ${test}, ${m.subject}, ${m.text}, ${status})
    RETURNING id`)).rows[0]
  return { messageId: Number(row.id), status, toAddress: to, testInbox: test, whatsapp }
}

/** How long a collection may wait on a phone without signal. */
export const MAX_WAIT_DAYS = 7

/**
 * The day the money was taken: the phone's clock when the salesman saved it (it may reach the server
 * later, sent from the phone's outbox), never ahead of now and at most MAX_WAIT_DAYS back. Anything
 * else the screen sends is ignored, so a salesman cannot date money back or forward.
 */
export function collectedDay(collectedAt: unknown, now = Date.now()): string {
  const t = Number(collectedAt)
  if (!Number.isFinite(t) || t <= 0 || t > now) return istDay(now)
  if (now - t > MAX_WAIT_DAYS * 86_400_000) throw new Error(`Saved on the phone more than ${MAX_WAIT_DAYS} days ago: give it to the office by hand.`)
  return istDay(t)
}

/** The salesman records money handed to him at the shop. 6 statements (7 with WhatsApp), one transaction. */
export async function recordCollection(tx: Tx, actor: Actor, raw: unknown, now = Date.now()): Promise<RecordedCollection> {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const mode = r.mode as CollectMode
  if (!COLLECT_MODES.includes(mode)) throw new Error('Choose how it was paid: cash, UPI or cheque.')
  const p = cleanPaymentInput({ ...r, receivedOn: collectedDay(r.collectedAt, now), allocations: [], discounts: [], into: undefined })
  const party = await lockPartyForMessage(tx, p.retailerId)

  const prev = (await tx.execute<{ id: string; receiptNo: string; retailerId: string; amountPaise: string; receivedOn: string; mode: CollectMode; m: string | null; ms: MessageStatus | null; mt: string | null; mi: boolean | null }>(sql`
    SELECT p.id, p."receiptNo", p."retailerId", p."amountPaise", p."receivedOn"::text AS "receivedOn", p.mode,
           m.id AS m, m.status AS ms, m."toAddress" AS mt, m."testInbox" AS mi
    FROM payments p LEFT JOIN receipt_messages m ON m."paymentId" = p.id AND m.kind = 'receipt' AND m.channel = 'email'
    WHERE p."clientId" = ${p.clientId}`)).rows[0]
  if (prev) {
    if (prev.retailerId !== p.retailerId || Number(prev.amountPaise) !== p.amountPaise) throw new Error('This form was already used for another collection. Reload the page.')
    return {
      paymentId: Number(prev.id), receiptNo: prev.receiptNo, partyName: party.partyName, amountPaise: p.amountPaise, mode: prev.mode,
      receivedOn: prev.receivedOn, messageId: prev.m ? Number(prev.m) : null, messageStatus: prev.ms, toAddress: prev.mt ?? '', testInbox: Boolean(prev.mi), whatsapp: null, repeated: true,
    }
  }

  const seq = (await tx.execute<{ prefix: string; n: string; padding: number }>(sql`
    UPDATE document_sequences SET next = next + 1 WHERE name = 'payment_receipt' RETURNING prefix, next - 1 AS n, padding`)).rows[0]
  if (!seq) throw new Error('Receipt numbering is not set up (document_sequences).')
  const receiptNo = `${seq.prefix}${String(seq.n).padStart(seq.padding, '0')}`

  const row = (await tx.execute<{ id: string }>(sql`
    INSERT INTO payments ("clientId", "receiptNo", "retailerId", "receivedOn", "countedOn", mode, "amountPaise", "chequeNo", "chequeBank", "chequeDate",
      reference, note, source, "collectedBy", status, "createdBy", "createdByName")
    VALUES (${p.clientId}, ${receiptNo}, ${p.retailerId}, ${p.receivedOn}::date, NULL, ${mode}, ${p.amountPaise},
      ${p.chequeNo ?? ''}, ${p.chequeBank ?? ''}, ${p.chequeDate ?? null}::date, ${p.reference ?? ''}, ${p.note ?? ''},
      'salesman', ${actor.id}, 'pending', ${actor.id}, ${actor.name})
    RETURNING id`)).rows[0]
  const paymentId = Number(row.id)

  const facts: ReceiptFacts = {
    ...shopOf(party.tpl), partyName: party.partyName, receiptNo, amountPaise: p.amountPaise, mode, receivedOn: p.receivedOn,
    salesmanName: actor.name, chequeNo: p.chequeNo, chequeBank: p.chequeBank, chequeDate: p.chequeDate, reference: p.reference,
  }
  const msg = await queueMessage(tx, paymentId, 'receipt', party, receiptText(facts))
  await audit(tx, {
    actor, action: 'payment.collected', entityType: 'payment', entityId: paymentId,
    after: { receiptNo, retailerId: p.retailerId, partyName: party.partyName, mode, amountPaise: p.amountPaise, message: msg.status, whatsapp: msg.whatsapp?.status ?? null },
  })
  return {
    paymentId, receiptNo, partyName: party.partyName, amountPaise: p.amountPaise, mode, receivedOn: p.receivedOn,
    messageId: msg.messageId, messageStatus: msg.status, toAddress: msg.toAddress, testInbox: msg.testInbox, whatsapp: msg.whatsapp, repeated: false,
  }
}

/**
 * Send one queued / failed message. Never throws: the result says what happened (also saved on the
 * row). 1 query to load it with the sender, the send, 1 update.
 */
export async function sendMessage(db: DbOrTx, messageId: number): Promise<{ status: MessageStatus; error: string; sentTo: string }> {
  const m = (await db.execute<{ channel: 'email' | 'whatsapp'; status: MessageStatus; toAddress: string; testInbox: boolean; subject: string; body: string; sender: unknown }>(sql`
    SELECT channel, status, "toAddress", "testInbox", subject, body, (SELECT value FROM app_settings WHERE key = ${SETTING_BILL_EMAIL_SENDER}) AS sender
    FROM receipt_messages WHERE id = ${messageId}`)).rows[0]
  if (!m) return { status: 'failed', error: 'Message not found.', sentTo: '' }
  if (m.status === 'sent' || m.status === 'no_address') return { status: m.status, error: '', sentTo: '' }
  if (m.channel === 'whatsapp') return { status: 'failed', error: 'A WhatsApp message is sent by the office PC.', sentTo: '' }
  let sentTo = '', error = ''
  try {
    const sender = senderFromSetting(m.sender as { email: string; password: string } | null)
    sentTo = m.testInbox ? sender.email : m.toAddress
    if (!sentTo) throw new Error('No email address for this party.')
    const text = m.testInbox ? testInboxText({ subject: m.subject, text: m.body }, m.toAddress) : { subject: m.subject, text: m.body }
    await sendMail(sender, { to: [sentTo], subject: text.subject, text: text.text, html: textToHtml(text.text), fromName: 'Shayona' })
  } catch (e) {
    error = (e instanceof Error ? e.message : String(e)).slice(0, 500) || 'Not sent.'
  }
  const status: MessageStatus = error ? 'failed' : 'sent'
  await db.execute(sql`
    UPDATE receipt_messages SET status = ${status}, attempts = attempts + 1, "lastError" = ${error},
      "sentTo" = ${error ? '' : sentTo}, "sentAt" = ${error ? null : sql`now()`}
    WHERE id = ${messageId} AND channel = 'email' AND status IN ('queued', 'failed')`)
  return { status, error, sentTo: error ? '' : sentTo }
}

type CollectionLock = {
  id: string; receiptNo: string; retailerId: string; status: string; source: string; mode: CollectMode | 'bank'
  amountPaise: string; receivedOn: string; chequeNo: string; chequeBank: string; chequeDate: string | null; reference: string; createdByName: string
}

/** A salesman's collection, locked. 1 statement. */
async function lockCollection(tx: Tx, paymentId: number): Promise<CollectionLock> {
  const p = (await tx.execute<CollectionLock>(sql`
    SELECT id, "receiptNo", "retailerId", status, source, mode, "amountPaise", "receivedOn"::text AS "receivedOn",
           "chequeNo", "chequeBank", "chequeDate"::text AS "chequeDate", reference, "createdByName"
    FROM payments WHERE id = ${paymentId} FOR UPDATE`)).rows[0]
  if (!p || p.source !== 'salesman') throw new Error('Collection not found.')
  if (p.status !== 'pending') throw new Error(`Receipt ${p.receiptNo} is already ${p.status === 'active' ? 'counted' : p.status}.`)
  return p
}

/** The office did NOT get the money: never counted; the shopkeeper is sent a correction. 5 statements (6 with WhatsApp). */
export async function notHandedOver(tx: Tx, actor: Actor, paymentId: number, reason: unknown): Promise<{ receiptNo: string; messageId: number; messageStatus: MessageStatus; whatsappQueued: boolean }> {
  const why = String(reason ?? '').trim().slice(0, 300)
  if (!why) throw new Error('Type the reason.')
  const p = await lockCollection(tx, paymentId)
  const party = await lockPartyForMessage(tx, p.retailerId)
  await tx.execute(sql`
    UPDATE payments SET status = 'returned', "reversedAt" = now(), "reversedBy" = ${actor.id}, "reversedByName" = ${actor.name}, "reversalReason" = ${why}
    WHERE id = ${paymentId}`)
  const facts = {
    ...shopOf(party.tpl), partyName: party.partyName, receiptNo: p.receiptNo, amountPaise: Number(p.amountPaise), mode: p.mode as CollectMode,
    receivedOn: p.receivedOn, salesmanName: p.createdByName, reason: why,
  }
  const msg = await queueMessage(tx, paymentId, 'correction', party, correctionText(facts))
  await audit(tx, { actor, action: 'payment.collection_not_received', entityType: 'payment', entityId: paymentId, after: { receiptNo: p.receiptNo, message: msg.status }, reason: why })
  return { receiptNo: p.receiptNo, messageId: msg.messageId, messageStatus: msg.status, whatsappQueued: msg.whatsapp?.status === 'queued' }
}

// ── Reads ─────────────────────────────────────────────────────────────────────

export interface CollectionRow {
  paymentId: number
  receiptNo: string
  retailerId: string
  partyName: string
  mode: CollectMode
  amountPaise: number
  receivedOn: string
  createdAt: string
  salesmanId: string | null
  salesmanName: string
  status: 'pending' | 'active' | 'returned' | 'reversed' | 'bounced'
  chequeNo: string
  chequeBank: string
  chequeDate: string | null
  reference: string
  note: string
  reason: string | null
  countedOn: string | null
  /** The bank whose statement line counted it. */
  bankName: string | null
  /** Latest email (correction if any, else receipt). */
  message: CollectionMessage | null
  /** Latest WhatsApp message, the same way (null = none: WhatsApp was off). */
  whatsapp: CollectionMessage | null
}

export type CollectionMessage = { id: number; kind: 'receipt' | 'correction'; status: MessageStatus; toAddress: string; testInbox: boolean; error: string; attempts: number }

/**
 * A day's salesman collections (the day the money was taken; one that reached the server later from
 * a phone still belongs to its own day), newest first. `salesmanId` limits it to one salesman.
 * 1 query, at most 300 rows.
 */
export async function listCollections(db: DbOrTx, o: { day: string; salesmanId?: string }): Promise<CollectionRow[]> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.day)) throw new Error('Choose the date.')
  const rows = (await db.execute<Record<string, unknown>>(sql`
    SELECT p.id, p."receiptNo", p."retailerId", r."partyName", p.mode, p."amountPaise", p."receivedOn"::text AS "receivedOn", p."createdAt",
           p."collectedBy", p."createdByName", p.status, p."chequeNo", p."chequeBank", p."chequeDate"::text AS "chequeDate", p.reference, p.note,
           p."reversalReason", p."countedOn"::text AS "countedOn", b.name AS "bankName",
           (SELECT json_build_object('id', m.id, 'kind', m.kind, 'status', m.status, 'toAddress', m."toAddress", 'testInbox', m."testInbox",
                   'error', m."lastError", 'attempts', m.attempts)
            FROM receipt_messages m WHERE m."paymentId" = p.id AND m.channel = 'email' ORDER BY (m.kind = 'correction') DESC, m.id DESC LIMIT 1) AS message,
           (SELECT json_build_object('id', m.id, 'kind', m.kind, 'status', m.status, 'toAddress', m."toAddress", 'testInbox', m."testInbox",
                   'error', m."lastError", 'attempts', m.attempts)
            FROM receipt_messages m WHERE m."paymentId" = p.id AND m.channel = 'whatsapp' ORDER BY (m.kind = 'correction') DESC, m.id DESC LIMIT 1) AS whatsapp
    FROM payments p
    JOIN retailers r ON r.id = p."retailerId"
    LEFT JOIN bank_statement_lines l ON l.id = p."statementLineId"
    LEFT JOIN bank_accounts b ON b.id = l."bankAccountId"
    WHERE p.source = 'salesman' AND p."receivedOn" = ${o.day}::date
      AND ${o.salesmanId ? sql`p."collectedBy" = ${o.salesmanId}` : sql`true`}
    ORDER BY p."receivedOn" DESC, p.id DESC
    LIMIT 300`)).rows
  return rows.map((x) => {
    const msgOf = (v: unknown) => { const m = v as (CollectionMessage & { id: number | string }) | null; return m ? { ...m, id: Number(m.id), attempts: Number(m.attempts) } : null }
    return {
      paymentId: Number(x.id), receiptNo: String(x.receiptNo), retailerId: String(x.retailerId), partyName: String(x.partyName),
      mode: x.mode as CollectMode, amountPaise: Number(x.amountPaise), receivedOn: String(x.receivedOn),
      createdAt: new Date(x.createdAt as string).toISOString(),
      salesmanId: (x.collectedBy as string | null) ?? null, salesmanName: String(x.createdByName ?? ''),
      status: x.status as CollectionRow['status'],
      chequeNo: String(x.chequeNo ?? ''), chequeBank: String(x.chequeBank ?? ''), chequeDate: (x.chequeDate as string | null) ?? null,
      reference: String(x.reference ?? ''), note: String(x.note ?? ''), reason: (x.reversalReason as string | null) ?? null,
      countedOn: (x.countedOn as string | null) ?? null, bankName: (x.bankName as string | null) ?? null,
      message: msgOf(x.message), whatsapp: msgOf(x.whatsapp),
    }
  })
}
