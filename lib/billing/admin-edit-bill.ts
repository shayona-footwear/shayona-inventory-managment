// Admin "Edit bill" on the Direct Billing screen (owner, 1 Dec 2026). Server only.
// docs/architecture/billing-stock.md → "Edit bill".
//
// Owner decisions: admins only (billers keep the scan on / off dialog, lib/billing/edit-bill.ts); only
// bills not yet dispatched; everything can change: boxes, pairs added by hand, discount, bill type,
// GST rates, picker AND the party. The bill keeps its date; it keeps its number unless the bill type
// moves it to another number series or the admin types a new bill no. (owner, 15 Dec 2026: must fit
// the series and be on no other bill, cancelled ones included; the counter moves past it).
//
// How an edit is held: an open direct_bill_drafts row tied to the billed order (created after it was
// billed). Boxes scanned in the edit are reserved on that draft at once (as on Direct Billing), so no
// other bill can take them. Boxes taken off and everything else stay on the screen (the hand pairs,
// retailer and discount are also saved on the draft) until "Save changes"; leaving without saving
// changes nothing on the bill. Saving is one transaction (saveAdminBillEdit).
//
// Payments: same party → money set against the old bill is set against the edited bill again (as in
// the scan edit). New party → the old party's money becomes their advance (cancelSaleBill), and the
// new party's advance goes to the bill (applyAdvance), as for a new bill.

import { and, eq, sql } from 'drizzle-orm'
import { billLines, billScans, directBillDrafts, orders, type DraftManualLine } from '@/lib/db/schema'
import type { Actor, Db, DbOrTx, Tx } from '@/lib/db/types'
import { audit } from '@/lib/audit'
import { normalizeArticleValue } from '@/lib/article-utils'
import { applyAdvance } from '@/lib/payments/payments'
import { enforceCredit } from '@/lib/payments/credit'
import { assertPickerChoice } from '@/lib/orders/pickers'
import { billAsOfBill } from '@/lib/orders/bill-as'
import { cleanHelpers, saveHelpers, type PickerHelper } from '@/lib/orders/picker-splits'
import { stampBillLineHsn } from './bill-number'
import { createDraft, loadDraft, postOrderScans, releaseOrderScans, type DraftDetail, type DraftHeader, type StockOutCounts } from './bill-stock'
import { readBoxLabel } from './box-label'
import { cleanBundles, cleanCartons } from './bundles'
import { handRemainder, reattachAmounts, rebuildBillLines, type EditLine } from './bill-edit'
import { brandKey, cleanBrand, lineBrand, sideOfBrand, splitsBill } from './bill-split'
import { brandsFor } from './split-bill'
import { cancelSaleBill, cleanWalkIn, freezeSaleBill, isTaxType, notInMasterMessage, type BillParty, type TaxType, type WalkIn } from './sale-bill'
import { cleanLineDiscounts, lineDiscKey, type BillRates, type BillTotalsPaise } from './bill-totals'

const J = (v: unknown) => JSON.stringify(v)
const sameMrp = (a: number, b: number) => Math.abs(a - b) < 0.005

export interface OnBillBox { raw: string; articleCode: string; mrp: number | null; inStock: boolean }

export interface BillEditInfo {
  orderId: number
  orderNumber: string
  billNo: string
  billDate: string
  retailerId: string | null
  shopkeeperName: string
  shopkeeperPhone: string | null
  shopkeeperAddress: string | null
  taxType: TaxType
  rates: BillRates
  lineDiscPct: number
  pickerId: string | null
  /** Helpers who picked part of it (migration 0037); the main picker gets the rest. */
  helpers: PickerHelper[]
  /** receivedRupees: the round amount paid, when the bill total was set to it (else null). */
  walkIn: { name: string; phone: string; paidMode: 'cash' | 'upi'; discountPct: number; receivedRupees: number | null } | null
  /** Total bundles printed on the bill (orders."totalBundles"); null = none given. */
  bundles: number | null
  /** Cartons next to the bundles (orders."totalCartons", migration 0030); null = none given. */
  cartons: number | null
}

export interface BillEditOpen {
  /** The edit's draft: boxes scanned in this edit and the pairs added by hand. */
  draft: DraftDetail
  /** Boxes on the bill now. */
  onBill: OnBillBox[]
  bill: BillEditInfo
  /** True when an edit left open earlier is carried on. */
  resumed: boolean
}

