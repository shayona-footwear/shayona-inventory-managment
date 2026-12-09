// WhatsApp receipts (owner 10 Dec 2026). Server only.
//
// The shop's WhatsApp is a linked device (WhatsApp Web, QR scanned once — the way the old ERP sends
// bills) run by a small program on the office PC: tools/whatsapp-sender. The app never talks to
// WhatsApp itself. It only queues receipt_messages rows with channel 'whatsapp' (migration 0031
// already allows it) and the PC program:
//   1. hears about new rows from a short "wake" email to the shop's own Gmail (IMAP IDLE on the PC),
//      so nothing polls the database and Neon can sleep (Free plan, 100 CU-hours a month);
//   2. GET /api/whatsapp/outbox  — the queued rows, text ready to send (1 query);
//   3. POST /api/whatsapp/outbox — sent / retry / failed for each one (1 update).
// It also asks once when it starts and once at 9:00, for anything queued while it was off or at night.
//
// Switches (Vercel env):
//   WHATSAPP_SENDER_TOKEN  the PC program's secret. Unset = WhatsApp off: nothing is queued.
//   WHATSAPP_TO_PARTIES    'on' = real shopkeepers. Otherwise every message goes to the shop's own
//                          WhatsApp ("Message yourself"), headed with the number it would have gone to.

import { sql } from 'drizzle-orm'
import { timingSafeEqual } from 'node:crypto'
import type { DbOrTx, Tx } from '@/lib/db/types'
import { SETTING_BILL_EMAIL_SENDER, senderFromSetting, sendMail } from '@/lib/bill-email'

/** Subject of the wake email the PC program waits for (it deletes it after reading). */
export const WAKE_SUBJECT = 'Shayona WhatsApp sender: new messages'
/** Messages wait this long for the office PC (off, asleep, no internet); older ones are too late to matter. */
export const MAX_AGE_DAYS = 30
/** Tries before a message is given up as failed (a temporary problem is retried). */
export const MAX_ATTEMPTS = 5

export function whatsappEnabled(): boolean {
  return Boolean(process.env.WHATSAPP_SENDER_TOKEN)
}

export function whatsappToParties(): boolean {
  return process.env.WHATSAPP_TO_PARTIES === 'on'
}

/**
 * An Indian mobile as 10 digits ('' = none). Takes the first mobile in the text, so
 * "+91 98250 12345 / 0261-2345678" gives 9825012345. Landlines are not on WhatsApp.
 */
export function indianMobile(...phones: string[]): string {
  for (const phone of phones) {
    for (const part of String(phone ?? '').split(/[,/;|]|\s{2,}/)) {
      let d = part.replace(/\D/g, '')
      if (d.length === 12 && d.startsWith('91')) d = d.slice(2)
      else if (d.length === 11 && d.startsWith('0')) d = d.slice(1)
      if (/^[6-9]\d{9}$/.test(d)) return d
    }
  }
  return ''
}

