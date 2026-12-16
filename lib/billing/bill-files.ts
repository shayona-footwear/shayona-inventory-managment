// Bills as PDF files, for email, WhatsApp and download (owner, 21 Nov + 14 Dec 2026). Server only.
// The PDF is the same as the printed bill (lib/bill-pdf.ts, saved amounts from sale_bills).
//
//   loadBillsForFile — the bills with their lines and saved amounts: 1 query
//   loadFileSettings — the bill template and the message settings: 1 query
//   billPdfs         — one PDF per bill (no query)
//   mergePdfs        — several bills as one file (download / WhatsApp share)
//   billCaption      — the short text that goes with the file

import { sql } from 'drizzle-orm'
import { PDFDocument } from 'pdf-lib'
import type { DbOrTx } from '@/lib/db/types'
import { buildBillPdf } from '@/lib/bill-pdf'
import { HSN_GUESS_CTE, lineHsnSql } from '@/lib/billing/hsn-guess'
import type { MrpLine } from '@/lib/bill-html'
import { SETTING_BILL_TEMPLATE, normalizeBillTemplate, templateForBill, type BillTemplate } from '@/lib/bill-template'
import { SETTING_MESSAGES, normalizeMessageSettings, type MessageSettings } from '@/lib/settings/messages'
import { SALE_BILL_AMOUNT_COLUMNS, amountsFromLines, amountsFromRow, rupees, type BillAmounts, type SaleBillAmountRow } from '@/lib/billing/bill-amounts'
import { indianMobile } from '@/lib/payments/whatsapp'
import { mobileInText } from '@/lib/payments/mobile'
import { billPdfName } from '@/lib/billing/bill-file-name'

/** A problem the user can fix (shown as it is). */
export class BillFileError extends Error {}

export const MAX_FILE_BILLS = 20
const BILLED = ['billed', 'dispatched', 'delivered']

export interface BillForFile {
  id: number
  /** The bill number (else the order number). */
  no: string
  party: string
  /** Party key: the retailer, or the typed name for a walk-in. */
  partyKey: string
  retailerId: string | null
  phone: string | null
  address: string | null
  partyGstin: string | null
  /** 10-digit mobile from the bill, then the retailer's phone / shop phone, then one written in the party name ('' = none). */
  mobile: string
  billedAt: string | null
  lines: MrpLine[]
  disc: number
  amounts: BillAmounts
}

export function cleanBillIds(ids: unknown): number[] {
  return [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))]
}

/** The billed bills, in bill order (at most `max`: 20 for a share, a day's bills for the accounts email). Throws BillFileError for a missing, unbilled or empty bill. 1 query. */
export async function loadBillsForFile(db: DbOrTx, orderIds: number[], max: number = MAX_FILE_BILLS): Promise<BillForFile[]> {
  const ids = cleanBillIds(orderIds)
  if (ids.length === 0) throw new BillFileError('Select the bills first.')
  if (ids.length > max) throw new BillFileError(`At most ${max} bills at once.`)
  const r = await db.execute<{
    id: number; orderNumber: string; billNo: string | null; shopkeeperName: string; shopkeeperPhone: string | null; shopkeeperAddress: string | null
    billedAt: string | null; status: string; retailerId: string | null; partyGstin: string | null; rPhone: string | null; rShopPhone: string | null
    amounts: SaleBillAmountRow | null; billDisc: string | null; lines: Array<{ artNumber: string; mrp: string; qty: number; disc: string; hsn: string | null }>
  }>(sql`
    WITH ${HSN_GUESS_CTE}
    SELECT o.id, o."orderNumber", o."billNo", o."shopkeeperName", o."shopkeeperPhone", o."shopkeeperAddress", o."billedAt", o.status, o."retailerId",
           r.gst AS "partyGstin", r.phone AS "rPhone", r."shopPhone" AS "rShopPhone",
           (SELECT row_to_json(x) FROM (SELECT ${sql.raw(SALE_BILL_AMOUNT_COLUMNS)} FROM sale_bills sb WHERE sb."orderId" = o.id AND sb.status = 'active' LIMIT 1) x) AS amounts,
           (SELECT sb."lineDiscPct" FROM sale_bills sb WHERE sb."orderId" = o.id AND sb.status = 'active' LIMIT 1) AS "billDisc",
           coalesce((SELECT json_agg(json_build_object('artNumber', b."artNumber", 'mrp', b.mrp, 'qty', b.qty, 'disc', b."lineDiscPct",
             'hsn', ${lineHsnSql(sql`b.hsn`, sql`b."artNumber"`)}) ORDER BY b.id)
             FROM bill_lines b WHERE b."orderId" = o.id), '[]') AS lines
    FROM orders o LEFT JOIN retailers r ON r.id = o."retailerId"
    WHERE o.id IN (SELECT (x)::int FROM json_array_elements_text(${JSON.stringify(ids)}::json) x)
    ORDER BY o."billedAt" NULLS LAST, o.id`)
  const rows = r.rows
  if (ids.some((id) => !rows.some((b) => b.id === id))) throw new BillFileError('Some bills were not found. Refresh and try again.')
  const notBilled = rows.filter((b) => !BILLED.includes(b.status))
  if (notBilled.length) throw new BillFileError(`Not billed yet: ${notBilled.map((b) => b.orderNumber).join(', ')}`)
  const empty = rows.filter((b) => b.lines.length === 0)
  if (empty.length) throw new BillFileError(`No bill lines saved for ${empty.map((b) => b.orderNumber).join(', ')}`)

  return rows.map((b) => {
    const lines: MrpLine[] = b.lines.map((l) => ({ artNumber: l.artNumber, mrp: Number(l.mrp), qty: Number(l.qty), hsn: l.hsn, disc: Number(l.disc) }))
    // The bill's line discount (each row may have its own: item-wise, 2 Dec 2026).
    const disc = b.billDisc != null ? Number(b.billDisc) : Number(b.lines[0]?.disc ?? 30)
    return {
      id: b.id, no: b.billNo || b.orderNumber, party: b.shopkeeperName,
      partyKey: b.retailerId ? `r:${b.retailerId}` : `w:${b.shopkeeperName.trim().toLowerCase()}`,
      retailerId: b.retailerId, phone: b.shopkeeperPhone, address: b.shopkeeperAddress, partyGstin: b.partyGstin,
      mobile: indianMobile(b.shopkeeperPhone ?? '', b.rPhone ?? '', b.rShopPhone ?? '') || mobileInText(b.shopkeeperName),
      billedAt: b.billedAt, lines, disc,
      amounts: b.amounts ? amountsFromRow(b.amounts) : amountsFromLines(lines, disc, 'intra_state'),
    }
  })
}

