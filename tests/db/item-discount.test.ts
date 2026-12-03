// Item-wise discount on Direct Billing (owner, 2 Dec 2026; migration 0023): the bill's line discount
// (default 30 %) plus a row's own %, kept on the draft, on the bill rows, through both edits and on
// goods returned.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { recordBoxScan } from '../../lib/inventory/scan-service'
import { addDraftScan, createDraft, generateDirectBill, loadDraft, saveDraftHeader } from '../../lib/billing/bill-stock'
import { openAdminBillEdit, saveAdminBillEdit } from '../../lib/billing/admin-edit-bill'
import { editBillByScan, loadBillForEdit } from '../../lib/billing/edit-bill'
import { computeBillTotals, lineDiscKey, ratesBp } from '../../lib/billing/bill-totals'
import { checkReturnBox, createCreditNote, creditNoteForPrint } from '../../lib/payments/credit-notes'
import type { Actor } from '../../lib/db/types'

// Real labels: PUG-N42 White size 6 (MRP 339.50) ×2; SF2115G Black-White size 8 (MRP 499.50).
const PUG_A = 'A1PUGN42G-WHWH0006-0726R10MA0-339.50-1010-Z76BA-1006101722'
const PUG_B = 'A1PUGN42G-WHWH0006-0726R10MA0-339.50-1010-LE69Q-1006101721'
const SF_A = 'A1SF2115G-BKWH0008-0726C05CA0-499.50-1203-UXC52-9923065311'

