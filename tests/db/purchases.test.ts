import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { recordBoxScan, voidScanEvent } from '../../lib/inventory/scan-service'
import { addDraftScan, createDraft, generateDirectBill } from '../../lib/billing/bill-stock'
import { listMovements, listStock } from '../../lib/inventory/stock-queries'
import { billDetail, cancelBill, expectedStock, listBills, purchaseSummary, receiveCarton, saveBill, setLineAssortment, voidCartonReceipt } from '../../lib/purchases/store'
// Rule under test: a carton adds stock only when received; otherwise it is checked against the bill only.
import type { ParsedBill } from '../../lib/purchases/relaxo-bill'
import type { Actor } from '../../lib/db/types'

// Compact carton labels: article(7) colour(4) from(2) to(2) pack, MRP, DDMMYYYY, 4-digit code, serial.
const carton = (art: string, col: string, range: string, serial: string, mrp = '339.50') => `${art}${col}${range}A${mrp}010920261010${serial}`
const BOX_7 = 'A1PUG105G-BRBR0007-0726R10MA0-339.50-1010-Z76BB-1006101799'
const BOX_8 = 'A1PUG105G-BRBR0008-0726R10MA0-339.50-1010-Z76BC-1006101798'

const bill: ParsedBill = {
  docType: 'proforma', supplier: 'Relaxo Footwears Limited', refNo: '0520999999/1062', invoiceNo: 'RV0000000009', billDate: '2026-09-01',
  soNo: null, soDate: null, poNo: null, customerCode: null, totalCartons: 3, totalPairs: 84, grossAmount: 25000,
  lines: [
    { lineNo: 1, hsn: '64029990', articleCode: 'PUG105G', colourCode: 'BRBR', sizeFrom: '6', sizeTo: '10', packLetter: 'A', description: 'PUG 105 GENTS', cartons: 2, pairsPerCarton: 30, pairs: 60, mrp: 339.5, rate: 226.35, amount: 13581 },
    { lineNo: 2, hsn: '64029990', articleCode: 'PUG999G', colourCode: 'BKBK', sizeFrom: '6', sizeTo: '8', packLetter: 'A', description: 'PUG 999 GENTS', cartons: 1, pairsPerCarton: 24, pairs: 24, mrp: 299.5, rate: 199.65, amount: 4791.6 },
  ],
}

