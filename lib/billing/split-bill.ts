// Split bills, server side (owner, 11–15 Dec 2026; rules in ./bill-split.ts; migration 0044).
//
// A Shayona GST party bill with other-brand lines (OD, ALORA, RUB, OXFORD …) is made as two bills in
// ONE transaction: the Shayona bill keeps the Relaxo lines and every scanned box; the other-brand
// lines go on a Sai bill (no GST, its own E- number), a second orders row with "splitFromOrderId"
// pointing to the first. The Sai bill holds no boxes (other brands have no QR labels), so stock is not
// touched by it. The two bills are then cancelled, edited and dispatched separately.

import { sql } from 'drizzle-orm'
import { billLines, orders } from '@/lib/db/schema'
import type { Actor, DbOrTx, Tx } from '@/lib/db/types'
import { audit } from '@/lib/audit'
import { applyAdvance } from '@/lib/payments/payments'
import { nextOrderNumber } from '@/lib/orders/order-number'
import { stampBillLineHsn } from './bill-number'
import { freezeSaleBill } from './sale-bill'
import { cancelOrderBill } from './cancel-bill'
import { brandKey, cleanBrand } from './bill-split'
import type { BillRates, BillTotalsPaise, TaxType } from './bill-totals'

const J = (v: unknown) => JSON.stringify(v)

export interface KnownBrand { master: string | null; last: string | null }

/**
 * The brand of each article name: its division in the article master (by name or code), else the
 * brand it was last billed as. One query, only for hand-added lines.
 */
export async function brandsFor(tx: DbOrTx, artNumbers: string[]): Promise<Map<string, KnownBrand>> {
  const keys = [...new Set(artNumbers.map(brandKey).filter(Boolean))].slice(0, 500)
  const out = new Map<string, KnownBrand>()
  if (!keys.length) return out
  const r = await tx.execute<{ art: string; master: string | null; last: string | null }>(sql`
    SELECT k.art,
      (SELECT a.division FROM articles a
        WHERE a.active AND btrim(coalesce(a.division, '')) <> ''
          AND (upper(btrim(a."artName")) = k.art OR upper(btrim(a."artCode")) = k.art)
        ORDER BY a.id LIMIT 1) AS master,
      (SELECT l.brand FROM bill_lines l
        WHERE l.brand IS NOT NULL AND upper(btrim(l."artNumber")) = k.art
        ORDER BY l.id DESC LIMIT 1) AS last
    FROM json_array_elements_text(${J(keys)}::json) AS k(art)`)
  for (const x of r.rows) out.set(x.art, { master: x.master, last: x.last })
  return out
}

export interface SaiBillLine { artNumber: string; mrp: number; qty: number; disc: number; brand: string }

export interface SaiBill {
  id: number; orderNumber: string; billNo: string; lines: SaiBillLine[]; billedAt: string
  taxType: TaxType; totals: BillTotalsPaise
}

/**
 * Make the Sai bill of a split bill: a new orders row (billed, same party, picker and salesman),
 * its lines, frozen amounts + ledger entry (Sai series), the party's advance, HSN. ~10 statements.
 */
export async function makeSaiBill(tx: Tx, actor: Actor, p: {
  fromOrderId: number
  party: { retailerId: string; shopkeeperName: string; shopkeeperPhone: string | null; shopkeeperAddress: string | null }
  pickerId: string | null
  source: 'direct' | 'invoice'
  lines: SaiBillLine[]
  lineDiscPct: number
  /** The Sai bill's own bill discount; absent = the Sai default (0 %). */
  rates?: BillRates
}): Promise<SaiBill> {
  if (!p.lines.length) throw new Error('No other-brand items for the Sai bill.')
  const number = await nextOrderNumber(tx)
  const [order] = await tx.insert(orders).values({
    orderNumber: number, shopkeeperName: p.party.shopkeeperName,
    // Phone and address as on the Shayona bill when not given.
    shopkeeperPhone: p.party.shopkeeperPhone ?? sql`(SELECT "shopkeeperPhone" FROM orders WHERE id = ${p.fromOrderId})`,
    shopkeeperAddress: p.party.shopkeeperAddress ?? sql`(SELECT "shopkeeperAddress" FROM orders WHERE id = ${p.fromOrderId})`,
    retailerId: p.party.retailerId, billerId: actor.id, pickerId: p.pickerId,
    // The salesman who took the order is credited for both bills.
    salesmanId: sql`(SELECT "salesmanId" FROM orders WHERE id = ${p.fromOrderId})`,
    status: 'billed', isEmergency: true, billAs: 'sai', splitFromOrderId: p.fromOrderId,
    packedAt: sql`now()`, billedAt: sql`now()`,
  }).returning({ id: orders.id, billedAt: orders.billedAt })
  await tx.insert(billLines).values(p.lines.map((l) => ({
    orderId: order.id, artNumber: l.artNumber, mrp: String(l.mrp), qty: l.qty, lineDiscPct: String(l.disc), brand: cleanBrand(l.brand) || null,
  })))
  const frozen = await freezeSaleBill(tx, actor, {
    orderId: order.id, source: p.source, lines: p.lines, lineDiscPct: p.lineDiscPct,
    party: { retailerId: p.party.retailerId, taxType: 'untaxed' }, rates: p.rates,
  })
  await applyAdvance(tx, actor, p.party.retailerId, frozen.saleBillId)
  await stampBillLineHsn(tx, order.id)
  await audit(tx, { actor, action: 'bill.split_sai', entityType: 'order', entityId: order.id,
    after: { orderNumber: number, billNo: frozen.billNo, splitFromOrderId: p.fromOrderId, lines: p.lines.length, pairs: p.lines.reduce((t, l) => t + l.qty, 0) } })
  return {
    id: order.id, orderNumber: number, billNo: frozen.billNo, lines: p.lines, billedAt: new Date(order.billedAt ?? Date.now()).toISOString(),
    taxType: frozen.taxType, totals: frozen.totals,
  }
}

/**
 * An order billed again makes a new Sai bill, so its earlier Sai bill (still billed, not dispatched)
 * is cancelled first; a dispatched one stops the new bill. 1 query (+ the cancel when there is one).
 */
export async function cancelEarlierSaiBills(tx: Tx, actor: Actor, orderId: number): Promise<string[]> {
  const r = await tx.execute<{ id: number; status: string; billNo: string | null; orderNumber: string }>(sql`
    SELECT id, status, "billNo", "orderNumber" FROM orders
    WHERE "splitFromOrderId" = ${orderId} AND status IN ('billed', 'dispatched', 'delivered') FOR UPDATE`)
  const gone = r.rows.find((x) => x.status !== 'billed')
  if (gone) throw new Error(`Its Sai bill ${gone.billNo ?? gone.orderNumber} is already ${gone.status}. Cancel that bill first (admin), then bill again.`)
  const out: string[] = []
  for (const x of r.rows) {
    await cancelOrderBill(tx, actor, Number(x.id), 'its Shayona bill was billed again', false)
    out.push(x.billNo ?? x.orderNumber)
  }
  return out
}
