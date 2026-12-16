'use server'

import { stampBillLineHsn } from '@/lib/billing/bill-number'
import { repeatedBill } from '@/lib/billing/bill-repeat'
import { billingPartyFor, cancelSaleBill, cleanWalkIn, freezeSaleBill, isTaxType, notInMasterMessage, type TaxType, type WalkIn } from '@/lib/billing/sale-bill'
import type { BillRates } from '@/lib/billing/bill-totals'
import { applyAdvance } from '@/lib/payments/payments'
import type { BillTotalsPaise } from '@/lib/billing/bill-totals'
import { recordReceivedPairs } from '@/lib/billing/received-pairs'
import { cleanBundles, cleanCartons } from '@/lib/billing/bundles'
import { moveDraftToOrder, openOrdersForParty, type OpenPartyOrder } from '@/lib/billing/order-match'
import { assertPickerChoice } from '@/lib/orders/pickers'
import { billAsOfBill } from '@/lib/orders/bill-as'
import { brandKey, lineBrand, sideOfBrand, splitsBill } from '@/lib/billing/bill-split'
import { brandsFor, cancelEarlierSaiBills, makeSaiBill, type KnownBrand, type SaiBill, type SaiBillLine } from '@/lib/billing/split-bill'
import { editBillByScan, loadBillForEdit, type BillForEdit, type EditedBill } from '@/lib/billing/edit-bill'
import { cancelOrderBill, restoreCancelledBill, type RestoredBill } from '@/lib/billing/cancel-bill'
import { openAdminBillEdit, saveAdminBillEdit, type AdminEditInput, type AdminEditedBill, type BillEditOpen } from '@/lib/billing/admin-edit-bill'
import { and, eq, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { billLines, orders } from '@/lib/db/schema'
import { requireAnyRole } from '@/lib/authz'
import { hasPermission } from '@/lib/permissions'
import {
  addDraftScan, createDraft, discardDraft, generateDirectBill, listOpenDrafts, loadDraft, openOrderDraft, recordOrderScans, removeDraftScans, saveDraftHeader,
  type AddScanOutcome, type DraftDetail, type DraftHeader, type DraftSummary, type GeneratedBill, type OrderForDirectBill, type StockOutCounts,
} from '@/lib/billing/bill-stock'

// Direct Billing (formerly "Emergency Bill") and order invoices. Every box a biller scans is
// saved at once; generating a bill takes its boxes out of stock (lib/billing/bill-stock.ts).

const biller = async () => {
  const u = await requireAnyRole('biller', 'admin')
  return { id: u.id, name: u.name, isAdmin: u.roles.includes('admin') }
}

export async function getOpenDirectBillDrafts(): Promise<DraftSummary[]> {
  await biller()
  return listOpenDrafts(db)
}

export async function startDirectBillDraft(header: Partial<DraftHeader> = {}): Promise<number> {
  return createDraft(db, await biller(), header)
}

/**
 * ⚡ Direct bill on an order (owner 27 Nov 2026: bill it right there on the Direct Billing screen).
 * Admins: any pending / assigned order (⚡ on the Orders list). Billers: orders already sent to them
 * as a Direct bill (Bills tab). The order's draft (new or the one left open), its lines and picker.
 */
export async function openDirectBillForOrder(orderId: number): Promise<OrderForDirectBill & { draft: DraftDetail }> {
  const u = await requireAnyRole('biller', 'admin')
  // Billers open open orders too (owner, 7 Dec 2026): the Bills tab lists them, no picker step first.
  const out = await openOrderDraft(db, { id: u.id, name: u.name }, Math.floor(Number(orderId)), { allowOpen: true })
  return { ...out, draft: await loadDraft(db, out.draftId) }
}

export async function openDirectBillDraft(draftId: number): Promise<DraftDetail> {
  await biller()
  return loadDraft(db, draftId)
}

export async function saveDirectBillDraft(draftId: number, header: Partial<DraftHeader>): Promise<void> {
  await biller()
  await saveDraftHeader(db, draftId, header)
}

/**
 * Save one scanned box on the draft. Also says whether its article is in the master and whether
 * this user may add it there (admins get the New Article form; billers a warning).
 */
export async function scanIntoDirectBill(draftId: number, rawInput: string, clientEventId: string): Promise<AddScanOutcome & { canCreateArticle: boolean }> {
  const u = await requireAnyRole('biller', 'admin')
  const out = await addDraftScan(db, { id: u.id, name: u.name }, draftId, rawInput, clientEventId)
  return { ...out, canCreateArticle: hasPermission(u.roles, 'articles.create_from_scan') }
}

export async function removeFromDirectBill(draftId: number, rawInputs: string[]): Promise<number> {
  await biller()
  return removeDraftScans(db, draftId, rawInputs.slice(0, 2000), 'removed from bill')
}

export async function discardDirectBillDraft(draftId: number): Promise<void> {
  await discardDraft(db, await biller(), draftId)
}

/**
 * The party's open orders from the last 7 days (owner, 4 Dec 2026: too many orders, or one forgotten):
 * Direct Billing offers "Bill on ORD-…" so the bill goes on the order, not beside it. 1 query.
 */
export async function getOpenOrdersForParty(retailerId: string): Promise<OpenPartyOrder[]> {
  await biller()
  return openOrdersForParty(db, String(retailerId ?? ''))
}

/**
 * "Bill on ORD-…" opens the order's billing screen (owner, 9 Dec 2026): this Direct Billing draft,
 * with its boxes, becomes the order's draft (same rules as billing on it). One transaction.
 */
export async function moveDirectBillToOrder(draftId: number, orderId: number, retailerId: string): Promise<void> {
  const u = await biller()
  await moveDraftToOrder(db, { id: u.id, name: u.name }, Math.floor(Number(draftId)), Math.floor(Number(orderId)), String(retailerId ?? ''))
}

/**
 * Brands of hand-added articles (split bills, lib/billing/bill-split.ts): the article master's division,
 * else the brand the article was last billed as. Keys: article name in capitals. 1 query.
 */
export async function getArticleBrands(artNumbers: string[]): Promise<Record<string, KnownBrand>> {
  await biller()
  const m = await brandsFor(db, Array.isArray(artNumbers) ? artNumbers.slice(0, 200).map(String) : [])
  return Object.fromEntries(m)
}

/**
 * Generate a Direct Bill: a master retailer (bill type from it unless chosen), or a walk-in customer.
 * matchOrderId: bill on the party's open order instead (rules in lib/billing/order-match.ts).
 */
export async function generateDirectBillFromDraft(
  draftId: number, header: Partial<DraftHeader>, bill: { taxType?: TaxType; walkIn?: WalkIn; pickerId?: string; helpers?: { pickerId: string; pairs: number }[]; rates?: BillRates; saiRates?: BillRates; overrideCredit?: boolean; bundles?: number | null; cartons?: number | null; matchOrderId?: number } = {},
): Promise<GeneratedBill> {
  const { isAdmin, ...actor } = await biller()
  if (bill.taxType !== undefined && !isTaxType(bill.taxType)) throw new Error('Unknown bill type.')
  const { overrideCredit, ...rest } = bill
  return generateDirectBill(db, actor, draftId, header, { ...rest, credit: { allowed: isAdmin, requested: overrideCredit === true } })
}

/**
 * Bill an order (Invoices tab): status → billed, bill lines replaced, amounts frozen (sale_bills +
 * the party ledger), scanned boxes recorded and taken out of stock. One transaction; refuses if a box
 * is already on another bill or the party is not in the retailer master. Billing an already billed
 * order cancels its earlier bill first (same number unless the series changes).
 *
 * Direct bill from an order (owner, 23 Nov 2026): an order the admin sent straight to billing
 * (isEmergency, no picker) is billed as scanned; `packed` gives the pairs received per order line,
 * saved on the order (0 = out of stock), so what was not received stays marked on the order.
 * Statements: ~12 whatever the number of lines or boxes.
 */
export async function billOrder(
  orderId: number,
  scannedQrs: string[],
  /** disc: the row's own % (the order's article note Disc %, owner 7 Dec 2026); absent = lineDiscPct. */
  lines: { artNumber: string; mrp: number; qty: number; disc?: number | null }[],
  lineDiscPct: number,
  /** walkIn: a Cash order (lib/orders/bill-as.ts) billed on the walk-in counter, paid at once, not on the party's ledger. */
  /** seenStatus: the order's status when the biller opened it (audit BIZ-01): a repeat of a bill just made returns that bill. */
  /** saiRates: the Sai bill's own bill discount when other brands are split off (absent = 0 %). */
  opts: { taxType?: TaxType; walkIn?: WalkIn; packed?: { itemId: number; qty: number }[]; rates?: BillRates; saiRates?: BillRates; pickerId?: string; bundles?: number | null; cartons?: number | null; seenStatus?: string } = {},
): Promise<StockOutCounts & { skipped: number; billNo: string; taxType: TaxType; totals: BillTotalsPaise; walkIn: boolean; sai: SaiBill | null }> {
  const actor = await biller()
  if (opts.taxType !== undefined && !isTaxType(opts.taxType)) throw new Error('Unknown bill type.')
  const pct = Number(lineDiscPct)
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw new Error('Line discount must be between 0 and 100 %.')
  const walk = opts.walkIn ? cleanWalkIn(opts.walkIn) : null
  return db.transaction(async (tx) => {
    const o = await billingPartyFor(tx, orderId)
    if (!o) throw new Error('Order not found.')
    if (['cancelled', 'dispatched', 'delivered'].includes(o.status)) throw new Error(`This order is ${o.status}.`)
    const clean = lines
      .map((l) => {
        const d = l.disc == null ? NaN : Number(l.disc)
        const disc = Number.isFinite(d) && d >= 0 && d <= 100 ? Math.round(d * 100) / 100 : pct
        return { artNumber: String(l.artNumber ?? '').trim(), mrp: Math.max(0, Math.round(Number(l.mrp) * 100) / 100 || 0), qty: Math.floor(Number(l.qty)), disc, ownDisc: disc !== pct || Number.isFinite(d) }
      })
      .filter((l) => l.artNumber && l.qty > 0)
    // Split bill (owner, 11–15 Dec 2026; lib/billing/bill-split.ts): on a Shayona GST bill, articles the
    // master (or an earlier bill) knows as another brand go on their own Sai bill at 0 % unless the row
    // has its own %. Articles of unknown brand stay on the Shayona bill (they came from the order). 1 query.
    const split = !walk && !!o.retailerId && splitsBill({ taxType: opts.taxType ?? o.taxType ?? 'intra_state', walkIn: false })
    const known = split ? await brandsFor(tx, clean.map((l) => l.artNumber)) : new Map()
    const saiLines: SaiBillLine[] = []
    const mainLines: { artNumber: string; mrp: number; qty: number; disc: number }[] = []
    for (const { ownDisc, ...l } of clean) {
      const k = known.get(brandKey(l.artNumber))
      const brand = lineBrand({ boxed: false, master: k?.master, last: k?.last })
      if (split && sideOfBrand(brand) === 'sai') saiLines.push({ ...l, disc: ownDisc ? l.disc : 0, brand })
      else mainLines.push(l)
    }
    const allSai = mainLines.length === 0 && saiLines.length > 0
    const billLinesNow = allSai ? saiLines : mainLines
    const billTax: TaxType | null = walk ? null : allSai ? 'untaxed' : (opts.taxType ?? o.taxType)
    // Billed already although the biller opened it unbilled: a repeated request gets the bill it made;
    // a different bill (someone else billed it) is refused. Nothing is written either way.
    if (o.status === 'billed' && opts.seenStatus != null && opts.seenStatus !== 'billed') {
      const prev = await repeatedBill(tx, orderId, { lines: billLinesNow, walkIn: !!walk, taxType: billTax })
      if (prev) return { scanned: 0, carton: 0, unscanned: 0, unscanned_dispatch: 0, skipped: 0, billNo: prev.billNo, taxType: prev.taxType, totals: prev.totals, walkIn: prev.walkIn, sai: null }
    }
    if (!walk && (!o.retailerId || !o.taxType)) throw new Error(notInMasterMessage(o.shopkeeperName))
    if (opts.packed && !o.isEmergency) throw new Error('Only orders sent straight to billing are billed as scanned.')
    // No picker on the order (nobody claimed it or was assigned): the biller names who picked it
    // (owner, 27 Nov 2026). An order that has a picker keeps it.
    const pickerId = o.pickerId ?? await assertPickerChoice(tx, opts.pickerId)
    if (o.status === 'billed') await cancelSaleBill(tx, actor, orderId, 'billed again')
    await cancelEarlierSaiBills(tx, actor, orderId) // its Sai bill from the earlier billing, if any
    // isEmergency is kept: true = billed without the picker (Direct bill icon on Receipts).
    // Total bundles + cartons (optional): printed big on the bill for the tempo driver (owner, 4–5 Dec 2026).
    await tx.update(orders).set({ status: 'billed', billerId: actor.id, pickerId, billedAt: sql`now()`, retailerId: o.retailerId, billAs: billAsOfBill(billTax ?? 'untaxed', !!walk), totalBundles: cleanBundles(opts.bundles), totalCartons: cleanCartons(opts.cartons), updatedAt: sql`now()` })
      .where(and(eq(orders.id, orderId)))
    // Pairs received per order line; what was not received stays marked on the order.
    if (opts.packed?.length) await recordReceivedPairs(tx, actor, orderId, opts.packed)
    await tx.delete(billLines).where(eq(billLines.orderId, orderId))
    if (!billLinesNow.length) throw new Error('No items on this bill.')
    await tx.insert(billLines).values(billLinesNow.map((l) => ({ orderId, artNumber: l.artNumber, mrp: String(l.mrp), qty: l.qty, lineDiscPct: String(l.disc), brand: allSai ? (l as SaiBillLine).brand : null })))
    // Official bill number, frozen amounts and the ledger entry; HSN on each line — same transaction.
    const bill = await freezeSaleBill(tx, actor, {
      orderId, source: 'invoice', lines: billLinesNow, lineDiscPct: pct, rates: allSai ? opts.saiRates : opts.rates,
      party: walk ? { walkIn: walk } : { retailerId: o.retailerId!, taxType: billTax! },
    })
    // The party's advance goes to this bill (owner, 22 Nov 2026); a walk-in bill is paid at once.
    if (bill.retailerId) await applyAdvance(tx, actor, bill.retailerId, bill.saleBillId)
    await stampBillLineHsn(tx, orderId)
    const counts = await recordOrderScans(tx, actor, orderId, o.orderNumber, Array.isArray(scannedQrs) ? scannedQrs : [])
    const sai = allSai || !saiLines.length ? null : await makeSaiBill(tx, actor, {
      fromOrderId: orderId, party: { retailerId: o.retailerId!, shopkeeperName: o.shopkeeperName, shopkeeperPhone: null, shopkeeperAddress: null },
      pickerId, source: 'invoice', lines: saiLines, lineDiscPct: pct, rates: opts.saiRates,
    })
    return { ...counts, billNo: bill.billNo, taxType: bill.taxType, totals: bill.totals, walkIn: !!walk, sai }
  })
}

/**
 * Cancel a bill (replaces deleting it, owner 23 Nov 2026): the order is kept as cancelled with its
 * bill number, its boxes go back into stock, the frozen bill is marked cancelled and its ledger
 * entry reversed (money already paid against it becomes advance). Billers cancel billed orders;
 * admins also dispatched / delivered ones. One transaction, ~8 statements.
 */
export async function cancelBill(orderId: number, reason: string): Promise<{ orderId: number; billNo: string | null }> {
  const u = await requireAnyRole('biller', 'admin')
  const why = String(reason ?? '').trim()
  if (why.length < 3) throw new Error('Type why the bill is cancelled.')
  return db.transaction((tx) => cancelOrderBill(tx, { id: u.id, name: u.name }, orderId, why, u.roles.includes('admin')))
}

/**
 * Restore a cancelled bill (owner, 2 Dec 2026; admins only): same number, date and amounts; its boxes
 * out of stock again (refused if one is on another bill now); money paid against it set against it
 * again; the order back to the status it had. One transaction, ~13 statements (lib/billing/cancel-bill.ts).
 */
export async function restoreBill(orderId: number): Promise<RestoredBill> {
  const u = await requireAnyRole('admin')
  return restoreCancelledBill(db, { id: u.id, name: u.name }, Math.floor(Number(orderId)))
}

/** Edit bill by scanning (owner, 24 Nov 2026): the bill's lines and boxes. 1 query. */
export async function getBillForEdit(orderId: number): Promise<BillForEdit> {
  await biller()
  const b = await loadBillForEdit(db, Number(orderId))
  if (!b) throw new Error('This bill has no saved amounts (made before 23 Nov). Cancel it and bill again.')
  if (b.status !== 'billed') throw new Error(`Only bills not yet dispatched can be edited (this one is ${b.status}).`)
  return b
}

/**
 * Save an edit: boxes scanned on (raw labels) and off (box keys). Same number and date; stock,
 * bill lines, frozen amounts, ledger and money set against the bill follow. One transaction, ~18 statements.
 */
export async function saveBillEdit(orderId: number, add: string[], remove: string[]): Promise<EditedBill> {
  const actor = await biller()
  return editBillByScan(db, actor, Number(orderId), { add, remove })
}

/**
 * Admin Edit bill on the Direct Billing screen (owner, 1 Dec 2026): the bill, its boxes, its pairs added
 * by hand and the edit's draft (left open earlier, or new). Admins only. 2–3 queries.
 */
export async function openAdminBillEditor(orderId: number): Promise<BillEditOpen> {
  const u = await requireAnyRole('admin')
  return openAdminBillEdit(db, { id: u.id, name: u.name }, Math.floor(Number(orderId)))
}

/** Save an admin edit: everything on the screen, same bill date. Admins only. One transaction, ~22 statements. */
export async function saveAdminBillEditor(draftId: number, header: Partial<DraftHeader>, input: AdminEditInput): Promise<AdminEditedBill> {
  const u = await requireAnyRole('admin')
  return saveAdminBillEdit(db, { id: u.id, name: u.name }, Math.floor(Number(draftId)), header, input)
}