describe('purchases: expected stock, carton receiving (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const wh: Actor = { id: 'u-wh', name: 'Warehouse' }
  const admin: Actor = { id: 'u-admin', name: 'Admin' }
  let billId = 0
  const sku: Record<string, number> = {}
  const bal = async (size: string, provenance: string) => Number((await h.db.execute<{ q: number }>(sql`SELECT coalesce(sum(quantity),0)::int q FROM stock_balances WHERE "skuId" = ${sku[size]} AND provenance = ${provenance}`)).rows[0].q)
  const receive = (raw: string, billFilter?: number) => receiveCarton(h.db, wh, { rawInput: raw, clientEventId: randomUUID(), billId: billFilter ?? null })
  // Owner, 22 Nov 2026: a multi-size carton first asks to confirm its assortment; then the same call
  // with the answer receives it. `answer` defaults to "confirm the proposal".
  const receiveConfirmed = async (raw: string, answer?: Parameters<typeof receiveCarton>[2]['answer']) => {
    const clientEventId = randomUUID()
    const ask = await receiveCarton(h.db, wh, { rawInput: raw, clientEventId })
    if (ask.status !== 'confirm') return ask
    return receiveCarton(h.db, wh, { rawInput: raw, clientEventId, answer: answer ?? { assortmentId: ask.proposal?.id ?? null } })
  }
  const mismatches = async () => Number((await h.db.execute<{ n: number }>(sql`SELECT count(*)::int n FROM stock_balance_mismatches`)).rows[0].n)

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName") VALUES ('V901', 'Shop')`) // billing needs a master retailer
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-wh','Warehouse','w@test.local','warehouse'), ('u-admin','Admin','a@test.local','admin')`)
    const a = await h.db.execute<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode") VALUES ('PUG-105','PUG105G','Brown','BRBR') RETURNING id`)
    const s = await h.db.execute<{ id: number; sizeLabel: string }>(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder")
      SELECT ${a.rows[0].id}, x::text, x FROM generate_series(6, 10) x RETURNING id, "sizeLabel"`)
    for (const r of s.rows) sku[r.sizeLabel] = Number(r.id)
    await h.db.execute(sql`INSERT INTO carton_assortments (division, segment, packing, code, sizes) VALUES
      ('Flite PU', 'Gents', 30, '610', '[{"size":"6","pairs":6},{"size":"7","pairs":6},{"size":"8","pairs":6},{"size":"9","pairs":6},{"size":"10","pairs":6}]')`)
  })
  after(async () => { await h?.close() })

  test('a bill becomes expected stock; the single fitting assortment is chosen; duplicates are skipped', async () => {
    const r = await saveBill(h.db, admin, bill, { name: '0520999999.PDF', sha256: 'a'.repeat(64) }, 'Flite PU')
    assert.equal(r.status, 'saved')
    if (r.status !== 'saved') return
    billId = r.id
    assert.equal(r.assortmentsFound, 1)
    assert.equal((await saveBill(h.db, admin, bill, { name: 'copy.pdf', sha256: 'b'.repeat(64) }, 'Flite PU')).status, 'duplicate')
    const [b] = await listBills(h.db)
    assert.deepEqual([b.status, b.expectedOn, b.totalCartons, b.receivedCartons], ['expected', '2026-09-06', 3, 0])
    assert.equal(b.overdue, true) // 6 Sep 2026 is before today
    assert.deepEqual(b.articles, { codes: ['PUG105G', 'PUG999G'], count: 2 }) // in line order, each code once
    const exp = await expectedStock(h.db)
    assert.deepEqual(exp.map((e) => [e.articleCode, e.cartons, e.pairs, e.articleName]), [['PUG105G', 2, 60, 'PUG-105'], ['PUG999G', 1, 24, null]])
  })

  test('receiving: matched carton → +assortment pairs as carton stock; duplicate, box label and unknown cartons handled', async () => {
    // First scan only asks: the proposed assortment, nothing saved yet.
    const id1 = randomUUID()
    const ask = await receiveCarton(h.db, wh, { rawInput: carton('PUG105G', 'BRBR', '0610', '1000000001'), clientEventId: id1 })
    assert.ok(ask.status === 'confirm' && ask.proposal && ask.options.length === 1 && ask.pairsPerCarton === 30, JSON.stringify(ask))
    assert.deepEqual(ask.status === 'confirm' && ask.sizes, ['6', '7', '8', '9', '10'])
    assert.equal(await bal('6', 'carton'), 0)
    const empty = await receiveCarton(h.db, wh, { rawInput: carton('PUG105G', 'BRBR', '0610', '1000000001'), clientEventId: id1, answer: {} })
    assert.ok(empty.status === 'rejected' && /pairs in each size/.test(empty.message))
    const r1 = await receiveCarton(h.db, wh, { rawInput: carton('PUG105G', 'BRBR', '0610', '1000000001'), clientEventId: id1, answer: { assortmentId: ask.status === 'confirm' ? ask.proposal!.id : 0 } })
    assert.equal(r1.status, 'received')
    assert.ok(r1.status === 'received' && r1.match === 'matched' && r1.posted && r1.postedPairs === 30 && r1.lineReceived === 1)
    assert.deepEqual(await Promise.all(['6', '7', '10'].map((s) => bal(s, 'carton'))), [6, 6, 6])
    // Movements show the carton's MFG (label date 01092026) and its bill.
    const mv = (await listMovements(h.db, { kind: 'received' })).rows
    assert.ok(mv.length >= 5 && mv.every((m) => m.made === '2026-09-01' && m.billRef === 'RV0000000009' && m.movementType === 'receipt'), JSON.stringify(mv[0]))
    // Stock → Made: the sealed carton's pairs count by the carton date (Sep 2026), per size.
    const sep = await listStock(h.db, { madeFrom: '2026-09', madeTo: '2026-09' })
    assert.equal(sep.madeTotal, 30)
    assert.deepEqual(sep.rows.map((r) => [r.artCode, r.made]), [['PUG105G', 30]])
    assert.equal((await listStock(h.db, { madeTo: '2026-08' })).total, 0)
    assert.equal((await receive(carton('PUG105G', 'BRBR', '0610', '1000000001'))).status, 'duplicate')
    assert.equal((await receive(BOX_7)).status, 'rejected')
    const unknown = await receive(carton('PUG105G', 'TNTN', '0610', '1000000002'))
    assert.ok(unknown.status === 'received' && unknown.match === 'unexpected')
    // Line 2: no assortment in the master → the receiver types it (saved to the master); the article
    // is not in the master, so the carton is checked only (stock comes from its boxes).
    const raw2 = carton('PUG999G', 'BKBK', '0608', '1000000003', '299.50')
    const ask2 = await receive(raw2)
    assert.ok(ask2.status === 'confirm' && ask2.proposal === null && ask2.options.length === 0)
    const r2 = await receiveConfirmed(raw2, { newAssortment: { segment: 'Gents', sizes: [{ size: '6', pairs: 8 }, { size: '7', pairs: 8 }, { size: '8', pairs: 8 }] } })
    assert.ok(r2.status === 'received' && r2.match === 'matched' && !r2.posted && /master/.test(r2.pendingReason ?? ''), JSON.stringify(r2))
    const saved = await h.db.execute<{ n: number }>(sql`SELECT count(*)::int n FROM carton_assortments WHERE active AND division = 'Flite PU' AND packing = 24 AND code = '608' AND "onlyFor" = ''`)
    assert.equal(saved.rows[0].n, 1)
    const sum = await purchaseSummary(h.db)
    assert.deepEqual([sum.unexpectedCartons, sum.cartonsCheckedOnly, sum.cartonsExpected], [1, 1, 1])
    // Line 1 second carton, then a third one is more than the bill lists → unexpected.
    assert.ok((await receiveConfirmed(carton('PUG105G', 'BRBR', '0610', '1000000004'))).status === 'received')
    const over = await receive(carton('PUG105G', 'BRBR', '0610', '1000000005'))
    assert.ok(over.status === 'received' && over.match === 'unexpected')
    const d = await billDetail(h.db, billId)
    assert.equal(d!.bill.status, 'received')
    assert.deepEqual(d!.lines.map((l) => [l.receivedCartons, l.postedCartons]), [[2, 2], [1, 0]])
    assert.equal((await expectedStock(h.db)).length, 0)
    await assert.rejects(cancelBill(h.db, admin, billId, 'not coming'), /already received/)
    assert.equal(await mismatches(), 0)
  })

  test('a single-size carton adds its pairs without any assortment', async () => {
    const single: ParsedBill = { ...bill, refNo: '0520999998/1062', invoiceNo: 'RV0000000010', totalCartons: 1, totalPairs: 24,
      lines: [{ ...bill.lines[0], lineNo: 1, sizeFrom: '9', sizeTo: '9', cartons: 1, pairsPerCarton: 24, pairs: 24 }] }
    const s = await saveBill(h.db, admin, single, { name: 'single.pdf', sha256: 'c'.repeat(64) }, 'Flite PU')
    assert.ok(s.status === 'saved' && s.assortmentsFound === 0)
    const before9 = await bal('9', 'carton')
    const r = await receive(carton('PUG105G', 'BRBR', '0009', '1000000009'))
    assert.ok(r.status === 'received' && r.match === 'matched' && r.posted && r.postedPairs === 24, JSON.stringify(r))
    assert.equal(await bal('9', 'carton'), before9 + 24)
  })

  // Owner, 9 Dec 2026: the app cannot tell a box from an opened carton from a loose shelf box, so a box
  // scan never takes a pair off carton stock (it used to whenever carton stock of that size existed).
  test('a box scan adds a pair and leaves carton stock alone; undo takes the pair back out', async () => {
    const before7 = await bal('7', 'carton')
    const r = await recordBoxScan(h.db, wh, { clientEventId: randomUUID(), rawInput: BOX_7 })
    assert.equal(r.status, 'saved')
    assert.deepEqual([await bal('7', 'carton'), await bal('7', 'scanned')], [before7, 1])
    const moves = (await h.db.execute<{ t: string }>(sql`SELECT "movementType" t FROM stock_movements WHERE "sourceType" = 'scan_event' AND "sourceId" = ${String(r.status === 'saved' ? r.event.id : 0)}`)).rows
    assert.deepEqual(moves.map((m) => m.t), ['stocktake_scan'])
    // Made: the box counts by its own month (Jul 2026); its carton (Sep 2026) keeps all its pairs.
    const size7 = async (madeFrom: string, madeTo?: string) => (await listStock(h.db, { madeFrom, madeTo, code: 'PUG105G' })).rows
      .flatMap((v) => v.sizes).filter((s) => s.size === '7').reduce((n, s) => n + (s.made ?? 0), 0)
    assert.deepEqual([await size7('2026-07', '2026-07'), await size7('2026-09', '2026-09'), await size7('2000-01')], [1, before7, before7 + 1])
    if (r.status === 'saved') await voidScanEvent(h.db, admin, { eventId: r.event.id, reason: 'test undo', canVoidAny: true })
    assert.deepEqual([await bal('7', 'carton'), await bal('7', 'scanned')], [before7, 0])
    assert.equal(await mismatches(), 0)
  })

  test('billing a box with carton stock takes it from carton stock', async () => {
    const before8 = await bal('8', 'carton')
    const draft = await createDraft(h.db, admin)
    assert.equal((await addDraftScan(h.db, admin, draft, BOX_8, randomUUID())).status, 'added')
    const out = await generateDirectBill(h.db, admin, draft, { shopkeeperName: 'Shop' }, { pickerId: 'u-admin' })
    assert.deepEqual(out.stock, { scanned: 0, carton: 1, unscanned: 0, unscanned_dispatch: 0 })
    assert.equal(await bal('8', 'carton'), before8 - 1)
  })

  test('choosing an assortment later never posts cartons already received (their boxes may be scanned); undoing a carton reverses its stock', async () => {
    const lineId = Number((await h.db.execute<{ id: number }>(sql`SELECT id FROM purchase_bill_lines WHERE "billId" = ${billId} AND "lineNo" = 2`)).rows[0].id)
    // The assortment the receiver typed for line 2's carton (test above).
    const asg = await h.db.execute<{ id: number }>(sql`SELECT id FROM carton_assortments WHERE active AND division = 'Flite PU' AND packing = 24 AND code = '608'`)
    await assert.rejects(setLineAssortment(h.db, admin, lineId, 999999), /does not fit/)
    await setLineAssortment(h.db, admin, lineId, Number(asg.rows[0].id))
    const r2 = (await h.db.execute<{ postedAt: string | null }>(sql`SELECT "postedAt" FROM carton_receipts WHERE "billLineId" = ${lineId}`)).rows
    assert.deepEqual(r2.map((x) => x.postedAt), [null]) // still checked-only
    // Undo the first carton of line 1: 6 pairs per size go back out of carton stock.
    const first = Number((await h.db.execute<{ id: number }>(sql`SELECT id FROM carton_receipts WHERE "billId" = ${billId} AND "articleCode" = 'PUG105G' AND status = 'active' ORDER BY id LIMIT 1`)).rows[0].id)
    const c6 = await bal('6', 'carton')
    await voidCartonReceipt(h.db, admin, first, 'scanned wrong carton')
    assert.equal(await bal('6', 'carton'), c6 - 6)
    const b = (await listBills(h.db)).find((x) => x.id === billId)!
    assert.deepEqual([b.status, b.receivedCartons], ['partial', 2])
    await assert.rejects(voidCartonReceipt(h.db, admin, first, 'again'), /already undone/)
    assert.equal(await mismatches(), 0)
  })

  // Owner, 27 Nov 2026: Relaxo bills single pair boxes (mixed 12-pair cartons); each box is scanned on Receive.
  test('a bill of single pair boxes: each scanned box is received (+1 pair); a carton label never matches it', async () => {
    const boxBill: ParsedBill = { ...bill, refNo: '0520999997/1200', invoiceNo: 'RV0000000011', totalCartons: 2, totalPairs: 2,
      lines: [{ ...bill.lines[0], lineNo: 1, sizeFrom: '6', sizeTo: '6', cartons: 2, pairsPerCarton: 1, pairs: 2, mrp: 0, rate: 333, amount: 666, boxes: true }] }
    const s = await saveBill(h.db, admin, boxBill, { name: 'boxes.pdf', sha256: 'd'.repeat(64) }, 'Flite PU')
    assert.equal(s.status, 'saved')
    const box6a = 'A1PUG105G-BRBR0006-0726R10MA0-339.50-1010-Z76BD-1006101797'
    const box6b = 'A1PUG105G-BRBR0006-0726R10MA0-339.50-1010-Z76BE-1006101796'
    const c6 = await bal('6', 'carton')
    const r = await receive(box6a)
    assert.ok(r.status === 'received' && r.match === 'matched' && r.posted && r.postedPairs === 1 && r.lineCartons === 2 && r.warnings.length === 0, JSON.stringify(r))
    assert.equal(await bal('6', 'carton'), c6 + 1)
    assert.equal((await receive(box6a)).status, 'duplicate')
    assert.equal((await receive(BOX_8)).status, 'rejected') // size 8 is not on any box line
    const ctn = await receive(carton('PUG105G', 'BRBR', '0006', '1000000020'))
    assert.ok(ctn.status === 'received' && ctn.match === 'unexpected', JSON.stringify(ctn))
    // Received without adding stock: ticked off on the bill, no pairs.
    const r2 = await receiveCarton(h.db, admin, { rawInput: box6b, clientEventId: randomUUID(), addStock: false })
    assert.ok(r2.status === 'received' && r2.match === 'matched' && !r2.posted && /NOT added/.test(r2.pendingReason ?? ''), JSON.stringify(r2))
    assert.equal(await bal('6', 'carton'), c6 + 1)
    assert.equal((await listBills(h.db)).find((x) => x.refNo === '0520999997/1200')?.status, 'received')
    assert.equal(await mismatches(), 0)
  })

  test('"Add pairs to stock" off: a multi-size carton is ticked off at once (no assortment step) and adds nothing', async () => {
    const b2: ParsedBill = { ...bill, refNo: '0520999996/1062', invoiceNo: 'RV0000000012', totalCartons: 1, totalPairs: 30, lines: [{ ...bill.lines[0], cartons: 1, pairs: 30 }] }
    const saved = await saveBill(h.db, admin, b2, { name: 'b2.pdf', sha256: 'e'.repeat(64) }, 'Flite PU')
    assert.equal(saved.status, 'saved')
    const b2Id = saved.status === 'saved' ? saved.id : null
    const before = await Promise.all(['6', '7', '10'].map((s) => bal(s, 'carton')))
    const r = await receiveCarton(h.db, admin, { rawInput: carton('PUG105G', 'BRBR', '0610', '1000000030'), clientEventId: randomUUID(), billId: b2Id, addStock: false })
    assert.ok(r.status === 'received' && r.match === 'matched' && !r.posted && r.refNo === '0520999996/1062', JSON.stringify(r))
    assert.deepEqual(await Promise.all(['6', '7', '10'].map((s) => bal(s, 'carton'))), before)
    const posted = await h.db.execute<{ postedAt: string | null }>(sql`SELECT "postedAt" FROM carton_receipts WHERE "billId" = (SELECT id FROM purchase_bills WHERE "refNo" = '0520999996/1062')`)
    assert.deepEqual(posted.rows.map((x) => x.postedAt), [null])
    assert.equal(await mismatches(), 0)
  })
})

describe('bill mail start date (app setting)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  before(async () => { h = await createHarness(); await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-admin','Admin','a@test.local','admin')`) })
  after(async () => { await h?.close() })

  test('off until an admin sets a start date; changes are audited', async () => {
    const { checkBillMail, getMailStart } = await import('../../lib/purchases/mail')
    const { setSetting, SETTING_BILL_MAIL_START } = await import('../../lib/settings')
    const admin: Actor = { id: 'u-admin', name: 'Admin' }
    assert.equal(await getMailStart(h.db), null)
    await assert.rejects(checkBillMail(h.db, admin), /switched off/)
    await setSetting(h.db, admin, SETTING_BILL_MAIL_START, '2026-12-01', 'stocktake complete')
    assert.deepEqual((await getMailStart(h.db))?.day, '2026-12-01')
    await setSetting(h.db, admin, SETTING_BILL_MAIL_START, null)
    assert.equal(await getMailStart(h.db), null)
    const a = await h.db.execute<{ n: number }>(sql`SELECT count(*)::int n FROM audit_events WHERE action = 'setting.changed'`)
    assert.equal(Number(a.rows[0].n), 2)
  })
})
