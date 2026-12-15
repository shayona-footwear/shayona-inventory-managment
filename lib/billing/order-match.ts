// A salesman's order and a Direct bill of the same party (owner, 4 Dec 2026). Server only.
//
// Too many orders, or an order forgotten: the biller bills the party directly (⚡ Direct bill, no
// order) while the salesman's order still waits. Without a match the order is picked and billed a
// second time, or stays open for ever. Two ways to match, both under the same rules:
//
//   1. While billing — Direct Billing shows the party's open orders; "Bill on ORD-512" bills that
//      order itself (generateDirectBill with matchOrderId → claimOrderForDraft). No second order.
//   2. Afterwards — the order's page (admins) lists the party's Direct bills that fit; "Match" closes
//      the order as billed on that bill (status cancelled + billedOnOrderId, migration 0028) and saves
//      the pairs received per line from the bill's boxes. The bill itself is not touched.
//
// Rules (MATCH_RULES): same party (never a walk-in); the order is pending or assigned (a picker has
// not packed it); the order was placed at most 7 days before the bill and at most 1 day after it
// (a salesman sending it late); a bill can be matched for 7 days after it was made; one bill ↔ one
// order; afterwards, at least one article on both.

import { sql } from 'drizzle-orm'
import type { Actor, Db, DbOrTx, Tx } from '@/lib/db/types'
import { audit } from '@/lib/audit'
import { readBoxLabel } from './box-label'
import { matchBoxesToOrder } from './order-receipt'
import { orderLinesWithColour } from './order-lines'
import { recordReceivedPairs } from './received-pairs'
import { cleanArticleNotes, type ArticleNotes } from '@/lib/orders/article-notes'
import { cleanBillAs, type BillAs } from '@/lib/orders/bill-as'

export const MATCH_RULES = {
  /** The order was placed at most this many days before the bill. */
  orderBeforeBillDays: 7,
  /** …and at most this many hours after it (sent late). */
  orderAfterBillHours: 24,
  /** A Direct bill can be matched this many days after it was made. */
  billMatchableDays: 7,
} as const

/** Open order of a party, offered on Direct Billing. */
export interface OpenPartyOrder {
  id: number
  orderNumber: string
  orderedAt: string
  status: 'pending' | 'assigned'
  pairs: number
  salesmanName: string | null
  pickerName: string | null
  /** Boxes already scanned for it on another Direct Billing screen (it cannot be billed here then). */
  boxesElsewhere: number
  /** The order's article notes (Carton pack, Disc %, MRP only) — billing on it uses them (owner, 7 Dec 2026). */
  articleNotes: ArticleNotes
  /** Shayona / Sai / Cash (lib/orders/bill-as.ts): billing on it starts as that. */
  billAs: BillAs
}

/** The order belongs to the party: its retailer, or (no retailer saved) the party's exact name. */
const ofParty = (retailerId: string) => sql`(o."retailerId" = ${retailerId}
  OR (o."retailerId" IS NULL AND lower(btrim(o."shopkeeperName")) = (SELECT lower(btrim(r."partyName")) FROM retailers r WHERE r.id = ${retailerId})))`

/**
 * The party's open orders placed in the last 7 days, newest first (at most 5). One query
 * (orders_retailer_idx), asked when a party is chosen on Direct Billing.
 */
export async function openOrdersForParty(db: DbOrTx, retailerId: string): Promise<OpenPartyOrder[]> {
  const rid = String(retailerId ?? '').trim()
  if (!rid) return []
  const r = await db.execute<{ id: number; orderNumber: string; orderedAt: string; status: 'pending' | 'assigned'; pairs: number; salesmanName: string | null; pickerName: string | null; boxesElsewhere: number; articleNotes: unknown; billAs: string }>(sql`
    SELECT o.id, o."orderNumber", o."orderedAt", o.status::text AS status, o."articleNotes", o."billAs",
      (SELECT coalesce(sum(i."quantityOrdered"), 0) FROM order_items i WHERE i."orderId" = o.id)::int AS pairs,
      s.name AS "salesmanName", p.name AS "pickerName",
      (SELECT count(*) FROM direct_bill_drafts d JOIN bill_scans b ON b."draftId" = d.id AND b.status = 'active'
        WHERE d."orderId" = o.id AND d.status = 'open')::int AS "boxesElsewhere"
    FROM orders o
    LEFT JOIN "user" s ON s.id = o."salesmanId"
    LEFT JOIN "user" p ON p.id = o."pickerId"
    WHERE o.status IN ('pending', 'assigned') AND ${ofParty(rid)}
      AND o."orderedAt" > now() - make_interval(days => ${MATCH_RULES.orderBeforeBillDays})
    ORDER BY o."orderedAt" DESC LIMIT 5`)
  return r.rows.map((x) => ({
    ...x, id: Number(x.id), pairs: Number(x.pairs), boxesElsewhere: Number(x.boxesElsewhere),
    orderedAt: new Date(x.orderedAt).toISOString(), articleNotes: cleanArticleNotes(x.articleNotes), billAs: cleanBillAs(x.billAs),
  }))
}