/** Pairs added by hand, with the size and colour typed when the bill was made (where they still fit). */
function handLines(remainder: EditLine[], typed: DraftManualLine[]): DraftManualLine[] {
  const pool = typed.map((m) => ({ ...m }))
  const out: DraftManualLine[] = []
  for (const r of remainder) {
    let left = r.qty
    const name = normalizeArticleValue(r.artNumber)
    for (const m of pool) {
      if (left <= 0) break
      if (m.qty <= 0 || !sameMrp(Number(m.mrp), r.mrp) || normalizeArticleValue(m.artNumber) !== name) continue
      const take = Math.min(m.qty, left)
      m.qty -= take
      left -= take
      out.push({ artNumber: r.artNumber, mrp: r.mrp, qty: take, ...(m.size ? { size: m.size } : {}), ...(m.colour ? { colour: m.colour } : {}) })
    }
    if (left > 0) out.push({ artNumber: r.artNumber, mrp: r.mrp, qty: left })
  }
  return out
}

/** The amount received a walk-in bill was set to: its total, when that is not the plain rounding of the bill. */
function receivedOf(grandTotalPaise: string | null, roundOffPaise: string | null): number | null {
  if (grandTotalPaise == null || roundOffPaise == null) return null
  const total = Number(grandTotalPaise), net = total - Number(roundOffPaise)
  return total === Math.floor((net + 50) / 100) * 100 ? null : total / 100
}

/**
 * Open a billed bill for an admin edit: the bill, its boxes and its pairs added by hand, and the edit's
 * draft (the one left open, or a new one). 2–3 queries.
 */
