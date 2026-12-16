'use server'

// Bills on WhatsApp and as a PDF download (owner, 14 Dec 2026). Biller → Receipts → tick bills →
// WhatsApp / PDF, and the same buttons on a bill's preview (opened after a bill is edited).
//
//   getBillFile          the ticked bills as one PDF (+ the party, mobile and WhatsApp text):
//                        2 queries in parallel, no write. The phone shares the file into WhatsApp
//                        (the biller picks the chat and taps Send); a PC downloads it and opens the
//                        party's chat on WhatsApp Web.
//   sendBillsByWhatsApp  queue them for the office PC's WhatsApp (lib/payments/whatsapp.ts), which
//                        sends each bill's PDF by itself. Only when that sender is set up
//                        (WHATSAPP_SENDER_TOKEN). 2 queries in parallel + 1 insert + 1 audit (+ wake email).
//   Another number (owner, 15 Dec 2026): the biller may type a different mobile for one party's bills
//   (wrong / missing number, or the shopkeeper asks for someone else). Used for this send only; the
//   party's saved number is not changed. Kept in the audit row.
//   All to one number (owner, 15 Dec 2026): several parties' bills to one typed number (oneNumber);
//   each bill's text then names its party (billCaption forOthers).

import { after } from 'next/server'
import { db } from '@/lib/db'
import { AuthError, requireAnyRole } from '@/lib/authz'
import { audit } from '@/lib/audit'
import { BillFileError, billCaption, billFileName, billPdfs, loadBillsForFile, loadFileSettings, mergePdfs } from '@/lib/billing/bill-files'
import { queueBillWhatsApp, wakeWhatsAppSender, whatsappEnabled } from '@/lib/payments/whatsapp'
import { indianMobile, otherMobileFor } from '@/lib/payments/mobile'
import { whatsappLinked } from '@/lib/settings/messages'

/** Production builds hide a thrown error's text, so problems come back as { ok: false, error }. */
type Result<T> = ({ ok: true } & T) | { ok: false; error: string }

function failure(error: unknown, fallback: string): { ok: false; error: string } {
  if (error instanceof AuthError) throw error
  if (error instanceof BillFileError) return { ok: false, error: error.message }
  console.error(fallback, error)
  return { ok: false, error: fallback }
}

export interface BillFile {
  fileName: string
  /** The PDF, base64 (one file for all the ticked bills). */
  pdfBase64: string
  /** How many parties the bills are for (WhatsApp needs one). */
  parties: number
  party: string
  /** 10-digit mobile ('' = none on the bill or the retailer). */
  mobile: string
  /** The text that goes with the file. */
  text: string
  /** The office PC's WhatsApp can send it by itself; toParties false = it goes to the shop's own chat (test). */
  auto: { on: boolean; toParties: boolean }
}

export async function getBillFile(orderIds: number[]): Promise<Result<BillFile>> {
  await requireAnyRole('biller', 'admin', 'accountant')
  try {
    const [bills, { template, messages }] = await Promise.all([loadBillsForFile(db, orderIds), loadFileSettings(db)])
    const pdf = await mergePdfs(await billPdfs(bills, template), `Bills ${bills.map((b) => b.no).join(', ')}`)
    const parties = new Set(bills.map((b) => b.partyKey)).size
    return {
      ok: true,
      fileName: billFileName(bills),
      pdfBase64: Buffer.from(pdf).toString('base64'),
      parties,
      party: bills[0].party,
      mobile: bills.find((b) => b.mobile)?.mobile ?? '',
      text: billCaption(bills, template, parties > 1),
      auto: { on: whatsappEnabled(), toParties: messages.whatsappToParties },
    }
  } catch (e) {
    return failure(e, 'Could not make the PDF. Try again.')
  }
}

export async function sendBillsByWhatsApp(orderIds: number[], otherMobile?: string | null, oneNumber = false): Promise<Result<{ queued: string[]; waiting: string[]; noMobile: string[]; test: boolean; linked: boolean }>> {
  const u = await requireAnyRole('biller', 'admin', 'accountant')
  if (!whatsappEnabled()) return { ok: false, error: 'The office WhatsApp is not set up. Use "Share" instead.' }
  const typed = String(otherMobile ?? '').trim()
  const other = typed ? indianMobile(typed) : ''
  if (typed && !other) return { ok: false, error: 'Enter a 10-digit mobile number (starting 6, 7, 8 or 9).' }
  try {
    // linked: the office WhatsApp is connected; not = the screen pops up its QR (whatsapp-link-popup).
    const [loaded, { template, messages }, linked] = await Promise.all([loadBillsForFile(db, orderIds), loadFileSettings(db), whatsappLinked(db)])
    const manyParties = new Set(loaded.map((b) => b.partyKey)).size > 1
    if (oneNumber && manyParties && !other) return { ok: false, error: 'Enter the number to send all the bills to.' }
    const o = otherMobileFor(other, loaded.map((b) => b.partyKey), oneNumber)
    const forOthers = Boolean(o.ok && o.mobile && manyParties)
    if (!o.ok) return { ok: false, error: o.error }
    const bills = o.mobile ? loaded.map((b) => ({ ...b, mobile: o.mobile! })) : loaded
    const test = !messages.whatsappToParties
    // Real parties need a mobile; while testing everything goes to the shop's own chat.
    const noMobile = test ? [] : bills.filter((b) => !b.mobile)
    const send = bills.filter((b) => !noMobile.includes(b))
    const r = await queueBillWhatsApp(db, send.map((b) => ({ orderId: b.id, mobile: b.mobile, text: billCaption([b], template, forOthers) })), messages.whatsappToParties)
    const no = (ids: number[]) => send.filter((b) => ids.includes(b.id)).map((b) => b.no)
    if (r.queued.length) {
      await audit(db, {
        actor: { id: u.id, name: u.name }, action: 'bill.whatsapp_queued', entityType: 'order', entityId: r.queued.join(','),
        after: { bills: no(r.queued), test, ...(other ? { otherMobile: other } : {}), ...(forOthers ? { oneNumber: true } : {}) },
      })
      after(() => wakeWhatsAppSender(db))
    }
    return { ok: true, queued: no(r.queued), waiting: no(r.waiting), noMobile: noMobile.map((b) => `${b.no} (${b.party})`), test, linked }
  } catch (e) {
    return failure(e, 'Not sent. Try again.')
  }
}
