// Reports → Pickers (lib/reports/pickers.ts): pay = billed pairs × rate on the bill date, sets from
// scanned sizes, rate changes never touch earlier bills. docs/architecture/reports.md.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { cancelSaleBill, freezeSaleBill } from '../../lib/billing/sale-bill'
import { myWork, pickerReport, setPickerRate, NO_PICKER } from '../../lib/reports/pickers'
import type { Actor } from '../../lib/db/types'

describe('Reports → Pickers (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  let n = 0
  const admin: Actor = { id: 'u-admin', name: 'Admin' }
  const nov = { from: '2026-11-01', to: '2026-11-27' }
  const q = async <T = Record<string, unknown>>(s: ReturnType<typeof sql>) => (await h.db.execute(s)).rows as T[]

  /** A billed order: lines, scanned boxes (code, colour, size per pair), picker, bill date. */
  async function bill(o: { pickerId: string | null; day: string; code: string; mrp: number; sizes: string[]; typedPairs?: number }) {
    const [{ id }] = await q<{ id: number }>(sql`
      INSERT INTO orders ("orderNumber", "shopkeeperName", "retailerId", "pickerId", status) VALUES (${`ORD-P-${++n}`}, 'Om Shoes', 'V1', ${o.pickerId}, 'packed') RETURNING id`)
    const orderId = Number(id)
    const qty = o.sizes.length + (o.typedPairs ?? 0)
    await h.db.execute(sql`INSERT INTO bill_lines ("orderId", "artNumber", mrp, qty, "lineDiscPct") VALUES (${orderId}, ${o.code}, ${o.mrp}, ${qty}, 30)`)
    for (const size of o.sizes) {
      await h.db.execute(sql`INSERT INTO bill_scans ("clientEventId", "orderId", "rawInput", "dedupeKey", "articleCode", "colourCode", "sizeLabel", mrp)
        VALUES (gen_random_uuid(), ${orderId}, 'box', ${`box-${++n}`}, ${o.code}, 'BKBK', ${size}, ${o.mrp})`)
    }
    const f = await h.db.transaction((tx) => freezeSaleBill(tx, admin, { orderId, source: 'invoice', lines: [{ mrp: o.mrp, qty }], lineDiscPct: 30, party: { retailerId: 'V1', taxType: 'intra_state' }, billDate: o.day }))
    return { orderId, billNo: f.billNo }
  }

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-admin', 'Admin', 'a@test.local', 'admin'),
      ('pk1', 'Vikram', 'v@test.local', 'picker'), ('pk2', 'Arjun', 'ar@test.local', 'picker')`)
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", "taxType") VALUES ('V1', 'Om Shoes', 'intra_state')`)
    await h.db.execute(sql`INSERT INTO articles ("artName", "artCode", color, "colorCode", division) VALUES ('SF-183', 'SF0183G', 'Black', 'BKBK', 'Sparx'), ('PUG-183', 'PUG183', 'Brown', 'BRBR', 'Flite PU')`)
    await h.db.execute(sql`INSERT INTO order_sets (name, quantities) VALUES ('6x9', ${JSON.stringify({ 6: 1, 7: 2, 8: 2, 9: 1 })}::jsonb)`)

    // Vikram: 12 pairs = exactly 2 sets of 6x9, before the rate change.
    await bill({ pickerId: 'pk1', day: '2026-11-05', code: 'SF0183G', mrp: 1000, sizes: ['6', '6', '7', '7', '7', '7', '8', '8', '8', '8', '9', '9'] })
    // Vikram: 5 pairs, no set, plus 2 pairs typed by hand (no size), after the change.
    await bill({ pickerId: 'pk1', day: '2026-11-20', code: 'PUG183', mrp: 500, sizes: ['6', '7', '8', '9', '10'], typedPairs: 2 })
    // Arjun: 6 pairs, one set.
    await bill({ pickerId: 'pk2', day: '2026-11-10', code: 'SF0183G', mrp: 1000, sizes: ['6', '7', '7', '8', '8', '9'] })
    // A bill naming no picker.
    await bill({ pickerId: null, day: '2026-11-11', code: 'SF0183G', mrp: 1000, sizes: ['6', '7', '8'] })
    // Vikram's cancelled bill earns nothing.
    const c = await bill({ pickerId: 'pk1', day: '2026-11-12', code: 'SF0183G', mrp: 1000, sizes: ['6', '7', '8', '9'] })
    await h.db.transaction((tx) => cancelSaleBill(tx, admin, c.orderId, 'party cancelled'))
    // Outside the period.
    await bill({ pickerId: 'pk1', day: '2026-10-30', code: 'SF0183G', mrp: 1000, sizes: ['6'] })
    // ₹0.25 to start (default); ₹0.30 from 15 Nov.
    await h.db.transaction((tx) => setPickerRate(tx, admin, '0.30', '2026-11-15'))
  })
  after(async () => { await h?.close() })

  test('pay = billed pairs × rate on the bill date; sets and divisions; no-picker row earns nothing', async () => {
    const r = await pickerReport(h.db, nov)
    const by = Object.fromEntries(r.rows.map((x) => [x.pickerId, x]))
    assert.deepEqual([by.pk1.name, by.pk1.bills, by.pk1.pairs, by.pk1.sets, by.pk1.payPaise], ['Vikram', 2, 19, 2, 12 * 25 + 7 * 30])
    assert.deepEqual(by.pk1.divisions, { Sparx: 12, 'Flite PU': 7 })
    assert.deepEqual([by.pk2.pairs, by.pk2.sets, by.pk2.payPaise], [6, 1, 6 * 25])
    assert.deepEqual([by[NO_PICKER].name, by[NO_PICKER].pairs, by[NO_PICKER].payPaise], ['No picker named', 3, 0])
    assert.equal(r.rows.at(-1)?.pickerId, NO_PICKER) // always last
    assert.deepEqual(r.totals, { bills: 4, pairs: 28, sets: 3, payPaise: 12 * 25 + 7 * 30 + 6 * 25 })
    assert.deepEqual(r.divisions, ['Sparx', 'Flite PU'])
    assert.equal(r.bills, undefined) // the all-pickers answer carries no bill list
  })

  test('one picker: his bills with the rate each was paid at', async () => {
    const r = await pickerReport(h.db, nov, 'pk1')
    assert.deepEqual(r.bills?.map((b) => [b.billDate, b.pairs, b.sets, b.ratePaise, b.payPaise]), [['2026-11-20', 7, 0, 30, 210], ['2026-11-05', 12, 2, 25, 300]])
    assert.deepEqual(r.rows.map((x) => x.pickerId), ['pk1'])
    const none = await pickerReport(h.db, nov, NO_PICKER)
    assert.deepEqual(none.bills?.map((b) => [b.pairs, b.payPaise]), [[3, 0]])
  })

  test('a later rate change leaves earlier pay alone; a bad rate is refused', async () => {
    await h.db.transaction((tx) => setPickerRate(tx, admin, '0.40', '2026-11-25'))
    const r = await pickerReport(h.db, nov)
    assert.equal(r.rows.find((x) => x.pickerId === 'pk1')?.payPaise, 12 * 25 + 7 * 30)
    assert.deepEqual(r.rates.map((s) => [s.from, s.paise]), [['2000-01-01', 25], ['2026-11-15', 30], ['2026-11-25', 40]])
    // Setting a date before an existing step replaces the later steps.
    await h.db.transaction((tx) => setPickerRate(tx, admin, '0.30', '2026-11-25'))
    await assert.rejects(h.db.transaction((tx) => setPickerRate(tx, admin, 'abc', '2026-11-26')), /amount per pair/)
    await assert.rejects(h.db.transaction((tx) => setPickerRate(tx, admin, '0.30', 'soon')), /date the new rate/)
    assert.equal(Number((await q<{ c: string }>(sql`SELECT count(*) AS c FROM audit_events WHERE "entityId" = 'pickers.commission'`))[0].c), 3)
  })

  test('my work: a picker sees only his own day and month', async () => {
    const w = await myWork(h.db, 'pk1', '2026-11-27', '2026-11-01')
    assert.deepEqual([w.today, w.month, w.ratePaise], [{ bills: 0, pairs: 0, payPaise: 0 }, { bills: 2, pairs: 19, payPaise: 510 }, 30])
    // On 20 Nov Vikram billed 7 pairs at ₹0.30.
    const d = await myWork(h.db, 'pk1', '2026-11-20', '2026-11-01')
    assert.deepEqual(d.today, { bills: 1, pairs: 7, payPaise: 210 })
    const a = await myWork(h.db, 'pk2', '2026-11-27', '2026-11-01')
    assert.deepEqual(a.month, { bills: 1, pairs: 6, payPaise: 150 })
  })
})
