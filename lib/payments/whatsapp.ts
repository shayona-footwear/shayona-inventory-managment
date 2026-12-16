// WhatsApp receipts (owner 10 Dec 2026). Server only.
//
// The shop's WhatsApp is a linked device (WhatsApp Web, QR scanned once — the way the old ERP sends
// bills) run by a small program on the office PC: tools/whatsapp-sender. The app never talks to
// WhatsApp itself. It only queues receipt_messages rows with channel 'whatsapp' (migration 0031
// already allows it) and the PC program:
//   1. hears about new rows from a short "wake" email to the shop's own Gmail (IMAP IDLE on the PC),
//      so nothing polls the database and Neon can sleep (Free plan, 100 CU-hours a month);
//   2. GET /api/whatsapp/outbox  — the queued rows, text ready to send, and its settings (1 query);
//   3. POST /api/whatsapp/outbox — sent / retry / failed for each one (1 update);
//   4. GET /api/whatsapp/config  — the Gmail to watch, only when it changed (1 query);
//   5. POST /api/whatsapp/status — connected / linking (QR) / logged out, only when it changes (1 write).
// It also asks once when it starts and once at 9:00, for anything queued while it was off or at night.
//
// Switches: env WHATSAPP_SENDER_TOKEN = the PC program's secret (unset = WhatsApp off: nothing is
// queued). Master → Settings (lib/settings/messages.ts): test (shop's own chat, headed with the
// number it would have gone to) or real shopkeepers, sending hours, daily limit, "Link again".

import { sql } from 'drizzle-orm'
import { timingSafeEqual } from 'node:crypto'
import type { DbOrTx, Tx } from '@/lib/db/types'
import { SETTING_BILL_EMAIL_SENDER, senderFromSetting, sendMail } from '@/lib/bill-email'
import { indianMobile } from './mobile'
import { SETTING_MESSAGES, SETTING_WA_LINK, normalizeMessageSettings } from '@/lib/settings/messages'
import { PHOTO_DUE_COLUMNS, cleanRequest, cleanRuns, normalizePhotoSettings, photoDue, type PhotoDue } from '@/lib/stock-photos/settings'

/** Subject of the wake email the PC program waits for (it deletes it after reading). */
export const WAKE_SUBJECT = 'Shayona WhatsApp sender: new messages'
/** Messages wait this long for the office PC (off, asleep, no internet); older ones are too late to matter. */
export const MAX_AGE_DAYS = 30
/** Tries before a message is given up as failed (a temporary problem is retried). */
export const MAX_ATTEMPTS = 5

export function whatsappEnabled(): boolean {
  return Boolean(process.env.WHATSAPP_SENDER_TOKEN)
}

// indianMobile lives in ./mobile (pure, so the bill WhatsApp dialog checks a typed number the same way).
export { indianMobile } from './mobile'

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
export async function queueWhatsApp(tx: Tx, paymentId: number, kind: 'receipt' | 'correction', phones: string[], body: string, toParties: boolean):
  Promise<{ messageId: number; status: 'queued' | 'no_address'; toAddress: string; testInbox: boolean } | null> {
  if (!whatsappEnabled()) return null
  const to = indianMobile(...phones)
  const test = !toParties
  // While testing, the shop's own chat gets it even when the party has no mobile (so it can be checked).
  const status = to || test ? 'queued' : 'no_address'
  const row = (await tx.execute<{ id: string }>(sql`
    INSERT INTO receipt_messages ("paymentId", kind, channel, "toAddress", "testInbox", body, status)
    VALUES (${paymentId}, ${kind}, 'whatsapp', ${to}, ${test}, ${body}, ${status})
    ON CONFLICT ("paymentId", kind, channel) DO NOTHING
    RETURNING id`)).rows[0]
  return row ? { messageId: Number(row.id), status, toAddress: to, testInbox: test } : null
}