/** The bill template and Master → Settings' message switches. 1 query. */
export async function loadFileSettings(db: DbOrTx): Promise<{ template: BillTemplate; messages: MessageSettings }> {
  const r = await db.execute<{ key: string; value: unknown }>(sql`
    SELECT key, value FROM app_settings WHERE key IN (${SETTING_BILL_TEMPLATE}, ${SETTING_MESSAGES})`)
  const get = (k: string) => r.rows.find((x) => x.key === k)?.value
  return { template: normalizeBillTemplate(get(SETTING_BILL_TEMPLATE) as BillTemplate | undefined), messages: normalizeMessageSettings(get(SETTING_MESSAGES)) }
}

/** One PDF per bill, as printed. */
export function billPdfs(bills: BillForFile[], template: BillTemplate): Promise<Uint8Array[]> {
  return Promise.all(bills.map((b) => buildBillPdf({
    vendor: { name: b.party, phone: b.phone, address: b.address, gstin: b.partyGstin },
    order: { orderNumber: b.no, billedAt: b.billedAt }, lines: b.lines, lineDiscPct: b.disc, template, amounts: b.amounts,
  })))
}

/** Several PDFs as one file (one is returned as it is). */
export async function mergePdfs(files: Uint8Array[], title: string): Promise<Uint8Array> {
  if (files.length === 1) return files[0]
  const out = await PDFDocument.create()
  out.setTitle(title)
  for (const f of files) {
    const src = await PDFDocument.load(f)
    for (const p of await out.copyPages(src, src.getPageIndices())) out.addPage(p)
  }
  return out.save()
}

/** File name: the party name and bill no. (lib/billing/bill-file-name.ts), e.g. "Om Shoes - Bill S117.pdf". */
export function billFileName(bills: Pick<BillForFile, 'no' | 'party'>[]): string {
  return billPdfName(bills)
}

export const inr = (n: number) => `Rs. ${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
export const billDate = (d: string | Date | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '')

/** The shop name printed on this bill (Sai / walk-in bills print their own). */
export function shopNameFor(b: Pick<BillForFile, 'amounts'>, template: BillTemplate): string {
  return templateForBill(template, b.amounts).shopName
}

/**
 * The WhatsApp text with the bill(s): party, each bill's no., date, pairs and amount, the shop.
 * forOthers (owner, 15 Dec 2026): the bills go to someone who is not (only) their party — several
 * parties' bills, or "All to one number": no "Dear party", each bill names its party.
 */
export function billCaption(bills: BillForFile[], template: BillTemplate, forOthers = false): string {
  const shop = shopNameFor(bills[0], template)
  const list = bills.map((b) => `Bill ${b.no}${forOthers ? `, ${b.party}` : ''}, ${billDate(b.billedAt)}: ${b.amounts.totalQty} pairs, ${inr(rupees(b.amounts.grandTotalPaise))}`).join('\n')
  const contact = template.phone ? `\nPh ${template.phone}` : ''
  if (forOthers) return `${bills.length === 1 ? 'Bill' : 'Bills'} from ${shop}:\n${list}\n\nRegards,\n${shop}${contact}`
  return `Dear ${bills[0].party},\n\n${bills.length === 1 ? 'Your bill' : 'Your bills'} from ${shop}:\n${list}\n\nRegards,\n${shop}${contact}`
}
