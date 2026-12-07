// Restore a cancelled bill (owner, 2 Dec 2026; lib/billing/cancel-bill.ts): same number, date and
// amounts; boxes out of stock again; money paid against it set against it again; the order back to
// the status it had. Refused when a box is on another bill now, or there is no cancelled bill.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { recordBoxScan } from '../../lib/inventory/scan-service'
import { addDraftScan, createDraft, generateDirectBill } from '../../lib/billing/bill-stock'
import { cancelOrderBill, restoreCancelledBill } from '../../lib/billing/cancel-bill'
import { partySummary, recordPayment } from '../../lib/payments/payments'
import { loadBillsForPrint } from '../../lib/billing/bill-print-data'
import type { Actor } from '../../lib/db/types'

// Real labels (same corpus as billing-stock). PUG-N42 White size 6, MRP 339.50.
const BOX = 'A1PUGN42G-WHWH0006-0726R10MA0-339.50-1010-Z76BA-1006101722'
const BOX_2 = 'A1PUGN42G-WHWH0006-0726R10MA0-339.50-1010-LE69Q-1006101721'

describe('restore a cancelled bill (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  let sku6 = 0
  const admin: Actor = { id: 'u-admin', name: 'Admin' }
  const num = async (s: ReturnType<typeof sql>) => Number(Object.values((await h.db.execute(s)).rows[0] ?? { x: 0 })[0])
  const scanned = () => num(sql`SELECT coalesce(sum(quantity),0)::int FROM stock_balances WHERE "skuId" = ${sku6} AND provenance = 'scanned'`)
  const healthy = async () => {
    assert.equal(await num(sql`SELECT count(*) FROM party_balance_mismatches`), 0, 'balance = sum of entries')
    assert.equal(await num(sql`SELECT count(*) FROM party_open_item_mismatches`), 0, 'unpaid − advance = balance')
    assert.equal(await num(sql`SELECT count(*) FROM stock_balance_mismatches`), 0, 'stock balance = sum of movements')
  }
  const cancel = (orderId: number, why = 'wrong party') => h.db.transaction((tx) => cancelOrderBill(tx, admin, orderId, why, true))
  const directBill = async (boxes: string[]) => {
    const d = await createDraft(h.db, admin)
    for (const raw of boxes) await addDraftScan(h.db, admin, d, raw, randomUUID())
    return generateDirectBill(h.db, admin, d, { shopkeeperName: 'Om Shoes', lineDiscPct: 30 }, { pickerId: 'u-admin' })
  }
  const status = (orderId: number) => h.db.execute<{ status: string }>(sql`SELECT status FROM orders WHERE id = ${orderId}`).then((r) => r.rows[0].status)

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-admin','Admin','a@test.local','admin')`)
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", "taxType") VALUES ('R1', 'Om Shoes', 'intra_state')`)
    const art = await h.db.execute<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode") VALUES ('PUG-N42','PUGN42G','White','WHWH') RETURNING id`)
    const s = await h.db.execute<{ id: number }>(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") VALUES (${art.rows[0].id},'6',1) RETURNING id`)
    sku6 = Number(s.rows[0].id)
    for (const raw of [BOX, BOX_2]) assert.equal((await recordBoxScan(h.db, admin, { clientEventId: randomUUID(), rawInput: raw })).status, 'saved')
  })
  after(async () => { await h?.close() })

  test('cancel then restore: same number, date and amount; boxes out again; the payment is on the bill again', async () => {
    const b = await directBill([BOX, BOX_2])
    assert.equal(await scanned(), 0)
    const pay = await h.db.transaction((tx) => recordPayment(tx, admin, { clientId: randomUUID(), retailerId: 'R1', receivedOn: '2026-11-20', mode: 'cash', amountPaise: 20000, into: { kind: 'cash' } }))
    assert.equal(pay.allocatedPaise, 20000)
    const before = await partySummary(h.db, 'R1')
    const old = (await h.db.execute<{ id: string; billDate: string }>(sql`SELECT id, "billDate"::text AS "billDate" FROM sale_bills WHERE "orderId" = ${b.id} AND status = 'active'`)).rows[0]

    await cancel(b.id)
    assert.equal(await status(b.id), 'cancelled')
    assert.equal(await scanned(), 2, 'boxes back in stock')
    assert.equal((await partySummary(h.db, 'R1')).advancePaise, 20000, 'the payment became advance')

    const r = await restoreCancelledBill(h.db, admin, b.id)
    assert.deepEqual([r.billNo, r.status, r.boxes, r.stock.scanned, r.reattachedPaise, r.advancePaise, r.discountDropped], [b.billNo, 'billed', 2, 2, 20000, 0, false])
    assert.equal(await status(b.id), 'billed')
    assert.equal(await scanned(), 0, 'boxes out of stock again')
    const now = (await h.db.execute<{ id: string; billNo: string; billDate: string; grandTotalPaise: string }>(sql`
      SELECT id, "billNo", "billDate"::text AS "billDate", "grandTotalPaise" FROM sale_bills WHERE "orderId" = ${b.id} AND status = 'active'`)).rows
    assert.equal(now.length, 1)
    assert.notEqual(now[0].id, old.id, 'a new frozen row')
    assert.deepEqual([now[0].billNo, now[0].billDate, Number(now[0].grandTotalPaise)], [b.billNo, old.billDate, b.totals.grandTotalPaise])
    const after = await partySummary(h.db, 'R1')
    assert.deepEqual([after.balancePaise, after.unpaidPaise, after.advancePaise], [before.balancePaise, before.unpaidPaise, before.advancePaise], 'party exactly as before the cancel')
    assert.equal(await num(sql`SELECT count(*) FROM bill_scans WHERE "orderId" = ${b.id} AND status = 'active' AND "postedAt" IS NOT NULL`), 2)
    assert.equal(await num(sql`SELECT count(*) FROM audit_events WHERE action = 'bill.restored' AND "entityId" = ${String(b.id)}`), 1)
    await healthy()

    // Once only; and it can be cancelled (and restored) again.
    await assert.rejects(restoreCancelledBill(h.db, admin, b.id), /This order is billed/)
    await cancel(b.id, 'second time')
    assert.equal((await restoreCancelledBill(h.db, admin, b.id)).boxes, 2)
    await cancel(b.id, 'leave cancelled for the next test')
    await healthy()
  })

  test('a box on another bill now stops the restore; nothing changes', async () => {
    const cancelled = Number((await h.db.execute<{ id: number }>(sql`SELECT id FROM orders WHERE status = 'cancelled' ORDER BY id DESC LIMIT 1`)).rows[0].id)
    const other = await directBill([BOX])
    await assert.rejects(restoreCancelledBill(h.db, admin, cancelled), /Cannot restore: 1 box from this bill is on another bill now: PUGN42G size 6 \(bill/)
    assert.equal(await status(cancelled), 'cancelled')
    assert.equal(await num(sql`SELECT count(*) FROM bill_scans WHERE "orderId" = ${cancelled} AND status = 'active'`), 0)
    // Free the box again: the restore goes through.
    await cancel(other.id)
    assert.equal((await restoreCancelledBill(h.db, admin, cancelled)).boxes, 2)
    await healthy()
    await cancel(cancelled)
  })

  test('a cancelled order shows its cancelled bill on Orders (never for printing)', async () => {
    const b = await directBill([BOX])
    const live = (await loadBillsForPrint(h.db, [b.id]))[b.id]
    await cancel(b.id)
    const forPrint = (await loadBillsForPrint(h.db, [b.id]))[b.id]
    assert.equal(forPrint.amounts, null, 'printing: no live bill')
    const shown = (await loadBillsForPrint(h.db, [b.id], { cancelled: true }))[b.id]
    assert.deepEqual(shown.lines, live.lines, 'the bill items are kept on cancel')
    assert.deepEqual([shown.amounts?.grandTotalPaise, shown.lineDiscPct, shown.unpaidPaise], [b.totals.grandTotalPaise, live.lineDiscPct, null])
    // Restored: the live bill again (the active row is preferred over the cancelled one).
    await restoreCancelledBill(h.db, admin, b.id)
    const again = (await loadBillsForPrint(h.db, [b.id], { cancelled: true }))[b.id]
    assert.deepEqual([again.amounts?.grandTotalPaise, again.unpaidPaise], [live.amounts?.grandTotalPaise, live.unpaidPaise])
    await cancel(b.id)
  })

  test('a dispatched bill comes back dispatched; an order cancelled before billing cannot be restored', async () => {
    const b = await directBill([BOX])
    await h.db.execute(sql`UPDATE orders SET status = 'dispatched', "dispatchedAt" = now() WHERE id = ${b.id}`)
    await cancel(b.id)
    assert.equal((await restoreCancelledBill(h.db, admin, b.id)).status, 'dispatched')
    assert.equal(await status(b.id), 'dispatched')

    const o = Number((await h.db.execute<{ id: number }>(sql`
      INSERT INTO orders ("orderNumber", "shopkeeperName", status) VALUES ('ORD-NB-1', 'Om Shoes', 'cancelled') RETURNING id`)).rows[0].id)
    await assert.rejects(restoreCancelledBill(h.db, admin, o), /no saved bill to restore/)
    await healthy()
  })
})
