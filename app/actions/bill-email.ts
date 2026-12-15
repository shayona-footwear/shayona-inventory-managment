'use server'

// Bills by email (owner, 21 Nov 2026). Sender set by an admin (Master → Settings); bills sent
// from Biller → Receipts → Mail as PDF attachments. Query counts are noted per action.

import { after } from 'next/server'
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { AuthError, requireAnyRole, requirePermission, type SessionUser } from '@/lib/authz'
import { audit } from '@/lib/audit'
import { BillEmailError, SETTING_BILL_EMAIL_SENDER, getSenderInfo, saveSender, sendMail, senderFromSetting, type SenderInfo } from '@/lib/bill-email'
import { SETTING_BILL_TEMPLATE, normalizeBillTemplate, type BillTemplate } from '@/lib/bill-template'
import { rupees } from '@/lib/billing/bill-amounts'
import { BillFileError, billDate, billFileName, billPdfs, cleanBillIds, inr, loadBillsForFile } from '@/lib/billing/bill-files'
import { parseEmailList } from '@/lib/email-address'
import { wakeWhatsAppSender } from '@/lib/payments/whatsapp'
import { dayCounts, getAccountsMail, saveAccountsMail, sendDayToAccounts, type AccountsMailRun, type AccountsMailSetting, type DayCount } from '@/lib/billing/accounts-mail'
import { cleanBillKinds } from '@/lib/billing/bill-kind'

const MAX_BILLS = 20

/**
 * Production builds hide the text of any error a server action throws (the screen only shows
 * "React error #441"), so these actions return problems the user can fix as { ok: false, error }.
 */
export type BillEmailResult<T> = ({ ok: true } & T) | { ok: false; error: string }

function failure(error: unknown, fallback: string): { ok: false; error: string } {
  if (error instanceof AuthError) throw error
  if (error instanceof BillEmailError || error instanceof BillFileError) return { ok: false, error: error.message }
  console.error(fallback, error)
  return { ok: false, error: fallback }
}

/** Master → Settings: sender shown (no password). 1 query. */
export async function getBillEmailSetup(): Promise<SenderInfo> {
  await requirePermission('settings.bill')
  return getSenderInfo(db)
}

/**
 * Save the sender (blank password keeps the saved one). 1 query + 1 transaction + 1 query. The office
 * PC's WhatsApp sender watches this Gmail too: it is told by a wake email from the new Gmail to the
 * new and the old address (it is still watching the old one), and then fetches the new one.
 */
export async function saveBillEmailSender(email: string, password: string): Promise<BillEmailResult<{ info: SenderInfo }>> {
  const u = await requirePermission('settings.bill')
  try {
    const before = await getSenderInfo(db)
    await saveSender(db, { id: u.id, name: u.name }, email, password)
    after(() => wakeWhatsAppSender(db, before.email ? [before.email] : []))
    return { ok: true, info: await getSenderInfo(db) }
  } catch (e) {
    return failure(e, 'Sender not saved. Try again.')
  }
}

async function loadSettings(): Promise<{ template: BillTemplate; sender: ReturnType<typeof senderFromSetting> | null; senderError: string | null }> {
  const r = await db.execute<{ key: string; value: unknown }>(sql`
    SELECT key, value FROM app_settings WHERE key IN (${SETTING_BILL_TEMPLATE}, ${SETTING_BILL_EMAIL_SENDER})`)
  const get = (k: string) => r.rows.find((x) => x.key === k)?.value
  const template = normalizeBillTemplate(get(SETTING_BILL_TEMPLATE) as BillTemplate | undefined)
  try {
    return { template, sender: senderFromSetting(get(SETTING_BILL_EMAIL_SENDER) as never), senderError: null }
  } catch (e) {
    return { template, sender: null, senderError: e instanceof Error ? e.message : 'Bill email is not set up.' }
  }
}

