// Master → Settings (owner, 10 Dec 2026): what goes to shopkeepers, and the office PC's WhatsApp.
// Server only. Stored in app_settings (migration 0009), so no new table:
//
//   messages.settings   { emailToParties, whatsappToParties, sendFrom, sendTo, dailyLimit } — admin
//   whatsapp.status     what the office PC last said: connected / linking (+ QR) / logged out — the PC
//   whatsapp.link       { requestedAt }: an admin pressed "Link again" — admin
//
// The PC learns of a change from the wake email (lib/payments/whatsapp.ts) and reads it with its
// next outbox call (same query), so nothing polls. Collect reads messages.settings inside the party
// query it already makes (no extra query).

import { sql } from 'drizzle-orm'
import type { Actor, Db, DbOrTx } from '@/lib/db/types'
import { audit } from '@/lib/audit'

export const SETTING_MESSAGES = 'messages.settings'
export const SETTING_WA_STATUS = 'whatsapp.status'
export const SETTING_WA_LINK = 'whatsapp.link'

export interface MessageSettings {
  /** Receipt emails go to the party's own email (else the shop's Gmail, as a test). */
  emailToParties: boolean
  /** WhatsApp receipts go to the party's mobile (else the shop's own chat, as a test). */
  whatsappToParties: boolean
  /** Sending hours, India time: from sendFrom:00 up to sendTo:00. */
  sendFrom: number
  sendTo: number
  /** At most this many WhatsApp messages a day. */
  dailyLimit: number
}

export const DAILY_LIMIT_MAX = 1000

/** Before anything was saved: the old switches (env), test mode, 9:00–21:00, 300 a day. */
export function defaultMessageSettings(): MessageSettings {
  return {
    emailToParties: process.env.RECEIPT_EMAIL_TO_PARTIES === 'on',
    whatsappToParties: process.env.WHATSAPP_TO_PARTIES === 'on',
    sendFrom: 9, sendTo: 21, dailyLimit: 300,
  }
}

const hour = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 24 ? (v as number) : null)

/** A stored value made safe (missing or broken parts fall back to the defaults). */
export function normalizeMessageSettings(v: unknown): MessageSettings {
  const d = defaultMessageSettings()
  const x = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const from = hour(x.sendFrom), to = hour(x.sendTo)
  const hoursOk = from !== null && to !== null && from < to
  const limit = Number(x.dailyLimit)
  return {
    emailToParties: typeof x.emailToParties === 'boolean' ? x.emailToParties : d.emailToParties,
    whatsappToParties: typeof x.whatsappToParties === 'boolean' ? x.whatsappToParties : d.whatsappToParties,
    sendFrom: hoursOk ? from : d.sendFrom,
    sendTo: hoursOk ? to : d.sendTo,
    dailyLimit: Number.isInteger(limit) && limit >= 1 && limit <= DAILY_LIMIT_MAX ? limit : d.dailyLimit,
  }
}

/** What an admin typed, checked. Throws a plain message. */
export function cleanMessageSettings(raw: unknown): MessageSettings {
  const x = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const from = hour(Number(x.sendFrom)), to = hour(Number(x.sendTo))
  if (from === null || to === null) throw new Error('Choose the sending hours (0 to 24).')
  if (from >= to) throw new Error('The sending hours must start before they end.')
  const limit = Number(x.dailyLimit)
  if (!Number.isInteger(limit) || limit < 1 || limit > DAILY_LIMIT_MAX) throw new Error(`The daily limit must be 1 to ${DAILY_LIMIT_MAX}.`)
  return { emailToParties: x.emailToParties === true, whatsappToParties: x.whatsappToParties === true, sendFrom: from, sendTo: to, dailyLimit: limit }
}

export type WhatsAppState = 'connected' | 'linking' | 'logged_out' | 'link_expired'

export interface WhatsAppStatus {
  state: WhatsAppState
  /** The linked number, digits with country code ('' = none). */
  phone: string
  /** The QR to scan while linking ('' otherwise). */
  qr: string
  /** When the PC said this (ISO). */
  at: string
  /** The link request this answers (ISO; '' = none). */
  linkRequestedAt: string
}

const STATES: WhatsAppState[] = ['connected', 'linking', 'logged_out', 'link_expired']

/** What the PC reports, checked. Throws on nonsense. */
export function cleanStatus(raw: unknown): Omit<WhatsAppStatus, 'at'> {
  const x = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const state = x.state as WhatsAppState
  if (!STATES.includes(state)) throw new Error('Unknown state.')
  const phone = String(x.phone ?? '').replace(/\D/g, '').slice(0, 15)
  const qr = state === 'linking' ? String(x.qr ?? '').slice(0, 1000) : ''
  const linkRequestedAt = String(x.linkRequestedAt ?? '').slice(0, 40)
  return { state, phone, qr, linkRequestedAt }
}

