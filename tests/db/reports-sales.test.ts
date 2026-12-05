// Reports → Sales (lib/reports/sales.ts) against real frozen bills. docs/architecture/reports.md.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { cancelSaleBill, freezeSaleBill, type BillParty } from '../../lib/billing/sale-bill'
import { filterChoices, salesReport, salesRetailers } from '../../lib/reports/sales'
import { periodRange } from '../../lib/reports/periods'
import type { Actor } from '../../lib/db/types'

describe('Reports → Sales (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  let n = 0
  const biller: Actor = { id: 'u-b', name: 'Biller' }
  const range = periodRange('month', '2026-11-27') // 1–27 Nov vs 1–27 Oct
  const q = async <T = Record<string, unknown>>(s: ReturnType<typeof sql>) => (await h.db.execute(s)).rows as T[]
  type Line = { artNumber: string; mrp: number; qty: number }

  /** An order with its bill lines, billed on `day`. Returns the bill id, number and saved grand total. */
  async function bill(o: { party: BillParty; day: string; lines: Line[]; salesmanId?: string | null; source?: 'staff' | 'retailer'; billSource?: 'invoice' | 'direct' }) {
    const retailerId = 'retailerId' in o.party ? o.party.retailerId : null
    const [{ id }] = await q<{ id: number }>(sql`
      INSERT INTO orders ("orderNumber", "shopkeeperName", "retailerId", "salesmanId", source, status)
      VALUES (${`ORD-R-${++n}`}, 'Shop', ${retailerId}, ${o.salesmanId ?? null}, ${o.source ?? 'staff'}, 'packed') RETURNING id`)
    const orderId = Number(id)
    await h.db.execute(sql`INSERT INTO bill_lines ("orderId", "artNumber", mrp, qty, "lineDiscPct")
      SELECT ${orderId}, x.a, x.m, x.q, 30 FROM json_to_recordset(${JSON.stringify(o.lines.map((l) => ({ a: l.artNumber, m: l.mrp, q: l.qty })))}::json) AS x(a text, m numeric, q int)`)
    const f = await h.db.transaction((tx) => freezeSaleBill(tx, biller, { orderId, source: o.billSource ?? 'invoice', lines: o.lines, lineDiscPct: 30, party: o.party, billDate: o.day }))
    return { orderId, id: f.saleBillId, billNo: f.billNo, total: f.totals.grandTotalPaise }
  }

  let b1: Awaited<ReturnType<typeof bill>>, b2: typeof b1, b3: typeof b1, b4: typeof b1, b5: typeof b1, p1: typeof b1, p2: typeof b1
  let rebilledTotal = 0

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-b', 'Biller', 'b@test.local', 'biller'), ('u-sm1', 'Ramesh', 'r@test.local', 'salesman')`)
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", area, "taxType") VALUES
      ('V1', 'Om Shoes', 'Bhatar', 'intra_state'), ('V2', 'Delhi Traders', 'Delhi', 'inter_state'), ('V3', 'Lapsed Shop', 'Udhna', 'intra_state')`)
    await h.db.execute(sql`INSERT INTO articles ("artName", "artCode", color, "colorCode", division) VALUES
      ('SF-183', 'SF0183G', 'Black', 'BKBK', 'Sparx'), ('SF-183', 'SF0183G', 'Navy', 'NVNV', ''), ('PUG-183', 'PUG183', 'Brown', 'BRBR', 'Flite PU'), ('X-1', 'XYZ1', 'Red', 'RDRD', '')`)

    const V1: BillParty = { retailerId: 'V1', taxType: 'intra_state' }
    b1 = await bill({ party: V1, day: '2026-11-05', salesmanId: 'u-sm1', lines: [{ artNumber: 'SF0183G', mrp: 1000, qty: 3 }, { artNumber: 'PUG183', mrp: 500, qty: 3 }] })
    b2 = await bill({ party: { retailerId: 'V2', taxType: 'inter_state' }, day: '2026-11-10', source: 'retailer', lines: [{ artNumber: 'XYZ1', mrp: 333.33, qty: 7 }, { artNumber: 'sf0183g ', mrp: 999, qty: 1 }] })
    b3 = await bill({ party: { walkIn: { name: 'Walk-in Ravi', paidMode: 'cash' } }, day: '2026-11-12', billSource: 'direct', lines: [{ artNumber: 'PUG183', mrp: 400, qty: 2 }] })
    // A true cancellation: the number is gone.
    b4 = await bill({ party: V1, day: '2026-11-15', salesmanId: 'u-sm1', lines: [{ artNumber: 'SF0183G', mrp: 1200, qty: 2 }] })
    await h.db.transaction((tx) => cancelSaleBill(tx, biller, b4.orderId, 'party cancelled'))
    // Edited: cancelled and billed again under the same number — not a cancellation.
    b5 = await bill({ party: V1, day: '2026-11-16', salesmanId: 'u-sm1', lines: [{ artNumber: 'SF0183G', mrp: 1100, qty: 2 }] })
    await h.db.transaction(async (tx) => {
      await cancelSaleBill(tx, biller, b5.orderId, 'Bill edited: +1 box')
      await tx.execute(sql`INSERT INTO bill_lines ("orderId", "artNumber", mrp, qty, "lineDiscPct") VALUES (${b5.orderId}, 'SF0183G', 1100, 1, 30)`)
      const again = await freezeSaleBill(tx, biller, { orderId: b5.orderId, source: 'invoice', lines: [{ mrp: 1100, qty: 2 }, { mrp: 1100, qty: 1 }], lineDiscPct: 30, party: V1, billDate: '2026-11-16' })
      assert.equal(again.billNo, b5.billNo)
      rebilledTotal = again.totals.grandTotalPaise
    })
    // The period before.
    p1 = await bill({ party: V1, day: '2026-10-05', salesmanId: 'u-sm1', lines: [{ artNumber: 'PUG183', mrp: 500, qty: 4 }] })
    p2 = await bill({ party: { retailerId: 'V3', taxType: 'intra_state' }, day: '2026-10-10', lines: [{ artNumber: 'XYZ1', mrp: 250, qty: 4 }] })
    // After the period: never counted.
    await bill({ party: V1, day: '2026-11-28', salesmanId: 'u-sm1', lines: [{ artNumber: 'SF0183G', mrp: 1000, qty: 1 }] })
    // A money credit note against b1, inside the period.
    await h.db.execute(sql`INSERT INTO credit_notes ("clientId", "noteNo", "noteDate", "retailerId", "saleBillId", kind, reason, "taxType", "taxablePaise", "cgstPaise", "sgstPaise", "totalPaise")
      VALUES (gen_random_uuid(), 'CN1', '2026-11-20', 'V1', ${b1.id}, 'money', 'rate difference', 'intra_state', 10000, 250, 250, 10500)`)
  })
  after(async () => { await h?.close() })

  test('totals are the saved grand totals of active bills in the period; the period before is separate', async () => {
    const r = await salesReport(h.db, range)
    const cur = b1.total + b2.total + b3.total + rebilledTotal
    assert.deepEqual([r.cur.amt, r.cur.bills, r.cur.pairs, r.cur.retailers], [cur, 4, 6 + 8 + 2 + 3, 2])
    assert.deepEqual([r.prev.amt, r.prev.bills, r.prev.retailers], [p1.total + p2.total, 2, 2])
    assert.deepEqual(r.days.map((d) => [d.day, d.amt, d.bills]), [['2026-11-05', b1.total, 1], ['2026-11-10', b2.total, 1], ['2026-11-12', b3.total, 1], ['2026-11-16', rebilledTotal, 1]])
  })

  test('division and article splits add up to the bills to the paisa (MRP × pairs share, last line takes the rounding)', async () => {
    const r = await salesReport(h.db, range)
    assert.equal(r.divisions.reduce((a, d) => a + d.amt, 0), r.cur.amt)
    assert.equal(r.divisions.reduce((a, d) => a + d.pairs, 0), r.cur.pairs)
    const sparxOfB1 = Math.round(b1.total * 3000 / 4500)
    const xyzOfB2 = Math.round(b2.total * (333.33 * 7) / (333.33 * 7 + 999))
    const div = Object.fromEntries(r.divisions.map((d) => [d.division, d.amt]))
    assert.equal(div['Flite PU'], b1.total - sparxOfB1 + b3.total)
    assert.equal(div[''], xyzOfB2) // no division in the master → Other
    assert.equal(div.Sparx, sparxOfB1 + (b2.total - xyzOfB2) + rebilledTotal) // "sf0183g " matches SF0183G
    assert.equal(r.articles[0].code, 'SF0183G')
  })

  test('who took the order, and bill types', async () => {
    const r = await salesReport(h.db, range)
    const who = Object.fromEntries(r.who.map((w) => [w.name, [w.amt, w.bills, w.prevAmt]]))
    assert.deepEqual(who.Ramesh, [b1.total + rebilledTotal, 2, p1.total])
    assert.deepEqual(who['Retailer shop'], [b2.total, 1, 0])
    assert.deepEqual(who['Walk-in'], [b3.total, 1, 0])
    assert.deepEqual(who['No salesman'], [0, 0, p2.total])
    const kinds = Object.fromEntries(r.kinds.map((k) => [k.kind, k.amt]))
    assert.deepEqual(kinds, { intra_state: b1.total + rebilledTotal, inter_state: b2.total, walkin: b3.total })
  })

  test('cancelled = number gone; an edited bill is not cancelled; credit notes and lapsed retailers', async () => {
    const r = await salesReport(h.db, range)
    assert.deepEqual(r.cancelled.rows.map((c) => [c.billNo, c.party, c.amt, c.reason]), [[b4.billNo, 'Om Shoes', b4.total, 'party cancelled']])
    assert.deepEqual(r.creditNotes, { count: 1, amt: 10500 })
    assert.deepEqual([r.lapsed.count, r.lapsed.rows.map((x) => [x.name, x.prevAmt])], [1, [['Lapsed Shop', p2.total]]])
  })

  test('top retailers carry what they owe now (party ledger)', async () => {
    const r = await salesReport(h.db, range)
    const [bal] = await q<{ b: string }>(sql`SELECT "balancePaise" AS b FROM party_balances WHERE "retailerId" = 'V1'`)
    const v1 = r.retailers.find((x) => x.retailerId === 'V1')!
    assert.deepEqual([v1.name, v1.area, v1.bills, v1.amt, v1.prevAmt, v1.owesPaise], ['Om Shoes', 'Bhatar', 2, b1.total + rebilledTotal, p1.total, Number(bal.b)])
    assert.deepEqual((await salesRetailers(h.db, range)).map((x) => x.retailerId).sort(), ['V1', 'V2'])
  })

  test('filters: one salesman, one division, Other', async () => {
    const sm = await salesReport(h.db, range, { who: 'u:u-sm1' })
    assert.deepEqual([sm.cur.amt, sm.cur.bills, sm.cancelled.count, sm.creditNotes?.count], [b1.total + rebilledTotal, 2, 1, 1])
    const walk = await salesReport(h.db, range, { who: 'walkin' })
    assert.deepEqual([walk.cur.amt, walk.creditNotes?.count, walk.cancelled.count], [b3.total, 0, 0])
    const pu = await salesReport(h.db, range, { division: 'Flite PU' })
    assert.deepEqual([pu.cur.amt, pu.cur.bills, pu.cur.pairs, pu.creditNotes], [b1.total - Math.round(b1.total * 3000 / 4500) + b3.total, 2, 5, null])
    const other = await salesReport(h.db, range, { division: '__other' })
    assert.deepEqual([other.cur.bills, other.cur.pairs, other.prev.bills], [1, 7, 1])
    // Junk filter values are ignored, never sent into SQL as patterns.
    assert.equal((await salesReport(h.db, range, { who: "x' OR 1=1" })).cur.bills, 4)
  })

  test('visit day and region (= area): groups, filters, any case or spaces in the master', async () => {
    await h.db.execute(sql`UPDATE retailers SET day = ' monday', area = 'Bhatar' WHERE id = 'V1'`)
    await h.db.execute(sql`UPDATE retailers SET day = '', area = ' bhatar ' WHERE id = 'V2'`)
    const r = await salesReport(h.db, range)
    const days = r.visitDays.map((g) => [g.label, g.amt, g.bills, g.retailers, g.prevAmt])
    assert.deepEqual(days, [['Monday', b1.total + rebilledTotal, 2, 1, p1.total], ['Not set', b2.total, 1, 1, p2.total], ['Walk-in (no party)', b3.total, 1, 0, 0]])
    const bhatar = r.regions.find((g) => g.key === 'bhatar')!
    assert.deepEqual([bhatar.amt, bhatar.bills, bhatar.retailers], [b1.total + rebilledTotal + b2.total, 3, 2])
    assert.equal(r.regions.reduce((t, g) => t + g.amt, 0), r.cur.amt)
    const v1 = r.retailers.find((x) => x.retailerId === 'V1')!
    assert.deepEqual([v1.day, v1.area], ['Monday', 'Bhatar'])

    const mon = await salesReport(h.db, range, { day: 'MONDAY' })
    assert.deepEqual([mon.cur.amt, mon.cur.bills, mon.creditNotes?.count, mon.cancelled.count], [b1.total + rebilledTotal, 2, 1, 1])
    const noDay = await salesReport(h.db, range, { day: '__none' })
    assert.deepEqual([noDay.cur.amt, noDay.creditNotes?.count, noDay.cancelled.count], [b2.total, 0, 0])
    const reg = await salesReport(h.db, range, { region: 'BHATAR' })
    assert.deepEqual([reg.cur.bills, reg.prev.bills], [3, 1]) // V3 (Udhna) dropped from the period before
    assert.equal((await salesReport(h.db, range, { region: '__none' })).cur.bills, 0)
    const choices = await filterChoices(h.db)
    assert.deepEqual(choices.regions.map((x) => x.toLowerCase()), ['bhatar', 'udhna'])
    assert.deepEqual(choices.salesmen, [{ id: 'u:u-sm1', name: 'Ramesh' }])
  })
})
