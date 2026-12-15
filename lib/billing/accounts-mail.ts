// Bills to the old ERP's accounts by email (owner, 15 Dec 2026). Server only.
//
// The accounts stay in the old ERP, so the accountant there gets the bills as ONE PDF from the shop's
// Gmail (lib/bill-email.ts), Shayona + Sai + Cash:
//   • by hand — Biller → Receipts → "Day to accounts": every active bill of one bill date;
//   • automatically — each evening (Vercel cron, app/api/cron/accounts-bills): every bill MADE since
//     the last automatic email (a bill made after the email goes the next evening; a missed evening
//     is caught up), plus bills edited (new copy attached) or cancelled since then.
// Setting app_settings 'billEmail.accounts' (no migration): addresses, auto on/off, and where the
// automatic email got to (sentUpTo = the last bill time included, kept as Postgres text so no
// microseconds are lost). The two ways are independent: a hand-sent day is not marked as sent.

import { sql } from 'drizzle-orm'
import type { Actor, Db, DbOrTx } from '@/lib/db/types'
import { audit } from '@/lib/audit'
import { BillEmailError, SETTING_BILL_EMAIL_SENDER, sendMail, senderFromSetting } from '@/lib/bill-email'
import { SETTING_BILL_TEMPLATE, normalizeBillTemplate, type BillTemplate } from '@/lib/bill-template'
import { billPdfs, loadBillsForFile, mergePdfs, type BillForFile } from '@/lib/billing/bill-files'
import { BILL_KINDS, BILL_KIND_SQL, billKindOf, istDay, type BillKind } from '@/lib/billing/bill-kind'
import { accountsMailContent, datesText, pdfNameFor, sortForAccounts, type AccountsBillRow, type CancelledRow } from '@/lib/billing/accounts-mail-text'
import { parseEmailList } from '@/lib/email-address'

export const SETTING_ACCOUNTS_MAIL = 'billEmail.accounts'
/** ≈ 40 KB a bill: 250 bills ≈ 10 MB, under Gmail's 25 MB. A day is 20–50 bills. */
export const MAX_ACCOUNTS_BILLS = 250
const MAX_TO = 5
/** Bills younger than this wait for the next run: a bill still being saved is not missed. */
const SETTLE = sql`interval '2 minutes'`

export interface AccountsMailRun { at: string; auto: boolean; bills: number; cancelled: number; error: string | null; byName: string }
export interface AccountsMailSetting {
  to: string[]
  auto: boolean
  /** Automatic email: bills made after this (Postgres timestamptz text) are still to go. */
  sentUpTo: string | null
  last: AccountsMailRun | null
}

export function normalizeAccountsMail(v: unknown): AccountsMailSetting {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<AccountsMailSetting>
  const to = Array.isArray(o.to) ? o.to.map(String).filter(Boolean).slice(0, MAX_TO) : []
  return { to, auto: o.auto === true && to.length > 0, sentUpTo: typeof o.sentUpTo === 'string' && o.sentUpTo ? o.sentUpTo : null, last: o.last && typeof o.last === 'object' ? o.last : null }
}

/** Start of today in India time, as a timestamp the database reads. */
const istMidnight = (now = new Date()) => `${istDay(now)} 00:00:00+05:30`

interface Settings { accounts: AccountsMailSetting; template: BillTemplate; senderValue: unknown }

async function loadSettings(db: DbOrTx, lock = false): Promise<Settings & { locked: boolean }> {
  // The evening run first holds the accounts row, so a second run at the same time does nothing, and
  // then reads (after the lock: a run that just finished is seen with its new stopping point).
  const locked = lock ? (await db.execute(sql`SELECT 1 FROM app_settings WHERE key = ${SETTING_ACCOUNTS_MAIL} FOR UPDATE SKIP LOCKED`)).rows.length > 0 : true
  const r = await db.execute<{ key: string; value: unknown }>(sql`
    SELECT key, value FROM app_settings WHERE key IN (${SETTING_ACCOUNTS_MAIL}, ${SETTING_BILL_TEMPLATE}, ${SETTING_BILL_EMAIL_SENDER})`)
  const get = (k: string) => r.rows.find((x) => x.key === k)?.value
  return { accounts: normalizeAccountsMail(get(SETTING_ACCOUNTS_MAIL)), template: normalizeBillTemplate(get(SETTING_BILL_TEMPLATE) as BillTemplate | undefined), senderValue: get(SETTING_BILL_EMAIL_SENDER), locked }
}

