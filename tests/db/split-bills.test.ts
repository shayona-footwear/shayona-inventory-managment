// Split bills (owner, 11–15 Dec 2026; migration 0044; lib/billing/bill-split.ts + split-bill.ts):
// other brands (OD, ALORA …) never go on a Shayona GST bill. A mixed Direct bill is made as a Shayona
// bill (boxes + Relaxo lines) and a Sai bill (other-brand hand lines, no GST, 0 % by default) in one
// save; a Sai bill or walk-in is never split; an unknown brand stops the bill.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { recordBoxScan } from '../../lib/inventory/scan-service'
import { addDraftScan, createDraft, generateDirectBill, openOrderDraft } from '../../lib/billing/bill-stock'
import { openAdminBillEdit, saveAdminBillEdit } from '../../lib/billing/admin-edit-bill'
import { cancelOrderBill } from '../../lib/billing/cancel-bill'
import type { Actor } from '../../lib/db/types'

// Real labels: PUG-N42 White size 6 (MRP 339.50) ×2.
const PUG_A = 'A1PUGN42G-WHWH0006-0726R10MA0-339.50-1010-Z76BA-1006101722'
const PUG_B = 'A1PUGN42G-WHWH0006-0726R10MA0-339.50-1010-LE69Q-1006101721'