export async function openAdminBillEdit(db: DbOrTx, actor: Actor, orderId: number): Promise<BillEditOpen> {
  const r = (await db.execute<{
    orderNumber: string; status: string; pickerId: string | null; shopkeeperName: string; shopkeeperPhone: string | null; shopkeeperAddress: string | null
    totalBundles: number | null; totalCartons: number | null
    billNo: string | null; billDate: string | null; taxType: TaxType | null; retailerId: string | null; customerName: string; customerPhone: string; paidMode: 'cash' | 'upi' | null
    lineDiscPct: string | null; discountPct: string | null; cgstPct: string | null; sgstPct: string | null; igstPct: string | null; hasDiscount: boolean
    roundOffPaise: string | null; grandTotalPaise: string | null
    lines: { artNumber: string; mrp: string | number; qty: number; hsn: string | null; disc: string | number | null }[]
    boxes: { raw: string; articleCode: string; mrp: string | number | null; stockSource: string | null }[]
    openDraftId: number | null
    typed: DraftManualLine[] | null
    helpers: PickerHelper[]
  }>(sql`
    SELECT o."orderNumber", o.status, o."pickerId", o."shopkeeperName", o."shopkeeperPhone", o."shopkeeperAddress", o."totalBundles", o."totalCartons",
      b."billNo", b."billDate"::text AS "billDate", b."taxType", b."retailerId", b."customerName", b."customerPhone", b."paidMode",
      b."lineDiscPct", b."discountPct", b."cgstPct", b."sgstPct", b."igstPct", b."roundOffPaise", b."grandTotalPaise",
      EXISTS (SELECT 1 FROM party_ledger_entries e WHERE e."saleBillId" = b.id AND e.kind = 'discount'
              AND NOT EXISTS (SELECT 1 FROM party_ledger_entries x WHERE x."reversalOfId" = e.id)) AS "hasDiscount",
      coalesce((SELECT json_agg(json_build_object('artNumber', l."artNumber", 'mrp', l.mrp, 'qty', l.qty, 'hsn', l.hsn, 'disc', l."lineDiscPct") ORDER BY l.id)
                FROM bill_lines l WHERE l."orderId" = o.id), '[]') AS lines,
      coalesce((SELECT json_agg(json_build_object('raw', s."rawInput", 'articleCode', s."articleCode", 'mrp', s.mrp, 'stockSource', s."stockSource") ORDER BY s.id)
                FROM bill_scans s WHERE s."orderId" = o.id AND s.status = 'active'), '[]') AS boxes,
      coalesce((SELECT json_agg(json_build_object('pickerId', h."pickerId", 'pairs', h.pairs) ORDER BY h.id)
                FROM order_picker_splits h WHERE h."orderId" = o.id AND h."pickerId" IS NOT NULL), '[]') AS helpers,
      -- An edit left open (made after the bill; an older open draft of the order is not an edit).
      (SELECT d.id FROM direct_bill_drafts d WHERE d."orderId" = o.id AND d.status = 'open' AND d."createdAt" >= o."billedAt"
        ORDER BY d.id DESC LIMIT 1) AS "openDraftId",
      -- Size and colour typed for the hand pairs when the bill was made (or last edited here).
      (SELECT d."manualLines" FROM direct_bill_drafts d WHERE d."orderId" = o.id AND d.status = 'billed'
        ORDER BY d."closedAt" DESC NULLS LAST, d.id DESC LIMIT 1) AS typed
    FROM orders o LEFT JOIN sale_bills b ON b."orderId" = o.id AND b.status = 'active'
    WHERE o.id = ${orderId}`)).rows[0]
  if (!r) throw new Error('Order not found.')
  if (r.status !== 'billed') throw new Error(`Only bills not yet dispatched can be edited (this one is ${r.status}).`)
  if (!r.billNo || !r.taxType || !r.billDate) throw new Error('This bill has no saved amounts (made before 23 Nov). Cancel it and bill again.')
  if (r.hasDiscount) throw new Error('This bill has an early-payment discount entered against it. Ask the accountant to undo the discount first.')

  const lines: EditLine[] = r.lines.map((l) => ({ artNumber: l.artNumber, mrp: Number(l.mrp), qty: Number(l.qty), hsn: l.hsn }))
  const onBill: OnBillBox[] = r.boxes.map((b) => ({
    raw: b.raw, articleCode: b.articleCode, mrp: b.mrp == null ? null : Number(b.mrp), inStock: b.stockSource !== 'unscanned_dispatch',
  }))
  const walkIn = r.retailerId ? null : { name: r.customerName, phone: r.customerPhone, paidMode: r.paidMode ?? 'cash', discountPct: Number(r.discountPct ?? 0), receivedRupees: receivedOf(r.grandTotalPaise, r.roundOffPaise) }
  const lineDiscPct = Number(r.lineDiscPct ?? 30)
  // Item-wise discounts on the bill (rows billed at another % than the bill's), back onto the screen.
  const lineDiscounts = cleanLineDiscounts(Object.fromEntries(r.lines.filter((l) => l.disc != null).map((l) => [lineDiscKey(l.artNumber, Number(l.mrp)), Number(l.disc)])), lineDiscPct)
  const bill: BillEditInfo = {
    orderId, orderNumber: r.orderNumber, billNo: r.billNo, billDate: r.billDate, retailerId: r.retailerId,
    shopkeeperName: walkIn ? walkIn.name : r.shopkeeperName, shopkeeperPhone: walkIn ? (walkIn.phone || null) : r.shopkeeperPhone, shopkeeperAddress: walkIn ? null : r.shopkeeperAddress,
    taxType: r.taxType, lineDiscPct, pickerId: r.pickerId, helpers: r.helpers.map((x) => ({ pickerId: x.pickerId, pairs: Number(x.pairs) })), walkIn, bundles: r.totalBundles == null ? null : Number(r.totalBundles), cartons: r.totalCartons == null ? null : Number(r.totalCartons),
    rates: { discountPct: Number(r.discountPct ?? 0), cgstPct: Number(r.cgstPct ?? 0), sgstPct: Number(r.sgstPct ?? 0), igstPct: Number(r.igstPct ?? 0) },
  }

  if (r.openDraftId != null) return { draft: await loadDraft(db, Number(r.openDraftId)), onBill, bill, resumed: true }

  const boxes = onBill.map((b) => ({ dedupeKey: b.raw, articleCode: b.articleCode, mrp: b.mrp }))
  const header: Partial<DraftHeader> = {
    shopkeeperName: bill.shopkeeperName, shopkeeperPhone: bill.shopkeeperPhone, shopkeeperAddress: bill.shopkeeperAddress,
    lineDiscPct, lineDiscounts, manualLines: handLines(handRemainder(lines, boxes), Array.isArray(r.typed) ? r.typed : []),
  }
  const draftId = await createDraft(db, actor, header, orderId)
  return {
    draft: { id: draftId, billerName: actor.name, shopkeeperName: header.shopkeeperName!, shopkeeperPhone: header.shopkeeperPhone ?? null,
      shopkeeperAddress: header.shopkeeperAddress ?? null, lineDiscPct, lineDiscounts, manualLines: header.manualLines!, scans: [] },
    onBill, bill, resumed: false,
  }
}