async function writeSetting(db: DbOrTx, value: AccountsMailSetting, actor: Actor): Promise<void> {
  await db.execute(sql`
    INSERT INTO app_settings (key, value, "updatedBy", "updatedByName", "updatedAt")
    VALUES (${SETTING_ACCOUNTS_MAIL}, ${JSON.stringify(value)}::jsonb, ${actor.id}, ${actor.name}, now())
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, "updatedBy" = excluded."updatedBy", "updatedByName" = excluded."updatedByName", "updatedAt" = now()`)
}

/** Master → Settings: the setting as shown. 1 query. */
export async function getAccountsMail(db: DbOrTx): Promise<AccountsMailSetting> {
  const r = await db.execute<{ value: unknown }>(sql`SELECT value FROM app_settings WHERE key = ${SETTING_ACCOUNTS_MAIL}`)
  return normalizeAccountsMail(r.rows[0]?.value)
}

/**
 * Save the addresses and the automatic switch. Turning it on starts from today's bills (not from an
 * old stopping point). 1 transaction (read + write + audit).
 */
export async function saveAccountsMail(db: Db, actor: Actor, input: { to: string; auto: boolean }): Promise<AccountsMailSetting> {
  const { ok, bad } = parseEmailList(String(input.to ?? ''))
  if (bad.length) throw new BillEmailError(`Not an email address: ${bad.join(', ')}`)
  if (ok.length > MAX_TO) throw new BillEmailError(`At most ${MAX_TO} addresses.`)
  if (input.auto && ok.length === 0) throw new BillEmailError('Enter the accounts email address to send automatically.')
  return db.transaction(async (tx) => {
    const r = await tx.execute<{ value: unknown }>(sql`SELECT value FROM app_settings WHERE key = ${SETTING_ACCOUNTS_MAIL} FOR UPDATE`)
    const before = normalizeAccountsMail(r.rows[0]?.value)
    const auto = Boolean(input.auto) && ok.length > 0
    const next: AccountsMailSetting = { ...before, to: ok, auto, sentUpTo: auto && !before.auto ? istMidnight() : before.sentUpTo }
    await writeSetting(tx, next, actor)
    await audit(tx, { actor, action: 'setting.changed', entityType: 'app_setting', entityId: SETTING_ACCOUNTS_MAIL, before: { to: before.to, auto: before.auto }, after: { to: next.to, auto: next.auto } })
    return next
  })
}

// ── The bills ────────────────────────────────────────────────────────────────

export interface DayCount { kind: BillKind; bills: number; pairs: number; totalPaise: number }

/** "Day to accounts" dialog: that day's bills per series. 1 query. */
export async function dayCounts(db: DbOrTx, date: string): Promise<DayCount[]> {
  const r = await db.execute<{ kind: BillKind; bills: number; pairs: number; total: string }>(sql`
    SELECT ${sql.raw(BILL_KIND_SQL)} AS kind, count(*)::int AS bills, sum(sb."totalQty")::int AS pairs, sum(sb."grandTotalPaise")::text AS total
    FROM sale_bills sb WHERE sb.status = 'active' AND sb."billDate" = ${date}::date GROUP BY 1`)
  return BILL_KINDS.map((kind) => {
    const x = r.rows.find((y) => y.kind === kind)
    return { kind, bills: x?.bills ?? 0, pairs: x?.pairs ?? 0, totalPaise: Number(x?.total ?? 0) }
  })
}

function rowFor(b: BillForFile, date: string, changed = false): AccountsBillRow {
  const a = b.amounts
  return {
    no: b.no, date, party: b.party, gstin: b.partyGstin ?? '', kind: billKindOf(a), pairs: a.totalQty,
    taxablePaise: a.taxablePaise, gstPaise: a.cgstPaise + a.sgstPaise + a.igstPaise, totalPaise: a.grandTotalPaise, changed,
  }
}

type OutMail = Parameters<typeof sendMail>[1]
/** How the email leaves: the shop's Gmail. Tests pass their own (no Gmail, no saved password). */
export type Deliver = (senderValue: unknown, mail: OutMail) => Promise<void>
const gmail: Deliver = (senderValue, mail) => sendMail(senderFromSetting(senderValue as never), mail)

