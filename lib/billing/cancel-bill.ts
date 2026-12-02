// Cancel a bill, and restore a cancelled one (server only). docs/architecture/billing-stock.md.
//
// Cancel (owner, 23 Nov 2026): the order is kept as cancelled with its bill number, its boxes go back
// into stock, the frozen bill is marked cancelled and its ledger entry reversed (money already paid
// against it becomes advance).
//
// Restore (owner, 2 Dec 2026; admins only): undoes exactly one cancel. The cancel wrote the same
// transaction time (now()) on sale_bills."cancelledAt", the boxes' "releasedAt", the allocation
// reversals' "createdAt" and the 'bill.cancelled' audit row, so the restore finds precisely what that
// cancel undid. Frozen bills never change (sale_bills_guard), so the bill comes back as a NEW
// sale_bills row copied from the cancelled one: same number, date and amounts (as Edit bill does).
// Boxes now on another bill or draft stop the restore. One transaction, ~13 statements.

import { eq, sql } from 'drizzle-orm'
import { orders } from '@/lib/db/schema'
import type { Actor, Db, Tx } from '@/lib/db/types'
import { audit } from '@/lib/audit'
import { applyAdvance, lockParty } from '@/lib/payments/payments'
import { postOrderScans, releaseOrderScans, type StockOutCounts } from './bill-stock'
import { discardOpenOrderDrafts } from './admin-edit-bill'
import { cancelSaleBill } from './sale-bill'

/** Statuses a bill can be cancelled from (and restored to). */
const BILLED_STATUSES = ['billed', 'dispatched', 'delivered'] as const
type BilledStatus = (typeof BILLED_STATUSES)[number]

/**
 * Cancel the order's bill. Billers cancel billed orders; admins also dispatched / delivered ones.
 * Caller opens the transaction. ~8 statements.
 */
export async function cancelOrderBill(tx: Tx, actor: Actor, orderId: number, reason: string, isAdmin: boolean): Promise<{ orderId: number; billNo: string | null }> {
  const why = String(reason ?? '').trim()
  if (why.length < 3) throw new Error('Type why the bill is cancelled.')
  const [o] = await tx.select({ status: orders.status, billNo: orders.billNo }).from(orders).where(eq(orders.id, orderId)).for('update')
  if (!o) throw new Error('Order not found.')
  const allowed: readonly string[] = isAdmin ? BILLED_STATUSES : ['billed']
  if (!allowed.includes(o.status)) throw new Error(o.status === 'cancelled' ? 'This bill is already cancelled.' : `Only ${allowed.join(' / ')} bills can be cancelled here (this order is ${o.status}).`)
  await releaseOrderScans(tx, actor, orderId, `bill cancelled: ${why}`)
  await discardOpenOrderDrafts(tx, orderId, 'bill cancelled') // an admin edit left open frees its boxes
  const sb = await cancelSaleBill(tx, actor, orderId, why)
  await tx.update(orders).set({ status: 'cancelled', updatedAt: sql`now()` }).where(eq(orders.id, orderId))
  await audit(tx, { actor, action: 'bill.cancelled', entityType: 'order', entityId: orderId, before: { status: o.status }, after: { status: 'cancelled', billNo: sb?.billNo ?? o.billNo }, reason: why })
  return { orderId, billNo: sb?.billNo ?? o.billNo }
}

export interface RestoredBill {
  orderId: number
  billNo: string
  /** The status the order had before it was cancelled, now back. */
  status: BilledStatus
  /** Boxes put back on the bill (taken out of stock again). */
  boxes: number
  stock: StockOutCounts
  /** Money that was set against the bill when it was cancelled, set against it again (paise). */
  reattachedPaise: number
  /** Other advance of the party set against it, as any new bill does (paise). */
  advancePaise: number
  /** The bill had an early-payment discount; the cancel reversed it and it is not given again. */
  discountDropped: boolean
}