/**
 * While billing: tie the Direct Billing draft to the party's open order, so the bill is made on the
 * order (bill-stock.ts billOrderFromDraft). Checks the rules with the order row locked; an empty
 * draft left open for the order is closed, one with boxes refuses. Inside the bill's transaction.
 * 3–4 statements.
 */
export async function claimOrderForDraft(tx: Tx, actor: Actor, draftId: number, orderId: number, retailerId: string): Promise<void> {
  const [o] = (await tx.execute<{ orderNumber: string; status: string; fits: boolean; recent: boolean }>(sql`
    SELECT o."orderNumber", o.status::text AS status, ${ofParty(retailerId)} AS fits,
      o."orderedAt" > now() - make_interval(days => ${MATCH_RULES.orderBeforeBillDays}) AS recent
    FROM orders o WHERE o.id = ${orderId} FOR UPDATE OF o`)).rows
  if (!o) throw new Error('Order not found.')
  if (!o.fits) throw new Error(`${o.orderNumber} is another party's order.`)
  if (o.status !== 'pending' && o.status !== 'assigned') throw new Error(`${o.orderNumber} is ${o.status} — bill it without the order.`)
  if (!o.recent) throw new Error(`${o.orderNumber} is more than ${MATCH_RULES.orderBeforeBillDays} days old — bill it without the order.`)
  // The order's own draft (⚡ on the order, left open): empty → closed; with boxes → someone is billing it.
  const others = (await tx.execute<{ id: number; boxes: number; billerName: string }>(sql`
    SELECT d.id, d."billerName", (SELECT count(*) FROM bill_scans b WHERE b."draftId" = d.id AND b.status = 'active')::int AS boxes
    FROM direct_bill_drafts d WHERE d."orderId" = ${orderId} AND d.status = 'open' AND d.id <> ${draftId}`)).rows
  const busy = others.find((d) => Number(d.boxes) > 0)
  if (busy) throw new Error(`${o.orderNumber} is being billed on another screen (${busy.billerName || 'a biller'}, ${busy.boxes} box(es)). Finish or discard that one, or bill this without the order.`)
  if (others.length) {
    await tx.execute(sql`UPDATE direct_bill_drafts SET status = 'discarded', "closedAt" = now(), "updatedAt" = now()
      WHERE "orderId" = ${orderId} AND status = 'open' AND id <> ${draftId}`)
  }
  await tx.execute(sql`UPDATE direct_bill_drafts SET "orderId" = ${orderId}, "updatedAt" = now() WHERE id = ${draftId} AND status = 'open'`)
  await audit(tx, { actor, action: 'direct_bill.matched_order', entityType: 'order', entityId: orderId, after: { orderNumber: o.orderNumber, draftId, when: 'billing' } })
}

/**
 * Direct Billing → "Bill on ORD-…" (owner, 9 Dec 2026): the order's own billing screen opens (order
 * check, size / colour changes) and the boxes already scanned here go with it. The draft is tied to
 * the order now, under the same rules as claimOrderForDraft; the order screen then finds it as the
 * order's open draft. One transaction, 4–6 statements.
 */
export async function moveDraftToOrder(db: Db, actor: Actor, draftId: number, orderId: number, retailerId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [d] = (await tx.execute<{ status: string; orderId: number | null }>(sql`
      SELECT status, "orderId" FROM direct_bill_drafts WHERE id = ${draftId} FOR UPDATE`)).rows
    if (!d || d.status !== 'open') throw new Error('This draft was already generated or discarded.')
    if (d.orderId != null) {
      if (Number(d.orderId) === orderId) return
      throw new Error('This bill is already on another order.')
    }
    await claimOrderForDraft(tx, actor, draftId, orderId, retailerId)
  })
}

/** A Direct bill an order can be matched to (afterwards). */
export interface DirectBillCandidate {
  /** The bill's own order row. */
  id: number
  orderNumber: string
  billNo: string
  billedAt: string
  pairs: number
  /** Articles of the order that are on the bill, of `ordered` articles. */
  common: number
  ordered: number
}

/**
 * Afterwards: the party's Direct bills (made without an order) this order fits, best first (at most
 * 5). One query (orders_retailer_idx). `onlyBillId`: check one bill (the match itself).
 */