/** "Send test": a short email from the sender to `to`. 1 query + Gmail. */
export async function sendBillEmailTest(to: string): Promise<BillEmailResult<{ sentTo: string[] }>> {
  const u = await requirePermission('settings.bill')
  const { ok, bad } = parseEmailList(to)
  if (bad.length || ok.length === 0) return { ok: false, error: 'Enter a valid email address to send the test to (e.g. name@gmail.com).' }
  try {
    const { template, sender, senderError } = await loadSettings()
    if (!sender) throw new BillEmailError(senderError ?? 'Bill email is not set up.')
    await sendMail(sender, {
      to: ok, fromName: template.shopName, subject: `Test email — ${template.shopName}`,
      text: `This is a test from the Shayona app. Bills will be sent from ${sender.email}.\n\nSent by ${u.name}.`,
      html: `<p>This is a test from the Shayona app. Bills will be sent from <b>${escapeHtml(sender.email)}</b>.</p><p>Sent by ${escapeHtml(u.name)}.</p>`,
    })
    return { ok: true, sentTo: ok }
  } catch (e) {
    return failure(e, 'Test email not sent. Try again.')
  }
}

export interface MailDefaults { suggestedTo: string; retailers: Array<{ name: string; email: string }>; senderEmail: string; ready: boolean; problem: string | null }

/** Mail dialog: the retailers' saved emails and whether sending is set up. 2 queries in parallel. */
export async function getBillMailDefaults(orderIds: number[]): Promise<MailDefaults> {
  await requireAnyRole('biller', 'admin', 'accountant')
  const ids = cleanBillIds(orderIds)
  const [rows, info] = await Promise.all([
    db.execute<{ name: string; email: string }>(sql`
      SELECT DISTINCT coalesce(r."partyName", o."shopkeeperName") AS name, coalesce(r.email, '') AS email
      FROM orders o LEFT JOIN retailers r ON r.id = o."retailerId"
      WHERE o.id IN (SELECT (x)::int FROM json_array_elements_text(${JSON.stringify(ids)}::json) x)`),
    getSenderInfo(db),
  ])
  const emails = [...new Set(rows.rows.map((x) => x.email).filter(Boolean))]
  const ready = Boolean(info.email && info.hasPassword)
  return {
    suggestedTo: rows.rows.length === 1 ? emails.join(', ') : '',
    retailers: rows.rows,
    senderEmail: info.email,
    ready,
    problem: ready ? null : 'Bill email is not set up yet. An admin adds the sender Gmail in Master → Bill template.',
  }
}

/**
 * Send the selected bills (one PDF each) to `to`. Optionally remember the address on the retailer
 * (only when all bills are for one retailer). Queries: settings 1 + bills 1 + remember 0–1 + audit 1.
 */
export async function mailBills(input: { orderIds: number[]; to: string; remember: boolean }): Promise<BillEmailResult<{ sentTo: string[]; bills: number }>> {
  const u = await requireAnyRole('biller', 'admin', 'accountant')
  try {
    return await sendBills(u, input)
  } catch (e) {
    return failure(e, 'Email not sent. Try again.')
  }
}