/** The PC's report. 1 statement. Not audited: it is the machine's state, not a person's change. */
export async function saveStatus(db: DbOrTx, raw: unknown): Promise<void> {
  const s = cleanStatus(raw)
  await db.execute(sql`
    INSERT INTO app_settings (key, value, "updatedBy", "updatedByName", "updatedAt")
    VALUES (${SETTING_WA_STATUS}, jsonb_build_object('state', ${s.state}::text, 'phone', ${s.phone}::text, 'qr', ${s.qr}::text,
            'linkRequestedAt', ${s.linkRequestedAt}::text, 'at', now()), NULL, 'Office PC', now())
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, "updatedBy" = NULL, "updatedByName" = 'Office PC', "updatedAt" = now()`)
}

export interface MessagesPage {
  settings: MessageSettings
  /** WhatsApp is switched on for this site (the PC's secret is set). */
  whatsappOn: boolean
  status: WhatsAppStatus | null
  /** The last "Link again" (ISO; '' = never). */
  linkRequestedAt: string
  /** WhatsApp messages waiting for the PC, and since when. */
  waiting: number
  oldestWaiting: string | null
  lastSent: string | null
  savedByName: string | null
  savedAt: string | null
}

/** Settings tab and its WhatsApp card. 1 query. */
export async function loadMessagesPage(db: DbOrTx, maxAgeDays: number): Promise<MessagesPage> {
  const r = (await db.execute<{ settings: unknown; savedByName: string | null; savedAt: string | null; status: unknown; link: unknown; waiting: string; oldest: string | null; lastSent: string | null }>(sql`
    SELECT s.value AS settings, s."updatedByName" AS "savedByName", s."updatedAt" AS "savedAt",
           (SELECT value FROM app_settings WHERE key = ${SETTING_WA_STATUS}) AS status,
           (SELECT value FROM app_settings WHERE key = ${SETTING_WA_LINK}) AS link,
           w.n AS waiting, w.oldest,
           (SELECT max("sentAt") FROM receipt_messages WHERE channel = 'whatsapp' AND status = 'sent') AS "lastSent"
    FROM (SELECT 1) one
    LEFT JOIN app_settings s ON s.key = ${SETTING_MESSAGES}
    CROSS JOIN LATERAL (SELECT count(*) AS n, min("createdAt") AS oldest FROM receipt_messages
                        WHERE channel = 'whatsapp' AND status = 'queued' AND "createdAt" > now() - make_interval(days => ${maxAgeDays})) w`)).rows[0]
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null)
  const st = r.status as Partial<WhatsAppStatus> | null
  return {
    settings: normalizeMessageSettings(r.settings),
    whatsappOn: Boolean(process.env.WHATSAPP_SENDER_TOKEN),
    status: st?.state ? { state: st.state, phone: st.phone ?? '', qr: st.qr ?? '', at: iso(st.at) ?? '', linkRequestedAt: st.linkRequestedAt ?? '' } : null,
    linkRequestedAt: String((r.link as { requestedAt?: string } | null)?.requestedAt ?? ''),
    waiting: Number(r.waiting), oldestWaiting: iso(r.oldest), lastSent: iso(r.lastSent),
    savedByName: r.savedByName, savedAt: iso(r.savedAt),
  }
}

/** Save the message settings. 1 transaction (lock, write, audit). */
export async function saveMessageSettings(db: Db, actor: Actor, raw: unknown): Promise<MessageSettings> {
  const next = cleanMessageSettings(raw)
  await db.transaction(async (tx) => {
    const before = (await tx.execute<{ value: unknown }>(sql`SELECT value FROM app_settings WHERE key = ${SETTING_MESSAGES} FOR UPDATE`)).rows[0]?.value ?? null
    await tx.execute(sql`
      INSERT INTO app_settings (key, value, "updatedBy", "updatedByName", "updatedAt")
      VALUES (${SETTING_MESSAGES}, ${JSON.stringify(next)}::jsonb, ${actor.id}, ${actor.name}, now())
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, "updatedBy" = excluded."updatedBy", "updatedByName" = excluded."updatedByName", "updatedAt" = now()`)
    await audit(tx, { actor, action: 'setting.changed', entityType: 'app_setting', entityId: SETTING_MESSAGES, before: before as Record<string, unknown> | null, after: { ...next } })
  })
  return next
}

/** "Link again": the PC logs out and shows a new QR (it hears of it from the wake email). 1 transaction. */
export async function requestLink(db: Db, actor: Actor): Promise<string> {
  const at = new Date().toISOString()
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      INSERT INTO app_settings (key, value, "updatedBy", "updatedByName", "updatedAt")
      VALUES (${SETTING_WA_LINK}, ${JSON.stringify({ requestedAt: at })}::jsonb, ${actor.id}, ${actor.name}, now())
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, "updatedBy" = excluded."updatedBy", "updatedByName" = excluded."updatedByName", "updatedAt" = now()`)
    await audit(tx, { actor, action: 'whatsapp.link_requested', entityType: 'app_setting', entityId: SETTING_WA_LINK, after: { requestedAt: at } })
  })
  return at
}