export interface AdminEditInput {
  /** The party: a retailer (id from the list; else the name on the draft) or a walk-in customer. */
  retailerId?: string
  walkIn?: WalkIn
  taxType?: TaxType
  rates?: BillRates
  pickerId?: string
  /** Helpers and their pairs; absent leaves them as they are, [] takes them all off. */
  helpers?: PickerHelper[]
  overrideCredit?: boolean
  /** Total bundles on the bill; null clears it, absent leaves it as it is. */
  bundles?: number | null
  /** Cartons on the bill; null clears them, absent leaves them as they are. */
  cartons?: number | null
  /** Boxes on the bill taken off (their labels). */
  remove: string[]
  /** A new bill no. typed by the admin (owner, 15 Dec 2026), in the bill's series; absent keeps the number. */
  billNo?: string
}

export interface AdminEditedBill {
  orderId: number
  orderNumber: string
  billNo: string
  taxType: TaxType
  totals: BillTotalsPaise
  lines: EditLine[]
  stock: StockOutCounts
  added: number
  removed: number
  partyChanged: boolean
  retailerId: string | null
  shopkeeperName: string
  shopkeeperPhone: string | null
  shopkeeperAddress: string | null
  /** Money set against the edited bill again (same party) or the new party's advance used (paise). */
  reattachedPaise: number
}

/**
 * Save an admin edit. One transaction, ~22 statements whatever the number of boxes:
 * lock draft + order and read the bill (2) → party / credit / picker (1–3) → boxes off: stock back (2)
 * → boxes scanned in the edit: onto the bill and out of stock (~5) → lines (3) → old frozen bill
 * cancelled (3 + audit) → order updated (1) → new frozen bill, same date (3 + audit) → money (1–2)
 * → draft closed (1) → audit.
 */
