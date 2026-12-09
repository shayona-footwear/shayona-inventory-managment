// A salesman's order and a Direct bill of the same party (owner, 4 Dec 2026): bill on the open order
// while billing, or match the order to the Direct bill afterwards — never a too-old order or bill.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { addDraftScan, createDraft, generateDirectBill, loadDraft, openOrderDraft, saveDraftHeader } from '../../lib/billing/bill-stock'
import { directBillsForOrder, matchOrderToDirectBill, moveDraftToOrder, openOrdersForParty } from '../../lib/billing/order-match'
import type { Actor } from '../../lib/db/types'

// Real labels: PUG-N42 White, MRP 339.50 — size 6 (several boxes) and size 8.
const box6 = (tag: string) => `A1PUGN42G-WHWH0006-0726R10MA0-339.50-1010-${tag}-1006101722`
const BOX_SIZE_8 = 'A1PUGN42G-WHWH0008-0726R10MA0-339.50-1010-CJASC-1006106444'

describe('direct bill ↔ salesman order matching (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const admin: Actor = { id: 'u-admin', name: 'Admin' }
  const q = async <T extends Record<string, unknown>>(s: ReturnType<typeof sql>) => (await h.db.execute<T>(s)).rows
  const order = async (no: string, party: string, opts: { daysAgo?: number; retailerId?: string | null; status?: string; art?: string } = {}) => {
    const id = Number((await q<{ id: number }>(sql`
      INSERT INTO orders ("orderNumber", "shopkeeperName", "retailerId", status, "salesmanId", "orderedAt")
      VALUES (${no}, ${party}, ${opts.retailerId ?? null}, ${opts.status ?? 'pending'}::order_status, 'u-admin', now() - make_interval(days => ${opts.daysAgo ?? 0}))
      RETURNING id`))[0].id)
    await h.db.execute(sql`INSERT INTO order_items ("orderId", "artNumber", "artCode", "colorNumber", "sizeNumber", "quantityOrdered") VALUES
      (${id}, ${opts.art ?? 'PUG-N42'}, ${opts.art ? null : 'PUGN42G'}, 'White', '6', 2), (${id}, ${opts.art ?? 'PUG-N42'}, ${opts.art ? null : 'PUGN42G'}, 'White', '7', 1)`)
    return id
  }
  const draftWith = async (party: string, raws: string[]) => {
    const d = await createDraft(h.db, admin, { shopkeeperName: party })
    await saveDraftHeader(h.db, d, { shopkeeperName: party })
    for (const raw of raws) assert.equal((await addDraftScan(h.db, admin, d, raw, randomUUID())).status, 'added')
    return d
  }

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName") VALUES ('V901', 'Test Shop'), ('V902', 'Other Shop')`)
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-admin','Admin','a@test.local','admin')`)
    const art = await q<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode") VALUES ('PUG-N42','PUGN42G','White','WHWH') RETURNING id`)
    await h.db.execute(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") VALUES (${art[0].id},'6',1),(${art[0].id},'7',2),(${art[0].id},'8',3)`)
  })
  after(async () => { await h?.close() })

  test('Direct Billing lists the party\'s open orders of the last 7 days only (name-only orders too)', async () => {
    await order('ORD-A1', 'Test Shop')                                   // no retailer saved: matched by name
    await order('ORD-A2', 'Test Shop', { retailerId: 'V901', daysAgo: 2 })
    await order('ORD-OLD', 'Test Shop', { retailerId: 'V901', daysAgo: 9 })
    await order('ORD-OTHER', 'Other Shop', { retailerId: 'V902' })
    await order('ORD-PACKED', 'Test Shop', { retailerId: 'V901', status: 'packed' })
    const list = await openOrdersForParty(h.db, 'V901')
    assert.deepEqual(list.map((o) => [o.orderNumber, o.pairs]), [['ORD-A1', 3], ['ORD-A2', 3]])
  })

  test('"Bill on ORD-…": the order itself is billed, no new order; pairs received saved', async () => {
    const [a2] = (await openOrdersForParty(h.db, 'V901')).filter((o) => o.orderNumber === 'ORD-A2')
    const before = Number((await q<{ n: number }>(sql`SELECT count(*)::int n FROM orders`))[0].n)
    const d = await draftWith('Test Shop', [box6('MA001'), box6('MA002'), BOX_SIZE_8])
    const bill = await generateDirectBill(h.db, admin, d, { shopkeeperName: 'Test Shop' }, { pickerId: 'u-admin', matchOrderId: a2.id })
    assert.deepEqual([bill.id, bill.orderNumber], [a2.id, 'ORD-A2'])
    assert.equal(Number((await q<{ n: number }>(sql`SELECT count(*)::int n FROM orders`))[0].n), before)
    const lines = await q<{ quantityPacked: number }>(sql`SELECT "quantityPacked" FROM order_items WHERE "orderId" = ${a2.id} ORDER BY id`)
    assert.deepEqual(lines.map((l) => Number(l.quantityPacked)), [2, 0])
    assert.equal((await openOrdersForParty(h.db, 'V901')).some((o) => o.id === a2.id), false)
  })

  test('billing on an order refuses another party\'s order, a too-old order and a walk-in', async () => {
    const [other] = await q<{ id: number }>(sql`SELECT id FROM orders WHERE "orderNumber" = 'ORD-OTHER'`)
    const [old] = await q<{ id: number }>(sql`SELECT id FROM orders WHERE "orderNumber" = 'ORD-OLD'`)
    const d = await draftWith('Test Shop', [box6('MB001')])
    await assert.rejects(generateDirectBill(h.db, admin, d, { shopkeeperName: 'Test Shop' }, { pickerId: 'u-admin', matchOrderId: Number(other.id) }), /another party/)
    await assert.rejects(generateDirectBill(h.db, admin, d, { shopkeeperName: 'Test Shop' }, { pickerId: 'u-admin', matchOrderId: Number(old.id) }), /more than 7 days old/)
    await assert.rejects(generateDirectBill(h.db, admin, d, { shopkeeperName: 'Test Shop' },
      { pickerId: 'u-admin', walkIn: { name: 'Walk', phone: '', paidMode: 'cash', discountPct: 0 }, matchOrderId: Number(old.id) }), /walk-in/)
    // The draft is untouched: still a plain Direct bill draft.
    const [dr] = await q<{ status: string; orderId: number | null }>(sql`SELECT status, "orderId" FROM direct_bill_drafts WHERE id = ${d}`)
    assert.deepEqual([dr.status, dr.orderId], ['open', null])
  })

  test('afterwards: a forgotten order is matched to the party\'s Direct bill; one bill ↔ one order', async () => {
    // The Direct bill made without the order (the draft of the last test).
    const [d] = await q<{ id: number }>(sql`SELECT id FROM direct_bill_drafts WHERE status = 'open' AND "orderId" IS NULL ORDER BY id DESC LIMIT 1`)
    const bill = await generateDirectBill(h.db, admin, Number(d.id), { shopkeeperName: 'Test Shop' }, { pickerId: 'u-admin' })
    const [a1] = await q<{ id: number }>(sql`SELECT id FROM orders WHERE "orderNumber" = 'ORD-A1'`)
    const list = await directBillsForOrder(h.db, Number(a1.id))
    assert.deepEqual(list.map((b) => [b.id, b.billNo, b.pairs, b.common, b.ordered]), [[bill.id, bill.billNo, 1, 1, 1]])
    // Not for another party's order, nor an order of other articles.
    const [other] = await q<{ id: number }>(sql`SELECT id FROM orders WHERE "orderNumber" = 'ORD-OTHER'`)
    assert.deepEqual(await directBillsForOrder(h.db, Number(other.id)), [])
    const unrelated = await order('ORD-UNREL', 'Test Shop', { retailerId: 'V901', art: 'FL-370' })
    assert.deepEqual(await directBillsForOrder(h.db, unrelated), [])

    const out = await h.db.transaction((tx) => matchOrderToDirectBill(tx, admin, Number(a1.id), bill.id))
    assert.deepEqual([out.orderNumber, out.billNo, out.billOrderNumber, out.shortLines], ['ORD-A1', bill.billNo, bill.orderNumber, 2])
    const [o] = await q<{ status: string; billedOnOrderId: number }>(sql`SELECT status, "billedOnOrderId" FROM orders WHERE id = ${a1.id}`)
    assert.deepEqual([o.status, Number(o.billedOnOrderId)], ['cancelled', bill.id])
    const lines = await q<{ quantityPacked: number }>(sql`SELECT "quantityPacked" FROM order_items WHERE "orderId" = ${a1.id} ORDER BY id`)
    assert.deepEqual(lines.map((l) => Number(l.quantityPacked)), [1, 0])
    // The bill is untouched; it cannot take a second order.
    const [b] = await q<{ status: string; billNo: string }>(sql`SELECT status, "billNo" FROM orders WHERE id = ${bill.id}`)
    assert.deepEqual([b.status, b.billNo], ['billed', bill.billNo])
    const second = await order('ORD-A3', 'Test Shop', { retailerId: 'V901' })
    assert.deepEqual(await directBillsForOrder(h.db, second), [])
    await assert.rejects(h.db.transaction((tx) => matchOrderToDirectBill(tx, admin, second, bill.id)), /cannot be matched/)
    await assert.rejects(h.db.transaction((tx) => matchOrderToDirectBill(tx, admin, Number(a1.id), bill.id)), /cancelled/)
  })

  test('afterwards: never a bill older than 7 days, nor an order placed more than 7 days before the bill', async () => {
    const d = await draftWith('Test Shop', [box6('MC001')])
    const bill = await generateDirectBill(h.db, admin, d, { shopkeeperName: 'Test Shop' }, { pickerId: 'u-admin' })
    const fresh = await order('ORD-A4', 'Test Shop', { retailerId: 'V901' })
    assert.deepEqual((await directBillsForOrder(h.db, fresh)).map((b) => b.id), [bill.id])
    // An order from 8 days before the bill.
    const early = await order('ORD-A5', 'Test Shop', { retailerId: 'V901', daysAgo: 8 })
    assert.deepEqual(await directBillsForOrder(h.db, early), [])
    // The bill made 8 days ago (and the order placed just before it): too old to match.
    await h.db.execute(sql`UPDATE orders SET "billedAt" = now() - interval '8 days' WHERE id = ${bill.id}`)
    await h.db.execute(sql`UPDATE orders SET "orderedAt" = now() - interval '8 days 1 hour' WHERE id = ${fresh}`)
    assert.deepEqual(await directBillsForOrder(h.db, fresh), [])
  })

  test('"Bill on ORD-…" opens the order\'s screen: the scanned boxes move onto the order; other parties refused', async () => {
    const m1 = await order('ORD-M1', 'Test Shop', { retailerId: 'V901' })
    const other = await order('ORD-M2', 'Other Shop', { retailerId: 'V902' })
    const d = await draftWith('Test Shop', [box6('MD001'), box6('MD002')])
    await assert.rejects(moveDraftToOrder(h.db, admin, d, other, 'V901'), /another party/)
    // The order's own draft, opened earlier and left empty, is closed; this one becomes the order's.
    const empty = (await openOrderDraft(h.db, admin, m1)).draftId
    await moveDraftToOrder(h.db, admin, d, m1, 'V901')
    await moveDraftToOrder(h.db, admin, d, m1, 'V901') // a second tap: nothing changes
    assert.equal((await openOrderDraft(h.db, admin, m1)).draftId, d)
    assert.equal((await loadDraft(h.db, d)).scans.length, 2)
    const [e] = await q<{ status: string }>(sql`SELECT status FROM direct_bill_drafts WHERE id = ${empty}`)
    assert.equal(e.status, 'discarded')
    assert.equal((await openOrdersForParty(h.db, 'V901')).find((o) => o.id === m1)?.boxesElsewhere, 2)
    await assert.rejects(moveDraftToOrder(h.db, admin, d, other, 'V902'), /another order/)
    // Billing it bills the order itself.
    const bill = await generateDirectBill(h.db, admin, d, { shopkeeperName: 'Test Shop' }, { pickerId: 'u-admin' })
    assert.deepEqual([bill.id, bill.orderNumber], [m1, 'ORD-M1'])
    await assert.rejects(moveDraftToOrder(h.db, admin, d, m1, 'V901'), /already generated/)
  })
})