/**
 * Queue bills for the office PC (migration 0041): one message per bill, its PDF sent with `text`.
 * A bill already waiting is not queued again. Test mode = the shop's own chat. 1 statement; none when off.
 */
export async function queueBillWhatsApp(db: DbOrTx, bills: Array<{ orderId: number; mobile: string; text: string }>, toParties: boolean):
  Promise<{ queued: number[]; waiting: number[] }> {
  if (!whatsappEnabled() || bills.length === 0) return { queued: [], waiting: [] }
  const rows = bills.map((b) => ({ orderId: b.orderId, to: b.mobile, body: b.text }))
  const r = await db.execute<{ orderId: number }>(sql`
    INSERT INTO receipt_messages ("orderId", kind, channel, "toAddress", "testInbox", body, status)
    SELECT x."orderId", 'bill', 'whatsapp', x."to", ${!toParties}, x.body, 'queued'
    FROM json_to_recordset(${JSON.stringify(rows)}::json) AS x("orderId" int, "to" text, body text)
    ON CONFLICT ("orderId") WHERE kind = 'bill' AND status = 'queued' DO NOTHING
    RETURNING "orderId"`)
  const queued = r.rows.map((x) => Number(x.orderId))
  return { queued, waiting: bills.map((b) => b.orderId).filter((id) => !queued.includes(id)) }
}

/** The bill a queued bill message is for (the office PC fetches its PDF). 1 query. */
export async function billMessageOrder(db: DbOrTx, messageId: number): Promise<number | null> {
  const r = (await db.execute<{ orderId: number | null }>(sql`
    SELECT "orderId" FROM receipt_messages WHERE id = ${messageId} AND kind = 'bill' AND channel = 'whatsapp' AND status = 'queued'`)).rows[0]
  return r?.orderId != null ? Number(r.orderId) : null
}

export interface OutboxMessage {
  id: number
  /** 10-digit Indian mobile, or 'self' = the shop's own chat (test). */
  to: string
  text: string
  /** A bill (migration 0041): send its PDF from GET /api/whatsapp/bill?id=<id>, with text as the caption. */
  bill?: true
}

/** What the PC needs besides the messages; it changes when an admin saves Master → Settings. */
export interface SenderConfig {
  sendFrom: number
  sendTo: number
  dailyLimit: number
  /** The last "Link again" (ISO; '' = never): the PC links anew when this is newer than what it handled. */
  linkRequestedAt: string
  /** When the Gmail sender was last changed (ISO; '' = never set): the PC fetches it again when this moves. */
  gmailAt: string
}

/**
 * What the PC program sends next, oldest first, with its settings, and the stock photos due for the
 * WhatsApp groups (lib/stock-photos/settings.ts; null = none). 1 query (receipt_messages_unsent_idx).
 */
export async function whatsappOutbox(db: DbOrTx, limit = 20): Promise<{ messages: OutboxMessage[]; config: SenderConfig; stockPhotos: PhotoDue | null }> {
  const r = (await db.execute<{ messages: Array<{ id: string; kind: string; toAddress: string; testInbox: boolean; body: string }> | null; settings: unknown; link: unknown; gmailAt: string | null; photoSettings: unknown; photoRuns: unknown; photoRequest: unknown }>(sql`
    SELECT (SELECT json_agg(m ORDER BY m.id) FROM (
              SELECT id, kind, "toAddress", "testInbox", body FROM receipt_messages
              WHERE channel = 'whatsapp' AND status = 'queued' AND "createdAt" > now() - make_interval(days => ${MAX_AGE_DAYS})
              ORDER BY id LIMIT ${Math.min(Math.max(1, limit), 50)}) m) AS messages,
           (SELECT value FROM app_settings WHERE key = ${SETTING_MESSAGES}) AS settings,
           (SELECT value FROM app_settings WHERE key = ${SETTING_WA_LINK}) AS link,
           (SELECT "updatedAt" FROM app_settings WHERE key = ${SETTING_BILL_EMAIL_SENDER}) AS "gmailAt",
           ${PHOTO_DUE_COLUMNS}`)).rows[0]
  const s = normalizeMessageSettings(r.settings)
  return {
    messages: (r.messages ?? []).map((m) => ({
      id: Number(m.id),
      ...(m.testInbox ? { to: 'self', text: `${testHeader(m.toAddress)}\n\n${m.body}` } : { to: m.toAddress, text: m.body }),
      ...(m.kind === 'bill' ? { bill: true as const } : {}),
    })),
    config: {
      sendFrom: s.sendFrom, sendTo: s.sendTo, dailyLimit: s.dailyLimit,
      linkRequestedAt: String((r.link as { requestedAt?: string } | null)?.requestedAt ?? ''),
      gmailAt: r.gmailAt ? new Date(r.gmailAt).toISOString() : '',
    },
    stockPhotos: photoDue(normalizePhotoSettings(r.photoSettings), cleanRuns(r.photoRuns), cleanRequest(r.photoRequest)),
  }
}