export async function saveAdminBillEdit(db: Db, actor: Actor, draftId: number, header: Partial<DraftHeader>, input: AdminEditInput): Promise<AdminEditedBill> {
  if (input.taxType !== undefined && !isTaxType(input.taxType)) throw new Error('Unknown bill type.')
  const typedNo = input.billNo == null ? undefined : String(input.billNo).trim().slice(0, 40)
  if (typedNo === '') throw new Error('Type the bill no., or put the old one back.')
  const walk = input.walkIn ? cleanWalkIn(input.walkIn) : null
  const removeRaw = Array.isArray(input.remove) ? input.remove.map(String).slice(0, 2000) : []

  return db.transaction(async (tx) => {
    const [d] = await tx.select({ status: directBillDrafts.status, orderId: directBillDrafts.orderId, shopkeeperName: directBillDrafts.shopkeeperName })
      .from(directBillDrafts).where(eq(directBillDrafts.id, draftId)).for('update')
    if (!d || d.status !== 'open' || d.orderId == null) throw new Error('This edit was already saved or thrown away. Close it and open the bill again.')
    const orderId = d.orderId

    const cur = (await tx.execute<{
      status: string; orderNumber: string; billedAt: string | null; draftCreatedAt: string; pickerId: string | null
      saleBillId: string | null; source: 'invoice' | 'direct' | 'backfill'; taxType: TaxType; retailerId: string | null
      customerName: string; customerPhone: string; paidMode: 'cash' | 'upi' | null
      discountPct: string; cgstPct: string; sgstPct: string; igstPct: string; lineDiscPct: string; billDate: string; billNo: string; grandTotalPaise: string; hasDiscount: boolean
      shopkeeperName: string; shopkeeperPhone: string | null; shopkeeperAddress: string | null
      lines: { artNumber: string; mrp: string | number; qty: number; hsn: string | null; brand: string | null }[]
      boxes: { dedupeKey: string; articleCode: string; mrp: string | number | null }[]
      paid: { id: string | number; amountPaise: string | number }[]
    }>(sql`
      SELECT o.status, o."orderNumber", o."billedAt"::text AS "billedAt", o."pickerId", o."shopkeeperName", o."shopkeeperPhone", o."shopkeeperAddress",
        (SELECT "createdAt"::text FROM direct_bill_drafts WHERE id = ${draftId}) AS "draftCreatedAt",
        b.id AS "saleBillId", b.source, b."taxType", b."retailerId", b."customerName", b."customerPhone", b."paidMode",
        b."discountPct", b."cgstPct", b."sgstPct", b."igstPct", b."lineDiscPct", b."billDate"::text AS "billDate", b."billNo", b."grandTotalPaise",
        EXISTS (SELECT 1 FROM party_ledger_entries e WHERE e."saleBillId" = b.id AND e.kind = 'discount'
                AND NOT EXISTS (SELECT 1 FROM party_ledger_entries r WHERE r."reversalOfId" = e.id)) AS "hasDiscount",
        coalesce((SELECT json_agg(json_build_object('artNumber', l."artNumber", 'mrp', l.mrp, 'qty', l.qty, 'hsn', l.hsn, 'brand', l.brand) ORDER BY l.id)
                  FROM bill_lines l WHERE l."orderId" = o.id), '[]') AS lines,
        coalesce((SELECT json_agg(json_build_object('dedupeKey', s."dedupeKey", 'articleCode', s."articleCode", 'mrp', s.mrp) ORDER BY s.id)
                  FROM bill_scans s WHERE s."orderId" = o.id AND s.status = 'active'), '[]') AS boxes,
        coalesce((SELECT json_agg(json_build_object('id', x.id, 'amountPaise', x.amt) ORDER BY x."entryDate", x.id) FROM (
                    SELECT c.id, c."entryDate", sum(a."amountPaise") AS amt
                    FROM party_allocations a
                    JOIN party_ledger_entries dd ON dd.id = a."debitEntryId"
                    JOIN party_ledger_entries c ON c.id = a."creditEntryId"
                    WHERE dd."saleBillId" = b.id AND dd.kind = 'bill' AND c."saleBillId" IS NULL
                    GROUP BY c.id, c."entryDate" HAVING sum(a."amountPaise") > 0) x), '[]') AS paid
      FROM orders o LEFT JOIN sale_bills b ON b."orderId" = o.id AND b.status = 'active'
      WHERE o.id = ${orderId}
      FOR UPDATE OF o`)).rows[0]
    if (!cur) throw new Error('Order not found.')
    if (cur.status !== 'billed') throw new Error(`Only bills not yet dispatched can be edited (this one is ${cur.status}).`)
    if (!cur.saleBillId) throw new Error('This bill has no saved amounts (made before 23 Nov). Cancel it and bill again.')
    if (cur.billedAt && new Date(cur.draftCreatedAt) < new Date(cur.billedAt)) throw new Error('This draft is not an edit of the bill. Close it and open the bill again.')
    if (cur.hasDiscount) throw new Error('This bill has an early-payment discount entered against it. Ask the accountant to undo the discount first.')

    // ── The party ──
    const lineDiscPct = Math.min(100, Math.max(0, Number(header.lineDiscPct ?? cur.lineDiscPct) || 0))
    const h = {
      lineDiscPct,
      lineDiscounts: cleanLineDiscounts(header.lineDiscounts, lineDiscPct),
      manualLines: Array.isArray(header.manualLines) ? header.manualLines : [],
      shopkeeperName: String(header.shopkeeperName ?? d.shopkeeperName ?? '').trim().slice(0, 200),
    }
    let retailer: { id: string; taxType: TaxType; partyName: string; phone: string | null; address: string | null } | null = null
    if (!walk) {
      const want = input.retailerId ? String(input.retailerId) : null
      retailer = (await tx.execute<{ id: string; taxType: TaxType; partyName: string; phone: string | null; address: string | null }>(sql`
        SELECT id, "taxType", "partyName", nullif(btrim(phone), '') AS phone, nullif(btrim(address), '') AS address FROM retailers
        WHERE ${want ? sql`id = ${want}` : sql`lower(btrim("partyName")) = lower(btrim(${h.shopkeeperName}))`}
        ORDER BY id LIMIT 1`)).rows[0] ?? null
      if (!retailer) throw new Error(h.shopkeeperName ? notInMasterMessage(h.shopkeeperName) : 'Select a retailer first.')
    }
    const newRetailerId = retailer?.id ?? null
    const partyChanged = newRetailerId !== cur.retailerId || (walk != null && (walk.name !== cur.customerName || walk.phone !== cur.customerPhone))
    if (partyChanged && retailer) {
      const held = await enforceCredit(tx, { retailerId: retailer.id }, { allowed: true, requested: input.overrideCredit === true })
      if (held) {
        await audit(tx, { actor, action: 'direct_bill.credit_override', entityType: 'order', entityId: orderId,
          after: { retailerId: retailer.id, overduePaise: held.overduePaise, creditDays: held.creditDays, oldest: held.overdue[0] ?? null } })
      }
    }
    const pickerId = await assertPickerChoice(tx, input.pickerId ?? cur.pickerId)

    // ── Boxes ──
    const onBill = new Map(cur.boxes.map((b) => [b.dedupeKey, b]))
    const removeKeys = [...new Set(removeRaw.map((raw) => { const l = readBoxLabel(raw); return l.ok ? l.box.dedupeKey : `?${raw}` }))]
    for (const k of removeKeys) if (!onBill.has(k)) throw new Error('A box you took off is no longer on this bill. Close the edit and open the bill again.')
    const added = (await tx.select({ dedupeKey: billScans.dedupeKey, articleCode: billScans.articleCode, mrp: billScans.mrp }).from(billScans)
      .where(and(eq(billScans.draftId, draftId), eq(billScans.status, 'active')))).map((b) => ({ dedupeKey: b.dedupeKey, articleCode: b.articleCode ?? '', mrp: b.mrp == null ? null : Number(b.mrp) }))
    const kept = cur.boxes.filter((b) => !removeKeys.includes(b.dedupeKey)).map((b) => ({ dedupeKey: b.dedupeKey, articleCode: b.articleCode, mrp: b.mrp == null ? null : Number(b.mrp) }))

    const rebuilt = rebuildBillLines(
      cur.lines.map((l) => ({ artNumber: l.artNumber, mrp: Number(l.mrp), qty: Number(l.qty), hsn: l.hsn })),
      h.manualLines.map((m) => ({ artNumber: normalizeArticleValue(String(m.artNumber ?? '')).slice(0, 60), mrp: Math.max(0, Math.round(Number(m.mrp) * 100) / 100 || 0), qty: Math.max(0, Math.floor(Number(m.qty) || 0)) }))
        .filter((m) => m.artNumber && m.qty > 0),
      [...kept, ...added],
    )
    // Each row at its own discount (item-wise, owner 2 Dec 2026), else the bill's.
    const lines = rebuilt.map((l) => ({ ...l, disc: h.lineDiscounts[lineDiscKey(l.artNumber, l.mrp)] ?? h.lineDiscPct }))
    if (!lines.length) throw new Error('Every item would be off this bill. Cancel the bill instead.')
    // Split bills (lib/billing/bill-split.ts): each row keeps its brand; another brand never goes on a
    // Shayona GST bill — it is billed on a Sai bill of its own. 0–1 query.
    const brandOf = new Map<string, string>()
    for (const l of cur.lines) if (l.brand) brandOf.set(brandKey(l.artNumber), cleanBrand(l.brand))
    for (const m of h.manualLines) if (cleanBrand(m.brand)) brandOf.set(brandKey(String(m.artNumber ?? '')), cleanBrand(m.brand))
    const gstAfter = !walk && splitsBill({ taxType: input.taxType ?? cur.taxType, walkIn: false })
    if (gstAfter) {
      const onBill = new Set(cur.lines.map((l) => brandKey(l.artNumber)))
      const boxed = new Set([...kept, ...added].map((b) => brandKey(b.articleCode)))
      const ask = lines.map((l) => brandKey(l.artNumber)).filter((k) => !brandOf.has(k) && !onBill.has(k) && !boxed.has(k))
      const known = ask.length ? await brandsFor(tx, ask) : new Map()
      const other = [...new Set(lines.filter((l) => {
        const k = brandKey(l.artNumber)
        if (boxed.has(k)) return false
        const b = brandOf.get(k) || lineBrand({ boxed: false, master: known.get(k)?.master, last: known.get(k)?.last })
        return sideOfBrand(b) === 'sai'
      }).map((l) => l.artNumber))]
      if (other.length) throw new Error(`${other.slice(0, 5).join(', ')} ${other.length === 1 ? 'is another brand' : 'are other brands'}: they cannot go on a Shayona GST bill. Take ${other.length === 1 ? 'it' : 'them'} off and bill ${other.length === 1 ? 'it' : 'them'} on a Sai bill.`)
    }
    const helpers = input.helpers === undefined ? null : cleanHelpers(input.helpers, pickerId, lines.reduce((t, l) => t + l.qty, 0))
    const handBefore = handRemainder(cur.lines.map((l) => ({ artNumber: l.artNumber, mrp: Number(l.mrp), qty: Number(l.qty) })), cur.boxes.map((b) => ({ ...b, mrp: b.mrp == null ? null : Number(b.mrp) })))
      .reduce((t, l) => t + l.qty, 0)
    const handAfter = h.manualLines.reduce((t, m) => t + Math.max(0, Math.floor(Number(m.qty) || 0)), 0)

    const plural = (n: number) => `${n} box${n === 1 ? '' : 'es'}`
    const changes = [
      [added.length ? `+${plural(added.length)}` : '', removeKeys.length ? `−${plural(removeKeys.length)}` : ''].filter(Boolean).join(' / '),
      handAfter !== handBefore ? `by hand ${handBefore} → ${handAfter} pairs` : '',
      typedNo !== undefined && typedNo.toUpperCase() !== cur.billNo.toUpperCase() ? `bill no. ${cur.billNo} → ${typedNo}` : '',
      partyChanged ? `party ${cur.retailerId ? cur.shopkeeperName : cur.customerName || 'walk-in'} → ${retailer?.partyName ?? walk?.name}` : '',
    ].filter(Boolean)
    const note = changes.length ? `Bill edited by admin: ${changes.join('; ')}` : 'Bill edited by admin'

    // Stock: boxes off go back; boxes scanned in the edit go onto the bill and out of stock.
    await releaseOrderScans(tx, actor, orderId, note, removeKeys)
    if (added.length) await tx.execute(sql`UPDATE bill_scans SET "orderId" = ${orderId}, "orderNumber" = ${cur.orderNumber} WHERE "draftId" = ${draftId} AND status = 'active'`)
    const stock = await postOrderScans(tx, actor, orderId, cur.orderNumber)

    // Lines (names and HSN kept; new lines get theirs from the article).
    await tx.delete(billLines).where(eq(billLines.orderId, orderId))
    await tx.insert(billLines).values(lines.map((l) => {
      const b = brandOf.get(brandKey(l.artNumber)) ?? ''
      return { orderId, artNumber: l.artNumber, mrp: String(l.mrp), qty: l.qty, hsn: l.hsn ?? null, lineDiscPct: String(l.disc), brand: sideOfBrand(b) === 'sai' ? b : null }
    }))
    await stampBillLineHsn(tx, orderId)

    // Amounts: old bill cancelled (its ledger entry reversed, money freed), new one frozen with the same date.
    await cancelSaleBill(tx, actor, orderId, note)
    const party: BillParty = walk ? { walkIn: walk } : { retailerId: retailer!.id, taxType: input.taxType ?? cur.taxType }
    const shop = walk
      ? { shopkeeperName: walk.name, shopkeeperPhone: walk.phone || null, shopkeeperAddress: null }
      : partyChanged
        ? { shopkeeperName: retailer!.partyName, shopkeeperPhone: retailer!.phone, shopkeeperAddress: retailer!.address }
        : { shopkeeperName: cur.shopkeeperName, shopkeeperPhone: cur.shopkeeperPhone, shopkeeperAddress: cur.shopkeeperAddress }
    const bundles = {
      ...(input.bundles === undefined ? {} : { totalBundles: cleanBundles(input.bundles) }),
      ...(input.cartons === undefined ? {} : { totalCartons: cleanCartons(input.cartons) }),
    }
    await tx.update(orders).set({ retailerId: newRetailerId, pickerId, ...shop, ...bundles, billAs: billAsOfBill(walk ? 'untaxed' : input.taxType ?? cur.taxType, !!walk), updatedAt: sql`now()` }).where(eq(orders.id, orderId))
    if (helpers) await saveHelpers(tx, orderId, helpers, { replace: true })
    const savedRates: BillRates = { discountPct: Number(cur.discountPct), cgstPct: Number(cur.cgstPct), sgstPct: Number(cur.sgstPct), igstPct: Number(cur.igstPct) }
    const bill = await freezeSaleBill(tx, actor, { orderId, source: cur.source, lines, lineDiscPct: h.lineDiscPct, party, billDate: cur.billDate, rates: input.rates ?? savedRates, ...(typedNo !== undefined ? { billNo: typedNo } : {}) })

    // Money.
    let reattachedPaise = 0
    if (!partyChanged && cur.retailerId) {
      const reattach = reattachAmounts(cur.paid.map((p) => ({ id: Number(p.id), amountPaise: Number(p.amountPaise) })), bill.totals.grandTotalPaise)
      if (reattach.length) {
        await tx.execute(sql`
          INSERT INTO party_allocations ("retailerId", "debitEntryId", "creditEntryId", "amountPaise", method, "createdBy")
          SELECT e."retailerId", e.id, x.id, x."amountPaise", 'auto', ${actor.id}
          FROM party_ledger_entries e, json_to_recordset(${J(reattach)}::json) AS x(id bigint, "amountPaise" bigint)
          WHERE e."saleBillId" = ${bill.saleBillId} AND e.kind = 'bill'`)
      }
      reattachedPaise = reattach.reduce((s, r) => s + r.amountPaise, 0)
    } else if (partyChanged && bill.retailerId) {
      reattachedPaise = await applyAdvance(tx, actor, bill.retailerId, bill.saleBillId)
    }

    // The edit's draft is closed with what was saved (the next edit reads the hand pairs' size and colour from it).
    await tx.update(directBillDrafts).set({
      status: 'billed', closedAt: sql`now()`, updatedAt: sql`now()`, lineDiscPct: String(h.lineDiscPct), lineDiscounts: h.lineDiscounts, manualLines: h.manualLines,
      shopkeeperName: shop.shopkeeperName, shopkeeperPhone: shop.shopkeeperPhone, shopkeeperAddress: shop.shopkeeperAddress,
    }).where(eq(directBillDrafts.id, draftId))
    await audit(tx, {
      actor, action: 'bill.edited', entityType: 'order', entityId: orderId,
      before: { billNo: cur.billNo, grandTotalPaise: Number(cur.grandTotalPaise), retailerId: cur.retailerId, taxType: cur.taxType, handPairs: handBefore },
      after: { billNo: bill.billNo, grandTotalPaise: bill.totals.grandTotalPaise, retailerId: bill.retailerId, taxType: bill.taxType, handPairs: handAfter,
        added: added.length, removed: removeKeys.length, stock, reattachedPaise, draftId, admin: true, pickerId, ...(helpers ? { helpers } : {}) },
      reason: note,
    })
    return {
      orderId, orderNumber: cur.orderNumber, billNo: bill.billNo, taxType: bill.taxType, totals: bill.totals, lines, stock,
      added: added.length, removed: removeKeys.length, partyChanged, retailerId: bill.retailerId, ...shop, reattachedPaise,
    }
  })
}

/**
 * Throw away open drafts of an order that can no longer be billed or edited (bill cancelled or
 * dispatched) and free their boxes. One statement.
 */
export async function discardOpenOrderDrafts(db: DbOrTx | Tx, orderId: number, reason: string): Promise<void> {
  await db.execute(sql`
    WITH d AS (
      UPDATE direct_bill_drafts SET status = 'discarded', "closedAt" = now(), "updatedAt" = now()
      WHERE "orderId" = ${orderId} AND status = 'open' RETURNING id
    )
    UPDATE bill_scans SET status = 'released', "releasedAt" = now(), "releasedReason" = ${reason}
    WHERE "draftId" IN (SELECT id FROM d) AND status = 'active' AND "postedAt" IS NULL`)
}