/** Restore a bill cancelled with Cancel bill: same number, date and amounts. Admins only (caller checks). */
export async function restoreCancelledBill(db: Db, actor: Actor, orderId: number): Promise<RestoredBill> {
  return db.transaction(async (tx) => {
    // 1. The order (locked) and its last frozen bill; the status it had, from the cancel's audit row.
    const cur = (await tx.execute<{
      status: string; orderNumber: string; saleBillId: string | null; billStatus: string | null; billNo: string | null
      retailerId: string | null; wasStatus: string | null; numberTaken: boolean; hadDiscount: boolean
    }>(sql`
      SELECT o.status, o."orderNumber", sb.id AS "saleBillId", sb.status AS "billStatus", sb."billNo", sb."retailerId",
        (SELECT a."before"->>'status' FROM audit_events a
          WHERE a."entityType" = 'order' AND a."entityId" = o.id::text AND a.action = 'bill.cancelled' AND a."occurredAt" = sb."cancelledAt"
          ORDER BY a.id DESC LIMIT 1) AS "wasStatus",
        EXISTS (SELECT 1 FROM sale_bills x WHERE x."billNo" = sb."billNo" AND x.status = 'active') AS "numberTaken",
        EXISTS (SELECT 1 FROM party_ledger_entries e JOIN party_ledger_entries r ON r."reversalOfId" = e.id AND r."createdAt" = sb."cancelledAt"
                WHERE e."saleBillId" = sb.id AND e.kind = 'discount') AS "hadDiscount"
      FROM orders o
      LEFT JOIN LATERAL (
        SELECT b.id, b.status, b."billNo", b."retailerId", b."cancelledAt" FROM sale_bills b WHERE b."orderId" = o.id ORDER BY b.id DESC LIMIT 1
      ) sb ON true
      WHERE o.id = ${orderId}
      FOR UPDATE OF o`)).rows[0]
    if (!cur) throw new Error('Order not found.')
    if (cur.status !== 'cancelled') throw new Error(`This order is ${cur.status}. Only a cancelled bill can be restored.`)
    if (!cur.saleBillId || cur.billStatus !== 'cancelled' || !cur.billNo) {
      throw new Error('This order has no saved bill to restore (it was cancelled before billing, or billed before 23 Nov 2026).')
    }
    const was = BILLED_STATUSES.find((s) => s === cur.wasStatus)
    if (!was) throw new Error('This order was not cancelled with "Cancel bill", so it cannot be restored here. Bill it again instead.')
    if (cur.numberTaken) throw new Error(`Bill number ${cur.billNo} is on another active bill now. Bill this order again instead.`)
    const oldId = Number(cur.saleBillId)

    // 2. The boxes this cancel freed: back on the order, unless a box is on another bill or draft now.
    const box = (await tx.execute<{
      total: number; restored: number
      held: { articleCode: string | null; sizeLabel: string | null; billNo: string | null; party: string | null }[] | null
    }>(sql`
      WITH src AS (
        SELECT b.id, b."rawInput", b."dedupeKey", b."articleCode", b."colourCode", b."sizeLabel", b.mrp, b."userId", b."userName"
        FROM bill_scans b JOIN sale_bills sb ON sb.id = ${oldId}
        WHERE b."orderNumber" = ${cur.orderNumber} AND b.status = 'released' AND b."orderId" IS NULL AND b."releasedAt" = sb."cancelledAt"
      ), ins AS (
        INSERT INTO bill_scans ("clientEventId", "orderId", "orderNumber", "rawInput", "dedupeKey", "articleCode", "colourCode", "sizeLabel", mrp, "userId", "userName")
        SELECT gen_random_uuid(), ${orderId}, ${cur.orderNumber}, s."rawInput", s."dedupeKey", s."articleCode", s."colourCode", s."sizeLabel", s.mrp, s."userId", s."userName"
        FROM src s ORDER BY s.id
        ON CONFLICT DO NOTHING
        RETURNING id
      )
      SELECT (SELECT count(*) FROM src)::int AS total, (SELECT count(*) FROM ins)::int AS restored,
        (SELECT json_agg(json_build_object('articleCode', s."articleCode", 'sizeLabel', s."sizeLabel",
                  'billNo', coalesce(o."billNo", h."orderNumber"), 'party', coalesce(nullif(o."shopkeeperName", ''), nullif(d."shopkeeperName", ''))))
           FROM src s JOIN bill_scans h ON h."dedupeKey" = s."dedupeKey" AND h.status = 'active'
           LEFT JOIN orders o ON o.id = h."orderId" LEFT JOIN direct_bill_drafts d ON d.id = h."draftId") AS held`)).rows[0]
    const held = box.held ?? []
    if (held.length || box.restored !== box.total) {
      const list = held.slice(0, 5).map((x) => `${x.articleCode ?? '?'} size ${x.sizeLabel ?? '?'} (${x.billNo ? `bill ${x.billNo}` : 'a draft'}${x.party ? ` — ${x.party}` : ''})`).join(', ')
      const n = held.length || box.total - box.restored
      throw new Error(`Cannot restore: ${n} box${n === 1 ? ' from this bill is' : 'es from this bill are'} on another bill now${list ? `: ${list}` : ''}. Take ${n === 1 ? 'it' : 'them'} off that bill first, or bill this order again.`)
    }
    const stock = await postOrderScans(tx, actor, orderId, cur.orderNumber)

    // 3. The bill again: a copy of the cancelled row (same number, date, amounts) and its ledger entry.
    const nb = (await tx.execute<{ id: string; entryId: string | null; grandTotalPaise: string }>(sql`
      WITH b AS (
        INSERT INTO sale_bills ("orderId", "retailerId", "customerName", "customerPhone", "paidMode", "billNo", "billDate", "billedAt", source, "taxType",
          "totalQty", "lineDiscPct", "grossPaise", "discountPct", "discountPaise", "taxablePaise",
          "cgstPct", "cgstPaise", "sgstPct", "sgstPaise", "igstPct", "igstPaise", "roundOffPaise", "grandTotalPaise", "createdBy", "createdByName")
        SELECT "orderId", "retailerId", "customerName", "customerPhone", "paidMode", "billNo", "billDate", "billedAt", source, "taxType",
          "totalQty", "lineDiscPct", "grossPaise", "discountPct", "discountPaise", "taxablePaise",
          "cgstPct", "cgstPaise", "sgstPct", "sgstPaise", "igstPct", "igstPaise", "roundOffPaise", "grandTotalPaise", "createdBy", "createdByName"
        FROM sale_bills WHERE id = ${oldId}
        RETURNING id, "retailerId", "billNo", "billDate", "grandTotalPaise"
      ), e AS (
        INSERT INTO party_ledger_entries ("retailerId", kind, "amountPaise", "entryDate", "saleBillId", "refNo", "idempotencyKey", "createdBy", "createdByName")
        SELECT "retailerId", 'bill', "grandTotalPaise", "billDate", id, "billNo", 'sale_bill:' || id, ${actor.id}, ${actor.name}
        FROM b WHERE "retailerId" IS NOT NULL
        RETURNING id
      )
      SELECT b.id, (SELECT id FROM e) AS "entryId", b."grandTotalPaise" FROM b`)).rows[0]
    const saleBillId = Number(nb.id)

    // 4. Money: what was set against the bill when it was cancelled goes back on it (each credit only as
    //    far as it is still unused), then the party's other advance, as on any new bill.
    let reattachedPaise = 0
    let advancePaise = 0
    if (cur.retailerId && nb.entryId) {
      await lockParty(tx, cur.retailerId)
      const back = (await tx.execute<{ amountPaise: string }>(sql`
        WITH prev AS (
          SELECT c.id, c."entryDate", sum(a."amountPaise") AS amt
          FROM party_allocations a
          JOIN party_allocations r ON r."reversalOfId" = a.id
          JOIN sale_bills sb ON sb.id = ${oldId} AND r."createdAt" = sb."cancelledAt"
          JOIN party_ledger_entries d ON d.id = a."debitEntryId" AND d."saleBillId" = sb.id AND d.kind = 'bill'
          JOIN party_ledger_entries c ON c.id = a."creditEntryId" AND c."saleBillId" IS NULL AND c.kind <> 'reversal'
          GROUP BY c.id, c."entryDate"
        ), avail AS (
          SELECT p.id, p."entryDate", LEAST(p.amt, oi."openPaise") AS amt
          FROM prev p JOIN party_open_items oi ON oi.id = p.id AND oi.side = 'credit'
        ), run AS (
          SELECT id, amt, sum(amt) OVER (ORDER BY "entryDate", id) AS cum FROM avail
        )
        INSERT INTO party_allocations ("retailerId", "debitEntryId", "creditEntryId", "amountPaise", method, "createdBy")
        SELECT ${cur.retailerId}, ${Number(nb.entryId)}, id, LEAST(amt, ${Number(nb.grandTotalPaise)} - (cum - amt)), 'auto', ${actor.id}
        FROM run WHERE cum - amt < ${Number(nb.grandTotalPaise)}
        RETURNING "amountPaise"`)).rows
      reattachedPaise = back.reduce((s, r) => s + Number(r.amountPaise), 0)
      advancePaise = await applyAdvance(tx, actor, cur.retailerId, saleBillId)
    }

    // 5. The order as it was before the cancel.
    await tx.update(orders).set({ status: was, updatedAt: sql`now()` }).where(eq(orders.id, orderId))
    const result: RestoredBill = {
      orderId, billNo: cur.billNo, status: was, boxes: box.restored, stock, reattachedPaise, advancePaise, discountDropped: cur.hadDiscount,
    }
    await audit(tx, {
      actor, action: 'bill.restored', entityType: 'order', entityId: orderId,
      before: { status: 'cancelled', saleBillId: oldId },
      after: { ...result, saleBillId },
    })
    return result
  })
}