describe('split bills (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const admin: Actor = { id: 'u-admin', name: 'Admin' }
  const q = async <T = Record<string, unknown>>(s: ReturnType<typeof sql>) => (await h.db.execute(s)).rows as T[]
  const lines = async (orderId: number) => (await q<{ artNumber: string; qty: number; disc: string; brand: string | null }>(sql`
    SELECT "artNumber", qty, "lineDiscPct" AS disc, brand FROM bill_lines WHERE "orderId" = ${orderId} ORDER BY "artNumber"`))
    .map((r) => [r.artNumber, Number(r.qty), Number(r.disc), r.brand])
  const saleBill = async (orderId: number) => (await q<{ taxType: string; billNo: string; grossPaise: string; discountPct: string; grandTotalPaise: string }>(sql`
    SELECT "taxType", "billNo", "grossPaise", "discountPct", "grandTotalPaise" FROM sale_bills WHERE "orderId" = ${orderId} AND status = 'active'`))[0]
  const party = { shopkeeperName: 'Om Shoes', lineDiscPct: 30 }

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-admin','Admin','a@test.local','admin')`)
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", "taxType") VALUES ('V1', 'Om Shoes', 'intra_state')`)
    const pug = await q<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode",division) VALUES ('PUG-N42','PUGN42G','White','WHWH','Flite PU') RETURNING id`)
    await h.db.execute(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") VALUES (${pug[0].id},'6',1)`)
    // Other brands in the master: OD-1 as plain "Other" (as on the test database), SS-1 a Relaxo article.
    await h.db.execute(sql`INSERT INTO articles ("artName","artCode",color,"colorCode",division) VALUES ('OD-1','OD-1','Black','',  'Other'), ('SS-1','SS0001G','Black','BK','Sparx')`)
    for (const raw of [PUG_A, PUG_B]) assert.equal((await recordBoxScan(h.db, admin, { clientEventId: randomUUID(), rawInput: raw })).status, 'saved')
  })
  after(async () => { await h?.close() })

  test('a mixed GST bill makes a Shayona bill and a linked Sai bill in one save', async () => {
    const d = await createDraft(h.db, admin)
    assert.equal((await addDraftScan(h.db, admin, d, PUG_A, randomUUID())).status, 'added')
    const header = { ...party, manualLines: [
      { artNumber: 'OD-1', mrp: 400, qty: 2, brand: 'OD' }, // other brand, chosen
      { artNumber: 'SS-1', mrp: 500, qty: 1 }, // Relaxo by the master
    ] }
    const bill = await generateDirectBill(h.db, admin, d, header, { pickerId: 'u-admin' })
    assert.equal(bill.taxType, 'intra_state')
    assert.deepEqual(await lines(bill.id), [['PUGN42G', 1, 30, null], ['SS-1', 1, 30, null]])
    assert.ok(bill.sai, 'a Sai bill is made')
    const sai = bill.sai!
    assert.equal(sai.taxType, 'untaxed')
    assert.deepEqual(await lines(sai.id), [['OD-1', 2, 0, 'OD']]) // 0 %: their net price is typed
    const sb = await saleBill(sai.id)
    assert.deepEqual([sb.taxType, Number(sb.grossPaise), Number(sb.discountPct), Number(sb.grandTotalPaise)], ['untaxed', 80000, 0, 80000])
    assert.notEqual(sb.billNo, (await saleBill(bill.id)).billNo)
    const [o] = await q<{ splitFromOrderId: number; status: string; billAs: string; retailerId: string; pickerId: string }>(sql`
      SELECT "splitFromOrderId", status, "billAs", "retailerId", "pickerId" FROM orders WHERE id = ${sai.id}`)
    assert.deepEqual([o.splitFromOrderId, o.status, o.billAs, o.retailerId, o.pickerId], [bill.id, 'billed', 'sai', 'V1', 'u-admin'])
    // Both bills are on the party's ledger; the box stays on the Shayona bill.
    const [{ n }] = await q<{ n: number }>(sql`SELECT count(*)::int AS n FROM party_ledger_entries WHERE "retailerId" = 'V1' AND kind = 'bill'`)
    assert.equal(n, 2)
    const [{ boxes }] = await q<{ boxes: number }>(sql`SELECT count(*)::int AS boxes FROM bill_scans WHERE "orderId" = ${bill.id} AND status = 'active'`)
    assert.equal(boxes, 1)
  })

  test('the brand is remembered: next time OD-1 needs no choice (master only says "Other")', async () => {
    const d = await createDraft(h.db, admin)
    assert.equal((await addDraftScan(h.db, admin, d, PUG_B, randomUUID())).status, 'added')
    const bill = await generateDirectBill(h.db, admin, d, { ...party, manualLines: [{ artNumber: 'OD-1', mrp: 400, qty: 1 }] }, { pickerId: 'u-admin' })
    assert.deepEqual(await lines(bill.sai!.id), [['OD-1', 1, 0, 'OD']])
  })

  test('an article of unknown brand stops the bill until the brand is chosen', async () => {
    const d = await createDraft(h.db, admin)
    const header = { ...party, manualLines: [{ artNumber: 'ZX-9', mrp: 300, qty: 1 }] }
    await assert.rejects(generateDirectBill(h.db, admin, d, header, { pickerId: 'u-admin' }), /Choose the brand of ZX-9/)
    // Every row another brand: one Sai bill, no split, the Sai bill discount as typed.
    const bill = await generateDirectBill(h.db, admin, d, { ...party, manualLines: [{ artNumber: 'ZX-9', mrp: 300, qty: 1, brand: 'paragon', disc: 10 }] },
      { pickerId: 'u-admin', saiRates: { discountPct: 2, cgstPct: 2.5, sgstPct: 2.5, igstPct: 0 } })
    assert.equal(bill.sai, null)
    assert.equal(bill.taxType, 'untaxed')
    assert.deepEqual(await lines(bill.id), [['ZX-9', 1, 10, 'PARAGON']])
    assert.equal(Number((await saleBill(bill.id)).discountPct), 2)
    const [o] = await q<{ billAs: string }>(sql`SELECT "billAs" FROM orders WHERE id = ${bill.id}`)
    assert.equal(o.billAs, 'sai')
  })

  test('a Sai bill is never split; the other-brand row keeps its brand', async () => {
    const d = await createDraft(h.db, admin)
    const bill = await generateDirectBill(h.db, admin, d, { ...party, manualLines: [
      { artNumber: 'SS-1', mrp: 500, qty: 1 }, { artNumber: 'OD-1', mrp: 400, qty: 1, brand: 'OD', disc: 0 },
    ] }, { pickerId: 'u-admin', taxType: 'untaxed' })
    assert.equal(bill.sai, null)
    assert.deepEqual(await lines(bill.id), [['OD-1', 1, 0, 'OD'], ['SS-1', 1, 30, null]])
  })

  test('a ⚡ order with other brands is split too; the Sai bill carries the salesman', async () => {
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-sales','Sales','s@test.local','salesman')`)
    const orderId = Number((await q<{ id: number }>(sql`
      INSERT INTO orders ("orderNumber", "shopkeeperName", status, "retailerId", "salesmanId") VALUES ('ORD-S1', 'Om Shoes', 'pending', 'V1', 'u-sales') RETURNING id`))[0].id)
    const { draftId } = await openOrderDraft(h.db, admin, orderId)
    const bill = await generateDirectBill(h.db, admin, draftId, { ...party, manualLines: [
      { artNumber: 'SS-1', mrp: 500, qty: 2 }, { artNumber: 'OD-1', mrp: 400, qty: 3 },
    ] }, { pickerId: 'u-admin' })
    assert.equal(bill.id, orderId)
    assert.deepEqual(await lines(orderId), [['SS-1', 2, 30, null]])
    const [s] = await q<{ salesmanId: string; splitFromOrderId: number }>(sql`SELECT "salesmanId", "splitFromOrderId" FROM orders WHERE id = ${bill.sai!.id}`)
    assert.deepEqual([s.salesmanId, s.splitFromOrderId], ['u-sales', orderId])
    // Cancelled separately: the Shayona bill stays.
    await h.db.transaction((tx) => cancelOrderBill(tx, admin, bill.sai!.id, 'wrong rate on the Sai bill', true))
    const [m] = await q<{ status: string }>(sql`SELECT status FROM orders WHERE id = ${orderId}`)
    assert.equal(m.status, 'billed')
  })

  test('admin Edit bill: another brand cannot be added onto a Shayona GST bill', async () => {
    const d = await createDraft(h.db, admin)
    const bill = await generateDirectBill(h.db, admin, d, { ...party, manualLines: [{ artNumber: 'SS-1', mrp: 500, qty: 1 }] }, { pickerId: 'u-admin' })
    const r = await openAdminBillEdit(h.db, admin, bill.id)
    await assert.rejects(saveAdminBillEdit(h.db, admin, r.draft.id, { ...party, manualLines: [{ artNumber: 'SS-1', mrp: 500, qty: 1 }, { artNumber: 'OD-1', mrp: 400, qty: 1 }] },
      { retailerId: 'V1', pickerId: 'u-admin', remove: [] }), /OD-1 is another brand/)
  })
})