/** The PC program's secret, checked in constant time. False when WhatsApp is off. */
export function senderTokenOk(header: string | null): boolean {
  const want = process.env.WHATSAPP_SENDER_TOKEN ?? ''
  const got = (header ?? '').replace(/^Bearer\s+/i, '')
  if (!want || !got) return false
  const a = Buffer.from(got), b = Buffer.from(want)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** What the test chat shows above the receipt. */
export function testHeader(mobile: string): string {
  return `[TEST — would go to ${mobile ? `+91 ${mobile}` : 'nobody: no mobile number for this party'}]`
}

/** Queue the WhatsApp copy of a receipt / correction (same text as the email). 1 statement; none when off. */
export async function queueWhatsApp(tx: Tx, paymentId: number, kind: 'receipt' | 'correction', phones: string[], body: string):
  Promise<{ messageId: number; status: 'queued' | 'no_address'; toAddress: string; testInbox: boolean } | null> {
  if (!whatsappEnabled()) return null
  const to = indianMobile(...phones)
  const test = !whatsappToParties()
  // While testing, the shop's own chat gets it even when the party has no mobile (so it can be checked).
  const status = to || test ? 'queued' : 'no_address'
  const row = (await tx.execute<{ id: string }>(sql`
    INSERT INTO receipt_messages ("paymentId", kind, channel, "toAddress", "testInbox", body, status)
    VALUES (${paymentId}, ${kind}, 'whatsapp', ${to}, ${test}, ${body}, ${status})
    ON CONFLICT ("paymentId", kind, channel) DO NOTHING
    RETURNING id`)).rows[0]
  return row ? { messageId: Number(row.id), status, toAddress: to, testInbox: test } : null
}

export interface OutboxMessage {
  id: number
  /** 10-digit Indian mobile, or 'self' = the shop's own chat (test). */
  to: string
  text: string
}

/** What the PC program sends next, oldest first. 1 query (receipt_messages_unsent_idx). */
export async function whatsappOutbox(db: DbOrTx, limit = 20): Promise<OutboxMessage[]> {
  const rows = (await db.execute<{ id: string; toAddress: string; testInbox: boolean; body: string }>(sql`
    SELECT id, "toAddress", "testInbox", body FROM receipt_messages
    WHERE channel = 'whatsapp' AND status = 'queued' AND "createdAt" > now() - make_interval(days => ${MAX_AGE_DAYS})
    ORDER BY id LIMIT ${Math.min(Math.max(1, limit), 50)}`)).rows
  return rows.map((r) => r.testInbox
    ? { id: Number(r.id), to: 'self', text: `${testHeader(r.toAddress)}\n\n${r.body}` }
    : { id: Number(r.id), to: r.toAddress, text: r.body })
}

export type SendReport = { id: number; result: 'sent' | 'retry' | 'failed'; error?: string; sentTo?: string }

/**
 * The PC program's answer for one message. 'retry' = a temporary problem (no internet): it stays
 * queued until MAX_ATTEMPTS, then it is failed. Only a queued WhatsApp row changes. 1 update.
 */
export async function reportWhatsApp(db: DbOrTx, r: SendReport): Promise<boolean> {
  const error = String(r.error ?? '').slice(0, 500)
  const sentTo = String(r.sentTo ?? '').slice(0, 40)
  const res = await db.execute(sql`
    UPDATE receipt_messages SET attempts = attempts + 1, "lastError" = ${r.result === 'sent' ? '' : error || 'Not sent.'},
      status = CASE WHEN ${r.result} = 'sent' THEN 'sent'
                    WHEN ${r.result} = 'failed' OR attempts + 1 >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'queued' END,
      "sentTo" = ${r.result === 'sent' ? sentTo : ''},
      "sentAt" = ${r.result === 'sent' ? sql`now()` : null}
    WHERE id = ${r.id} AND channel = 'whatsapp' AND status = 'queued'`)
  return (res.rowCount ?? 0) > 0
}

/** The office's Resend on a WhatsApp message: back in the queue with fresh tries. 1 update. */
export async function requeueWhatsApp(db: DbOrTx, messageId: number): Promise<boolean> {
  const res = await db.execute(sql`
    UPDATE receipt_messages SET status = 'queued', attempts = 0, "lastError" = ''
    WHERE id = ${messageId} AND channel = 'whatsapp' AND status IN ('queued', 'failed')`)
  return (res.rowCount ?? 0) > 0
}

/**
 * Tell the PC program there is something to send: an email from the shop's Gmail to itself. Never
 * throws (a lost wake is picked up at the next start / 9:00 check). 1 query + Gmail.
 */
export async function wakeWhatsAppSender(db: DbOrTx): Promise<void> {
  if (!whatsappEnabled()) return
  try {
    const r = (await db.execute<{ value: unknown }>(sql`SELECT value FROM app_settings WHERE key = ${SETTING_BILL_EMAIL_SENDER}`)).rows[0]
    const sender = senderFromSetting(r?.value as { email: string; password: string } | null)
    const text = 'This email tells the WhatsApp sender on the office PC that a receipt is waiting. It deletes it by itself.'
    await sendMail(sender, { to: [sender.email], subject: WAKE_SUBJECT, text, html: `<p>${text}</p>`, fromName: 'Shayona' })
  } catch (e) {
    console.error('[whatsapp] wake email not sent:', e instanceof Error ? e.message : e)
  }
}