/** Load the bills, make one PDF in accounts order (Shayona, Sai, Cash) and send it. */
async function sendBills(db: DbOrTx, s: Settings, picked: Array<{ orderId: number; date: string; changed?: boolean }>, cancelled: CancelledRow[], auto: boolean, deliver: Deliver): Promise<{ bills: number; to: string[] }> {
  if (s.accounts.to.length === 0) throw new BillEmailError('No accounts email saved yet. An admin adds it in Master → Settings → Bill email.')
  const loaded = picked.length ? await loadBillsForFile(db, picked.map((p) => p.orderId), MAX_ACCOUNTS_BILLS) : []
  const byId = new Map(picked.map((p) => [p.orderId, p]))
  const pairs = sortForAccounts(loaded.map((b) => ({ b, ...rowFor(b, byId.get(b.id)!.date, byId.get(b.id)!.changed) })))
  const rows: AccountsBillRow[] = pairs.map(({ b: _b, ...row }) => row)
  const pdf = pairs.length ? await mergePdfs(await billPdfs(pairs.map((p) => p.b), s.template), `Bills ${datesText(rows.map((r) => r.date))}`) : null
  const t = s.template
  const contact = [t.phone && `Ph ${t.phone}`, t.email].filter(Boolean).join(' · ')
  const mail = accountsMailContent({ bills: rows, cancelled, shopName: t.shopName, contact, auto })
  await deliver(s.senderValue, {
    to: s.accounts.to, fromName: t.shopName, ...mail,
    attachments: pdf ? [{ filename: pdfNameFor(rows), content: Buffer.from(pdf), contentType: 'application/pdf' }] : [],
  })
  return { bills: rows.length, to: s.accounts.to }
}

/**
 * By hand: every active bill of `date` in the chosen series, as one PDF to the accounts email.
 * Queries: settings 1 + bill list 1 + bills 1 + run note 1 + audit 1.
 */
export async function sendDayToAccounts(db: Db, actor: Actor, input: { date: string; kinds: BillKind[] }, deliver: Deliver = gmail): Promise<{ bills: number; to: string[] }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new BillEmailError('Choose the bill date.')
  const kinds = input.kinds.length ? input.kinds : [...BILL_KINDS]
  const [s, list] = await Promise.all([
    loadSettings(db),
    db.execute<{ orderId: number }>(sql`
      SELECT sb."orderId" FROM sale_bills sb
      WHERE sb.status = 'active' AND sb."billDate" = ${input.date}::date
        AND ${sql.raw(BILL_KIND_SQL)} IN (SELECT jsonb_array_elements_text(${JSON.stringify(kinds)}::jsonb))
      ORDER BY sb.id`),
  ])
  if (list.rows.length === 0) throw new BillEmailError('No bills on that day for the series chosen.')
  if (list.rows.length > MAX_ACCOUNTS_BILLS) throw new BillEmailError(`${list.rows.length} bills is too many for one email (at most ${MAX_ACCOUNTS_BILLS}). Send one series at a time.`)
  const r = await sendBills(db, s, list.rows.map((x) => ({ orderId: Number(x.orderId), date: input.date })), [], false, deliver)
  const run: AccountsMailRun = { at: new Date().toISOString(), auto: false, bills: r.bills, cancelled: 0, error: null, byName: actor.name }
  await db.execute(sql`UPDATE app_settings SET value = jsonb_set(value, '{last}', ${JSON.stringify(run)}::jsonb) WHERE key = ${SETTING_ACCOUNTS_MAIL}`)
  await audit(db, { actor, action: 'bill.accounts_emailed', entityType: 'app_setting', entityId: SETTING_ACCOUNTS_MAIL, after: { date: input.date, kinds, bills: r.bills, to: r.to } })
  return r
}

export type AutoResult =
  | { status: 'off' | 'busy' }
  | { status: 'sent'; bills: number; cancelled: number; upTo: string }
  | { status: 'nothing'; upTo: string }
  | { status: 'failed'; error: string }

/**
 * Evening: every bill made since the last automatic email, as one PDF, plus bills edited or
 * cancelled since. Runs in one transaction holding the setting row (a second run at the same time
 * does nothing). A failed send keeps the stopping point, so the next run sends the same bills again.
 * Queries: settings 2 + changes 1 + bills 0–1 + setting 1 + audit 1.
 */