describe('item-wise discount (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  let orderId = 0
  const admin: Actor = { id: 'u-admin', name: 'Admin' }
  const rates = { discountPct: 4.75, cgstPct: 2.5, sgstPct: 2.5, igstPct: 0 }
  const q = async <T = Record<string, unknown>>(s: ReturnType<typeof sql>) => (await h.db.execute(s)).rows as T[]
  const rows = async () => (await q<{ artNumber: string; qty: number; disc: string }>(sql`
    SELECT "artNumber", qty, "lineDiscPct" AS disc FROM bill_lines WHERE "orderId" = ${orderId} ORDER BY "artNumber"`)).map((r) => [r.artNumber, Number(r.qty), Number(r.disc)])
  const gross = async () => Number((await q<{ g: string }>(sql`SELECT "grossPaise" AS g FROM sale_bills WHERE "orderId" = ${orderId} AND status = 'active'`))[0].g)
  const PUG = lineDiscKey('PUGN42G', 339.5)
  const SF = lineDiscKey('SF2115G', 499.5)

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-admin','Admin','a@test.local','admin')`)
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", "taxType") VALUES ('V1', 'Om Shoes', 'intra_state')`)
    const pug = await q<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode") VALUES ('PUG-N42','PUGN42G','White','WHWH') RETURNING id`)
    await h.db.execute(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") VALUES (${pug[0].id},'6',1)`)
    const sf = await q<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode") VALUES ('SF-2115','SF2115G','Black White','BKWH') RETURNING id`)
    await h.db.execute(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") VALUES (${sf[0].id},'8',1)`)
    for (const raw of [PUG_A, PUG_B, SF_A]) assert.equal((await recordBoxScan(h.db, admin, { clientEventId: randomUUID(), rawInput: raw })).status, 'saved')
  })
  after(async () => { await h?.close() })

  test('draft keeps only the rows that differ; the bill rows and totals use each row\'s %', async () => {
    const d = await createDraft(h.db, admin)
    for (const raw of [PUG_A, PUG_B]) assert.equal((await addDraftScan(h.db, admin, d, raw, randomUUID())).status, 'added')
    // PUG at 25 %; SF (by hand) at the bill's 30 % (dropped); junk ignored.
    await saveDraftHeader(h.db, d, { shopkeeperName: 'Om Shoes', lineDiscPct: 30, lineDiscounts: { [PUG]: 25, [SF]: 30, nonsense: 5 },
      manualLines: [{ artNumber: 'SF2115G', mrp: 499.5, qty: 1 }] })
    assert.deepEqual((await loadDraft(h.db, d)).lineDiscounts, { [PUG]: 25 })
    const bill = await generateDirectBill(h.db, admin, d, { shopkeeperName: 'Om Shoes', lineDiscPct: 30, lineDiscounts: { [PUG]: 25 },
      manualLines: [{ artNumber: 'SF2115G', mrp: 499.5, qty: 1 }] }, { pickerId: 'u-admin', rates })
    orderId = bill.id
    assert.deepEqual(await rows(), [['PUGN42G', 2, 25], ['SF2115G', 1, 30]])
    const want = computeBillTotals([{ mrp: 339.5, qty: 2, disc: 25 }, { mrp: 499.5, qty: 1 }], 30, 'intra_state', ratesBp(rates))
    assert.equal(bill.totals.grandTotalPaise, want.grandTotalPaise)
    assert.equal(await gross(), (25500 * 2) + 35000) // 339.50 −25 % = 255; 499.50 −30 % = 350
  })

  test('admin edit: the row discounts come back on the screen and can be changed', async () => {
    const r = await openAdminBillEdit(h.db, admin, orderId)
    assert.deepEqual([r.bill.lineDiscPct, r.draft.lineDiscounts], [30, { [PUG]: 25 }])
    // SF now at 20 %, PUG back to the bill's %.
    await saveAdminBillEdit(h.db, admin, r.draft.id, { shopkeeperName: 'Om Shoes', lineDiscPct: 30, lineDiscounts: { [SF]: 20 },
      manualLines: [{ artNumber: 'SF2115G', mrp: 499.5, qty: 1 }] }, { retailerId: 'V1', pickerId: 'u-admin', rates, remove: [] })
    assert.deepEqual(await rows(), [['PUGN42G', 2, 30], ['SF2115G', 1, 20]])
    assert.equal(await gross(), (23800 * 2) + 40000)
  })

  test('scan edit keeps each row\'s %; a new row gets the bill\'s', async () => {
    assert.deepEqual((await loadBillForEdit(h.db, orderId))!.lines.map((l) => [l.artNumber, l.disc]).sort(), [['PUGN42G', 30], ['SF2115G', 20]])
    const one = (await q<{ dedupeKey: string }>(sql`SELECT "dedupeKey" FROM bill_scans WHERE "orderId" = ${orderId} AND status = 'active' ORDER BY id LIMIT 1`))[0]
    await editBillByScan(h.db, admin, orderId, { add: [], remove: [one.dedupeKey] })
    assert.deepEqual(await rows(), [['PUGN42G', 1, 30], ['SF2115G', 1, 20]])
  })

  test('goods returned are credited at the % they were sold at, and print at it', async () => {
    const sb = Number((await q<{ id: string }>(sql`SELECT id FROM sale_bills WHERE "orderId" = ${orderId} AND status = 'active'`))[0].id)
    // Put SF on the bill as a box so it can come back: SF at 20 % stays on its row.
    const r = await openAdminBillEdit(h.db, admin, orderId)
    assert.equal((await addDraftScan(h.db, admin, r.draft.id, SF_A, randomUUID())).status, 'added')
    await saveAdminBillEdit(h.db, admin, r.draft.id, { shopkeeperName: 'Om Shoes', lineDiscPct: 30, lineDiscounts: { [SF]: 20 }, manualLines: [] },
      { retailerId: 'V1', pickerId: 'u-admin', rates, remove: [] })
    assert.deepEqual(await rows(), [['PUGN42G', 1, 30], ['SF2115G', 1, 20]])
    const newSb = Number((await q<{ id: string }>(sql`SELECT id FROM sale_bills WHERE "orderId" = ${orderId} AND status = 'active'`))[0].id)
    assert.notEqual(newSb, sb)
    assert.equal((await checkReturnBox(h.db, newSb, SF_A)).disc, 20)
    const n = await h.db.transaction((tx) => createCreditNote(tx, admin, { clientId: randomUUID(), noteDate: '2026-12-02', reason: 'returned', retailerId: 'V1', kind: 'return', saleBillId: newSb, boxes: [SF_A] }))
    assert.equal(n.totals.grossPaise, 40000) // 499.50 −20 % = 400, not 350
    const p = await creditNoteForPrint(h.db, n.creditNoteId)
    assert.deepEqual(p!.lines.map((l) => [l.artNumber, l.disc]), [['SF2115G', 20]])
  })
})