export async function directBillsForOrder(db: DbOrTx, orderId: number, onlyBillId?: number): Promise<DirectBillCandidate[]> {
  const r = await db.execute<{ id: number; orderNumber: string; billNo: string; billedAt: string; pairs: number; common: number; ordered: number }>(sql`
    WITH o AS (
      SELECT x.id, x."orderedAt", coalesce(x."retailerId",
        (SELECT r.id FROM retailers r WHERE lower(btrim(r."partyName")) = lower(btrim(x."shopkeeperName")) ORDER BY r.id LIMIT 1)) AS rid
      FROM orders x WHERE x.id = ${orderId} AND x.status IN ('pending', 'assigned') AND x."billedOnOrderId" IS NULL
    ), arts AS (
      SELECT DISTINCT upper(btrim(coalesce(nullif(btrim(i."artCode"), ''), i."artNumber"))) AS code, upper(btrim(i."artNumber")) AS name
      FROM order_items i WHERE i."orderId" = ${orderId}
    )
    SELECT * FROM (
      SELECT b.id, b."orderNumber", b."billNo", b."billedAt",
        (SELECT coalesce(sum(l.qty), 0) FROM bill_lines l WHERE l."orderId" = b.id)::int AS pairs,
        (SELECT count(*) FROM arts a WHERE EXISTS (
          SELECT 1 FROM bill_lines l WHERE l."orderId" = b.id AND upper(btrim(l."artNumber")) IN (a.code, a.name)))::int AS common,
        (SELECT count(*) FROM arts)::int AS ordered
      FROM o JOIN orders b ON b."retailerId" = o.rid
      WHERE b.id <> o.id AND b."isEmergency" AND b."billNo" IS NOT NULL
        AND b.status IN ('billed', 'dispatched', 'delivered')
        AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i."orderId" = b.id)       -- made on Direct Billing, no order
        AND NOT EXISTS (SELECT 1 FROM orders m WHERE m."billedOnOrderId" = b.id)  -- not matched yet
        AND b."billedAt" > now() - make_interval(days => ${MATCH_RULES.billMatchableDays})
        AND o."orderedAt" BETWEEN b."billedAt" - make_interval(days => ${MATCH_RULES.orderBeforeBillDays})
                              AND b."billedAt" + make_interval(hours => ${MATCH_RULES.orderAfterBillHours})
        ${onlyBillId != null ? sql`AND b.id = ${onlyBillId}` : sql``}
    ) c WHERE c.common > 0
    ORDER BY c.common DESC, c."billedAt" DESC LIMIT 5`)
  return r.rows.map((x) => ({
    id: Number(x.id), orderNumber: x.orderNumber, billNo: x.billNo, billedAt: new Date(x.billedAt).toISOString(),
    pairs: Number(x.pairs), common: Number(x.common), ordered: Number(x.ordered),
  }))
}

export interface MatchedOrder { orderNumber: string; billNo: string; billOrderNumber: string; shortLines: number }

/**
 * Afterwards: the order was billed on this Direct bill. The order is closed (cancelled, pointing at
 * the bill) with the pairs received per line from the bill's boxes; the bill, its amounts, the
 * ledger and stock are not touched. Refuses when the rules do not fit. One transaction, ~6 statements.
 */
export async function matchOrderToDirectBill(tx: Tx, actor: Actor, orderId: number, billId: number): Promise<MatchedOrder> {
  const [o] = (await tx.execute<{ orderNumber: string; status: string }>(sql`
    SELECT "orderNumber", status::text AS status FROM orders WHERE id = ${orderId} FOR UPDATE`)).rows
  if (!o) throw new Error('Order not found.')
  if (o.status !== 'pending' && o.status !== 'assigned') throw new Error(`${o.orderNumber} is ${o.status} — only a pending or assigned order can be matched.`)
  const [bill] = await directBillsForOrder(tx, orderId, billId)
  if (!bill) {
    throw new Error(`This bill cannot be matched to ${o.orderNumber}: it must be a Direct bill of the same party, made in the last ${MATCH_RULES.billMatchableDays} days, `
      + `within ${MATCH_RULES.orderBeforeBillDays} days of the order, not matched already, with at least one article of the order.`)
  }
  // The unique index orders_billed_on_key stops a second order taking the same bill at the same moment.
  const saved = await tx.execute(sql`UPDATE orders SET status = 'cancelled', "billedOnOrderId" = ${billId}, "updatedAt" = now()
    WHERE id = ${orderId} AND status IN ('pending', 'assigned') RETURNING id`)
  if (!saved.rows.length) throw new Error(`${o.orderNumber} changed just now. Reload and check.`)
  // Pairs received per order line, from the bill's boxes (what did not come stays marked).
  const items = await orderLinesWithColour(tx, orderId)
  const raws = (await tx.execute<{ raw: string }>(sql`SELECT "rawInput" AS raw FROM bill_scans WHERE "orderId" = ${billId} AND status = 'active'`)).rows
  const boxes = raws.flatMap((x) => { const l = readBoxLabel(x.raw); return l.ok ? [{ articleCode: l.box.articleCode, sizeLabel: l.box.sizeLabel, colourCode: l.box.colourCode }] : [] })
  const receipt = matchBoxesToOrder(items, boxes)
  const short = await recordReceivedPairs(tx, actor, orderId, items.map((i) => ({ itemId: i.id, qty: receipt.received.get(i.id) ?? 0 })))
  await audit(tx, { actor, action: 'order.matched_to_direct_bill', entityType: 'order', entityId: orderId,
    after: { orderNumber: o.orderNumber, billOrderId: billId, billOrderNumber: bill.orderNumber, billNo: bill.billNo, shortLines: short.length } })
  return { orderNumber: o.orderNumber, billNo: bill.billNo, billOrderNumber: bill.orderNumber, shortLines: short.length }
}