export async function runAccountsAuto(db: Db, deliver: Deliver = gmail): Promise<AutoResult> {
  const actor: Actor = { id: null, name: 'Automatic accounts email' }
  return db.transaction(async (tx) => {
    const s = await loadSettings(tx, true)
    if (!s.accounts.auto || s.accounts.to.length === 0) return { status: 'off' as const }
    if (!s.locked) return { status: 'busy' as const }
    const since = s.accounts.sentUpTo ?? istMidnight()
    const r = await tx.execute<{ what: 'bill' | 'cancelled'; orderId: number; at: string; date: string; changed: boolean; billNo: string; party: string; total: string; reason: string; upTo: string }>(sql`
      WITH lim AS (SELECT ${since}::timestamptz AS since, now() - ${SETTLE} AS "upTo")
      SELECT 'bill' AS what, sb."orderId", sb."createdAt"::text AS at, sb."billDate"::text AS date,
             EXISTS (SELECT 1 FROM sale_bills c WHERE c."orderId" = sb."orderId" AND c.status = 'cancelled' AND c."createdAt" <= lim.since) AS changed,
             sb."billNo", '' AS party, '0' AS total, '' AS reason, lim."upTo"::text AS "upTo"
      FROM sale_bills sb, lim
      WHERE sb.status = 'active' AND sb."createdAt" > lim.since AND sb."createdAt" <= lim."upTo"
      UNION ALL
      SELECT 'cancelled', c."orderId", c."cancelledAt"::text, c."billDate"::text, false,
             c."billNo", coalesce(nullif(c."customerName", ''), o."shopkeeperName", ''), c."grandTotalPaise"::text, coalesce(c."cancelReason", ''), lim."upTo"::text
      FROM sale_bills c JOIN orders o ON o.id = c."orderId", lim
      WHERE c.status = 'cancelled' AND c."createdAt" <= lim.since AND c."cancelledAt" > lim.since AND c."cancelledAt" <= lim."upTo"
        AND NOT EXISTS (SELECT 1 FROM sale_bills n WHERE n."orderId" = c."orderId" AND n.status = 'active' AND n."createdAt" > lim.since)
      ORDER BY at`)
    let upTo = r.rows[0]?.upTo ?? (await tx.execute<{ upTo: string }>(sql`SELECT (now() - ${SETTLE})::text AS "upTo"`)).rows[0].upTo
    let bills = r.rows.filter((x) => x.what === 'bill')
    let gone = r.rows.filter((x) => x.what === 'cancelled')
    if (bills.length > MAX_ACCOUNTS_BILLS) {
      // Too many for one email (evenings missed): the oldest now, the rest next time.
      bills = bills.slice(0, MAX_ACCOUNTS_BILLS)
      upTo = bills[bills.length - 1].at
      // Same session, same text form: the times compare as text.
      gone = gone.filter((g) => g.at <= upTo)
    }
    const at = new Date().toISOString()
    if (bills.length === 0 && gone.length === 0) {
      await writeSetting(tx, { ...s.accounts, sentUpTo: upTo, last: { at, auto: true, bills: 0, cancelled: 0, error: null, byName: actor.name } }, actor)
      return { status: 'nothing' as const, upTo }
    }
    try {
      const cancelled: CancelledRow[] = gone.map((g) => ({ no: g.billNo, date: g.date, party: g.party, totalPaise: Number(g.total), reason: g.reason }))
      const sent = await sendBills(tx, s, bills.map((b) => ({ orderId: Number(b.orderId), date: b.date, changed: b.changed })), cancelled, true, deliver)
      await writeSetting(tx, { ...s.accounts, sentUpTo: upTo, last: { at, auto: true, bills: sent.bills, cancelled: gone.length, error: null, byName: actor.name } }, actor)
      await audit(tx, { actor, action: 'bill.accounts_emailed', entityType: 'app_setting', entityId: SETTING_ACCOUNTS_MAIL, after: { auto: true, since, upTo, bills: sent.bills, cancelled: gone.length, to: sent.to } })
      return { status: 'sent' as const, bills: sent.bills, cancelled: gone.length, upTo }
    } catch (e) {
      const error = e instanceof Error ? e.message.slice(0, 300) : 'Email not sent.'
      await writeSetting(tx, { ...s.accounts, last: { at, auto: true, bills: 0, cancelled: 0, error, byName: actor.name } }, actor)
      return { status: 'failed' as const, error }
    }
  })
}