async function sendBills(u: SessionUser, input: { orderIds: number[]; to: string; remember: boolean }): Promise<{ ok: true; sentTo: string[]; bills: number }> {
  const ids = cleanBillIds(input.orderIds)
  if (ids.length === 0) throw new BillEmailError('Select the bills to send.')
  if (ids.length > MAX_BILLS) throw new BillEmailError(`Send at most ${MAX_BILLS} bills in one email.`)
  const { ok: to, bad } = parseEmailList(input.to)
  if (bad.length) throw new BillEmailError(`Not an email address: ${bad.join(', ')}`)
  if (to.length === 0) throw new BillEmailError('Enter the receiver\'s email address.')
  if (to.length > 5) throw new BillEmailError('Send to at most 5 addresses at once.')

  const [{ template, sender, senderError }, bills] = await Promise.all([loadSettings(), loadBillsForFile(db, ids)])
  if (!sender) throw new BillEmailError(senderError ?? 'Bill email is not set up.')
  const pdfs = await billPdfs(bills, template)
  const prepared = bills.map((b, i) => ({ b, no: b.no, pdf: pdfs[i], pairs: b.amounts.totalQty, net: rupees(b.amounts.grandTotalPaise) }))

  const one = prepared.length === 1
  const party = one ? prepared[0].b.party : `${new Set(prepared.map((x) => x.b.party)).size === 1 ? prepared[0].b.party : 'your shop'}`
  const subject = one ? `Bill ${prepared[0].no} — ${template.shopName}` : `${prepared.length} bills — ${template.shopName}`
  const listText = prepared.map((x) => `- Bill ${x.no}, ${billDate(x.b.billedAt)}: ${x.pairs} pairs, ${inr(x.net)}`).join('\n')
  const listHtml = prepared.map((x) => `<tr><td style="padding:4px 12px 4px 0">Bill ${escapeHtml(x.no)}</td><td style="padding:4px 12px 4px 0">${escapeHtml(billDate(x.b.billedAt))}</td><td style="padding:4px 12px 4px 0;text-align:right">${x.pairs} pairs</td><td style="padding:4px 0;text-align:right"><b>${escapeHtml(inr(x.net))}</b></td></tr>`).join('')
  const contact = [template.phone && `Ph ${template.phone}`, template.email].filter(Boolean).join(' · ')

  await sendMail(sender, {
    to, fromName: template.shopName, subject,
    text: `Dear ${party},\n\nPlease find attached ${one ? 'your bill' : 'your bills'}:\n${listText}\n\nRegards,\n${template.shopName}${contact ? `\n${contact}` : ''}`,
    html: `<p>Dear ${escapeHtml(party)},</p><p>Please find attached ${one ? 'your bill' : 'your bills'}:</p><table style="border-collapse:collapse;font-size:14px">${listHtml}</table><p>Regards,<br><b>${escapeHtml(template.shopName)}</b>${contact ? `<br>${escapeHtml(contact)}` : ''}</p>`,
    attachments: prepared.map((x) => ({ filename: billFileName([x.b]), content: Buffer.from(x.pdf), contentType: 'application/pdf' })),
  })

  // Remember the address for next time (one retailer only), then record the send.
  const retailerIds = [...new Set(bills.map((b) => b.retailerId))]
  const rememberId = input.remember && retailerIds.length === 1 && retailerIds[0] ? retailerIds[0] : null
  if (rememberId) await db.execute(sql`UPDATE retailers SET email = ${to.join(', ')}, "updatedAt" = now() WHERE id = ${rememberId}`)
  await audit(db, {
    actor: { id: u.id, name: u.name }, action: 'bill.emailed', entityType: 'order', entityId: bills.map((b) => b.id).join(','),
    after: { to, from: sender.email, bills: bills.map((b) => b.no), rememberedOn: rememberId },
  })
  return { ok: true, sentTo: to, bills: bills.length }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

// ── Bills to the old ERP's accounts (owner, 15 Dec 2026; lib/billing/accounts-mail.ts) ──────────

/** Master → Settings: the accounts email and its automatic switch. 1 query. */
export async function getAccountsMailSetup(): Promise<AccountsMailSetting> {
  await requirePermission('settings.bill')
  return getAccountsMail(db)
}

/** Save the accounts addresses and the evening switch. 1 transaction. */
export async function saveAccountsMailSetup(to: string, auto: boolean): Promise<BillEmailResult<{ setting: AccountsMailSetting }>> {
  const u = await requirePermission('settings.bill')
  try {
    return { ok: true, setting: await saveAccountsMail(db, { id: u.id, name: u.name }, { to, auto }) }
  } catch (e) {
    return failure(e, 'Not saved. Try again.')
  }
}

export interface AccountsDay { to: string[]; auto: boolean; last: AccountsMailRun | null; senderReady: boolean; counts: DayCount[] }

/** Receipts → Day to accounts: the day's bills per series and where they go. 3 queries in parallel. */
export async function getAccountsDay(date: string): Promise<AccountsDay> {
  await requireAnyRole('biller', 'admin', 'accountant')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Bad date.')
  const [setting, counts, sender] = await Promise.all([getAccountsMail(db), dayCounts(db, date), getSenderInfo(db)])
  return { to: setting.to, auto: setting.auto, last: setting.last, senderReady: Boolean(sender.email && sender.hasPassword), counts }
}

/** Send one bill date's bills (chosen series) to the accounts email as one PDF. */
export async function mailDayToAccounts(input: { date: string; kinds: string[] }): Promise<BillEmailResult<{ bills: number; sentTo: string[] }>> {
  const u = await requireAnyRole('biller', 'admin', 'accountant')
  try {
    const r = await sendDayToAccounts(db, { id: u.id, name: u.name }, { date: String(input.date ?? ''), kinds: cleanBillKinds(input.kinds) })
    return { ok: true, bills: r.bills, sentTo: r.to }
  } catch (e) {
    return failure(e, 'Email not sent. Try again.')
  }
}
