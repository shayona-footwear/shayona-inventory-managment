// Admin Edit bill on the Direct Billing screen (owner, 1 Dec 2026). lib/billing/admin-edit-bill.ts.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { recordBoxScan } from '../../lib/inventory/scan-service'
import { addDraftScan, createDraft, discardDraft, generateDirectBill } from '../../lib/billing/bill-stock'
import { discardOpenOrderDrafts, openAdminBillEdit, saveAdminBillEdit } from '../../lib/billing/admin-edit-bill'
import { computeBillTotals, ratesBp } from '../../lib/billing/bill-totals'
import type { Actor } from '../../lib/db/types'

// Real labels: PUG-N42 White size 6; SF2115G Black-White size 8 (the "C05" plant code).
const PUG = 'A1PUGN42G-WHWH0006-0726R10MA0-339.50-1010-Z76BA-1006101722'
const SF_A = 'A1SF2115G-BKWH0008-0726C05CA0-499.50-1203-UXC52-9923065311'
const SF_B = 'A1SF2115G-BKWH0008-0726C05CA0-499.50-1203-A4M9A-9922574200'

describe('admin edit bill on the Direct Billing screen (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  let skuPug = 0
  let skuSf8 = 0
  let orderId = 0
  let credit = 0
  let billNo = ''
  let billDate = ''
  const admin: Actor = { id: 'u-admin', name: 'Admin' }
  const rates = { discountPct: 3, cgstPct: 2.5, sgstPct: 2.5, igstPct: 0 }
  const q = async <T = Record<string, unknown>>(s: ReturnType<typeof sql>) => (await h.db.execute(s)).rows as T[]
  const num = async (s: ReturnType<typeof sql>) => Number(Object.values((await q(s))[0] ?? { x: 0 })[0])
  const scanned = (sku: number) => num(sql`SELECT coalesce(sum(quantity), 0) FROM stock_balances WHERE "skuId" = ${sku} AND provenance = 'scanned'`)
  const active = async () => (await q<{ id: string; billNo: string; billDate: string; retailerId: string | null; grandTotalPaise: string }>(sql`
    SELECT id, "billNo", "billDate"::text AS "billDate", "retailerId", "grandTotalPaise" FROM sale_bills WHERE "orderId" = ${orderId} AND status = 'active'`))[0]
  const lines = async () => (await q<{ artNumber: string; qty: number }>(sql`SELECT "artNumber", qty FROM bill_lines WHERE "orderId" = ${orderId} ORDER BY id`)).map((l) => [l.artNumber, Number(l.qty)])
  const creditOpen = () => num(sql`SELECT coalesce((SELECT "openPaise" FROM party_open_items WHERE id = ${credit}), 0)`)
  const healthy = async () => {
    assert.equal(await num(sql`SELECT count(*) FROM party_balance_mismatches`), 0)
    assert.equal(await num(sql`SELECT count(*) FROM party_open_item_mismatches`), 0)
    assert.equal(await num(sql`SELECT count(*) FROM stock_balance_mismatches`), 0)
  }

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-admin','Admin','a@test.local','admin')`)
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", "taxType") VALUES ('V1', 'Om Shoes', 'intra_state'), ('V2', 'Ram Footwear', 'intra_state')`)
    const pug = await q<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode") VALUES ('PUG-N42','PUGN42G','White','WHWH') RETURNING id`)
    skuPug = Number((await q<{ id: number }>(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") VALUES (${pug[0].id},'6',1) RETURNING id`))[0].id)
    const sf = await q<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode",division) VALUES ('SF-2115','SF2115G','Black White','BKWH','Sparx') RETURNING id`)
    skuSf8 = Number((await q<{ id: number }>(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") VALUES (${sf[0].id},'8',1) RETURNING id`))[0].id)
    for (const raw of [PUG, SF_A, SF_B]) assert.equal((await recordBoxScan(h.db, admin, { clientEventId: randomUUID(), rawInput: raw })).status, 'saved')

    // Direct bill: PUG scanned, 2 pairs of SF2115G added by hand (size 8, BKWH).
    const draftId = await createDraft(h.db, admin, {})
    assert.equal((await addDraftScan(h.db, admin, draftId, PUG, randomUUID())).status, 'added')
    const bill = await generateDirectBill(h.db, admin, draftId,
      { shopkeeperName: 'Om Shoes', lineDiscPct: 30, manualLines: [{ artNumber: 'SF2115G', mrp: 499.5, qty: 2, size: '8', colour: 'BKWH' }] },
      { pickerId: 'u-admin', rates })
    orderId = bill.id
    billNo = bill.billNo
    assert.deepEqual(await lines(), [['PUGN42G', 1], ['SF2115G', 2]])
    // The party paid the whole bill.
    const b = await active()
    credit = Number((await q<{ id: string }>(sql`INSERT INTO party_ledger_entries ("retailerId", kind, "amountPaise", "entryDate", reason, "idempotencyKey")
      VALUES ('V1', 'adjustment', ${-Number(b.grandTotalPaise)}, '2026-11-30', 'paid', 'test:paid') RETURNING id`))[0].id)
    await h.db.execute(sql`INSERT INTO party_allocations ("retailerId", "debitEntryId", "creditEntryId", "amountPaise", method)
      SELECT 'V1', e.id, ${credit}, ${Number(b.grandTotalPaise)}, 'manual' FROM party_ledger_entries e WHERE e."saleBillId" = ${b.id} AND e.kind = 'bill'`)
    billDate = b.billDate
    assert.deepEqual([await scanned(skuPug), await scanned(skuSf8)], [0, 2])
  })
  after(async () => { await h?.close() })

  test('open: the bill, its box, the hand pairs with their size and colour; opening again carries on the same edit', async () => {
    const r = await openAdminBillEdit(h.db, admin, orderId)
    assert.equal(r.resumed, false)
    assert.deepEqual(r.onBill.map((b) => [b.articleCode, b.inStock]), [['PUGN42G', true]])
    assert.deepEqual(r.draft.manualLines, [{ artNumber: 'SF2115G', mrp: 499.5, qty: 2, size: '8', colour: 'BKWH' }])
    assert.deepEqual([r.bill.billNo, r.bill.retailerId, r.bill.taxType, r.bill.rates, r.bill.pickerId], [billNo, 'V1', 'intra_state', rates, 'u-admin'])
    const again = await openAdminBillEdit(h.db, admin, orderId)
    assert.deepEqual([again.resumed, again.draft.id], [true, r.draft.id])
  })

  test('hand pairs replaced by scanned boxes: out of stock, one line, same number and date, payment stays on the bill', async () => {
    const { draft } = await openAdminBillEdit(h.db, admin, orderId)
    for (const raw of [SF_A, SF_B]) assert.equal((await addDraftScan(h.db, admin, draft.id, raw, randomUUID())).status, 'added')
    const before = await active()
    const r = await saveAdminBillEdit(h.db, admin, draft.id, { shopkeeperName: 'Om Shoes', lineDiscPct: 30, manualLines: [] },
      { retailerId: 'V1', pickerId: 'u-admin', rates, remove: [] })
    assert.deepEqual([r.added, r.removed, r.partyChanged, r.billNo, r.stock.scanned], [2, 0, false, billNo, 2])
    assert.deepEqual(await lines(), [['PUGN42G', 1], ['SF2115G', 2]])
    const now = await active()
    assert.deepEqual([now.billNo, now.billDate, now.grandTotalPaise], [billNo, billDate, before.grandTotalPaise], 'same amount: 2 pairs either way')
    assert.equal(await scanned(skuSf8), 0)
    assert.equal(await creditOpen(), 0, 'payment set against the edited bill again')
    assert.equal(await num(sql`SELECT count(*) FROM bill_scans WHERE "orderId" = ${orderId} AND status = 'active' AND "postedAt" IS NOT NULL`), 3)
    assert.equal(await num(sql`SELECT count(*) FROM direct_bill_drafts WHERE id = ${draft.id} AND status = 'billed'`), 1)
    assert.equal(await num(sql`SELECT count(*) FROM audit_events WHERE action = 'bill.edited' AND "entityId" = ${String(orderId)}`), 1)
    await healthy()
  })

  test('box off, discount changed and the bill moved to another party: stock back, old payment becomes advance', async () => {
    const { draft, onBill } = await openAdminBillEdit(h.db, admin, orderId)
    assert.equal(onBill.length, 3)
    assert.deepEqual(draft.manualLines, [], 'no hand pairs any more')
    const paid = -Number((await q<{ a: string }>(sql`SELECT "amountPaise" AS a FROM party_ledger_entries WHERE id = ${credit}`))[0].a)
    const r = await saveAdminBillEdit(h.db, admin, draft.id, { shopkeeperName: 'Ram Footwear', lineDiscPct: 25, manualLines: [] },
      { retailerId: 'V2', pickerId: 'u-admin', rates, remove: [PUG] })
    const want = computeBillTotals([{ mrp: 499.5, qty: 2 }], 25, 'intra_state', ratesBp(rates))
    assert.deepEqual([r.removed, r.partyChanged, r.retailerId, r.shopkeeperName, r.totals.grandTotalPaise], [1, true, 'V2', 'Ram Footwear', want.grandTotalPaise])
    assert.deepEqual(await lines(), [['SF2115G', 2]])
    assert.equal(await scanned(skuPug), 1, 'box back in stock')
    const now = await active()
    assert.deepEqual([now.retailerId, now.billNo, now.billDate], ['V2', billNo, billDate])
    assert.equal(await num(sql`SELECT count(*) FROM orders WHERE id = ${orderId} AND "retailerId" = 'V2' AND "shopkeeperName" = 'Ram Footwear'`), 1)
    assert.equal(await creditOpen(), paid, 'Om Shoes: the whole payment is advance again')
    assert.equal(await num(sql`SELECT "balancePaise" FROM party_balances WHERE "retailerId" = 'V2'`), want.grandTotalPaise)
    await healthy()
  })

  test('bill no. typed on the edit: must be free (also on cancelled bills) and fit the series; ledger and counter follow', async () => {
    // Another bill (hand pairs only) holds a number.
    const d2 = await createDraft(h.db, admin, {})
    const other = await generateDirectBill(h.db, admin, d2, { shopkeeperName: 'Om Shoes', lineDiscPct: 30, manualLines: [{ artNumber: 'SF2115G', mrp: 499.5, qty: 1 }] },
      { pickerId: 'u-admin', rates })
    const header = { shopkeeperName: 'Ram Footwear', lineDiscPct: 25, manualLines: [] }
    const input = { retailerId: 'V2', pickerId: 'u-admin', rates, remove: [] }
    const { draft } = await openAdminBillEdit(h.db, admin, orderId)
    await assert.rejects(saveAdminBillEdit(h.db, admin, draft.id, header, { ...input, billNo: other.billNo }), /already used by another bill/)
    await assert.rejects(saveAdminBillEdit(h.db, admin, draft.id, header, { ...input, billNo: 'E5' }), /does not fit/)
    await assert.rejects(saveAdminBillEdit(h.db, admin, draft.id, header, { ...input, billNo: ' ' }), /Type the bill no/)
    assert.equal((await active()).billNo, billNo, 'nothing saved')

    const r = await saveAdminBillEdit(h.db, admin, draft.id, header, { ...input, billNo: '0500' })
    assert.equal(r.billNo, '500')
    const now = await active()
    assert.deepEqual([now.billNo, now.billDate], ['500', billDate])
    assert.equal(await num(sql`SELECT count(*) FROM orders WHERE id = ${orderId} AND "billNo" = '500'`), 1)
    assert.equal(await num(sql`SELECT count(*) FROM sale_bills WHERE "orderId" = ${orderId} AND status = 'cancelled' AND "billNo" = ${billNo}`) > 0, true, 'old number stays on its cancelled row')
    assert.equal(await num(sql`SELECT count(*) FROM party_ledger_entries WHERE "saleBillId" = ${now.id} AND kind = 'bill' AND "refNo" = '500'`), 1)
    assert.equal(await num(sql`SELECT next FROM document_sequences WHERE name = 'sale_bill'`), 501, 'next bill never takes 500')
    assert.match(String((await q<{ reason: string }>(sql`SELECT reason FROM audit_events WHERE action = 'bill.edited' AND "entityId" = ${String(orderId)} ORDER BY id DESC LIMIT 1`))[0].reason), new RegExp(`bill no\\. ${billNo} → 0500`))

    // The old number, now only on a cancelled row of this order, is not free for the other bill.
    const e2 = await openAdminBillEdit(h.db, admin, other.id)
    await assert.rejects(saveAdminBillEdit(h.db, admin, e2.draft.id, { shopkeeperName: 'Om Shoes', lineDiscPct: 30, manualLines: [{ artNumber: 'SF2115G', mrp: 499.5, qty: 1 }] },
      { retailerId: 'V1', pickerId: 'u-admin', rates, remove: [], billNo }), /already used by another bill/)
    await discardDraft(h.db, admin, e2.draft.id)
    // A lower free number is allowed and leaves the counter alone.
    const e3 = await openAdminBillEdit(h.db, admin, orderId)
    assert.equal((await saveAdminBillEdit(h.db, admin, e3.draft.id, header, { ...input, billNo: '300' })).billNo, '300')
    assert.equal(await num(sql`SELECT next FROM document_sequences WHERE name = 'sale_bill'`), 501)
    billNo = '300'
    await healthy()
  })

  test('discard: boxes scanned in the edit are freed and the bill is unchanged; cancel / dispatch clean up an open edit', async () => {
    const before = await active()
    const { draft } = await openAdminBillEdit(h.db, admin, orderId)
    assert.equal((await addDraftScan(h.db, admin, draft.id, PUG, randomUUID())).status, 'added')
    await discardDraft(h.db, admin, draft.id)
    assert.equal(await num(sql`SELECT count(*) FROM bill_scans WHERE "draftId" = ${draft.id} AND status = 'active'`), 0)
    assert.deepEqual(await active(), before)
    assert.deepEqual(await lines(), [['SF2115G', 2]])

    // An edit left open when the bill is dispatched: its boxes are freed.
    const open = await openAdminBillEdit(h.db, admin, orderId)
    assert.equal(open.resumed, false)
    assert.equal((await addDraftScan(h.db, admin, open.draft.id, PUG, randomUUID())).status, 'added')
    await h.db.execute(sql`UPDATE orders SET status = 'dispatched' WHERE id = ${orderId}`)
    await discardOpenOrderDrafts(h.db, orderId, 'bill dispatched')
    assert.equal(await num(sql`SELECT count(*) FROM bill_scans WHERE "draftId" = ${open.draft.id} AND status = 'active'`), 0)
    assert.equal(await num(sql`SELECT count(*) FROM direct_bill_drafts WHERE id = ${open.draft.id} AND status = 'discarded'`), 1)
    await assert.rejects(openAdminBillEdit(h.db, admin, orderId), /not yet dispatched/)
    await healthy()
  })
})