/**
 * The Gmail the PC watches for wake emails = the app's bill-email sender, so changing it in
 * Master → Settings moves the PC too. Only to the PC (secret token, HTTPS). 1 query.
 */
export async function senderGmail(db: DbOrTx): Promise<{ user: string; password: string; gmailAt: string } | null> {
  const r = (await db.execute<{ value: unknown; updatedAt: string }>(sql`
    SELECT value, "updatedAt" FROM app_settings WHERE key = ${SETTING_BILL_EMAIL_SENDER}`)).rows[0]
  if (!r) return null
  try {
    const s = senderFromSetting(r.value as { email: string; password: string } | null)
    return { user: s.email, password: s.password, gmailAt: new Date(r.updatedAt).toISOString() }
  } catch {
    return null
  }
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

/**
 * The office's Resend on a WhatsApp message: back in the queue with fresh tries. 1 update.
 * toMobile (owner, 15 Dec 2026): the number typed in the box (filled with the party's, can be changed);
 * with it a message that had no mobile number can go too. '' = keep the number it had.
 */
export async function requeueWhatsApp(db: DbOrTx, messageId: number, toMobile = ''): Promise<boolean> {
  const res = await db.execute(sql`
    UPDATE receipt_messages SET status = 'queued', attempts = 0, "lastError" = '',
      "toAddress" = CASE WHEN ${toMobile}::text = '' THEN "toAddress" ELSE ${toMobile}::text END
    WHERE id = ${messageId} AND channel = 'whatsapp'
      AND (status IN ('queued', 'failed') OR (status = 'no_address' AND ${toMobile}::text <> ''))`)
  return (res.rowCount ?? 0) > 0
}

/**
 * Tell the PC program there is something to send (or a setting changed): an email from the shop's
 * Gmail to itself — and to `alsoTo` (the old Gmail, when it was just changed, which the PC is still
 * watching). Never throws (a lost wake is picked up at the next start / 9:00 check). 1 query + Gmail.
 */
export async function wakeWhatsAppSender(db: DbOrTx, alsoTo: string[] = []): Promise<void> {
  if (!whatsappEnabled()) return
  try {
    const r = (await db.execute<{ value: unknown }>(sql`SELECT value FROM app_settings WHERE key = ${SETTING_BILL_EMAIL_SENDER}`)).rows[0]
    const sender = senderFromSetting(r?.value as { email: string; password: string } | null)
    const text = 'This email tells the WhatsApp sender on the office PC that a receipt is waiting or a setting changed. It deletes it by itself.'
    const to = [...new Set([sender.email, ...alsoTo.filter(Boolean)].map((e) => e.toLowerCase()))]
    await sendMail(sender, { to, subject: WAKE_SUBJECT, text, html: `<p>${text}</p>`, fromName: 'Shayona' })
  } catch (e) {
    console.error('[whatsapp] wake email not sent:', e instanceof Error ? e.message : e)
  }
}
