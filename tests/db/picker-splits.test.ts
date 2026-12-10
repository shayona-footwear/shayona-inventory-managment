// Two or more pickers on one bill (owner, 10 Dec 2026; migration 0037): helpers saved with the Direct
// bill, the main picker gets the rest, Reports → Pickers shares the bill out.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { addDraftScan, createDraft, generateDirectBill, saveDraftHeader } from '../../lib/billing/bill-stock'
import { pickerReport } from '../../lib/reports/pickers'
import { helpersOf } from '../../lib/orders/picker-splits'
import type { Actor } from '../../lib/db/types'

const BOX = 'A1PUGN42G-WHWH0006-0726R10MA0-339.50-1010-Z76BA-1006101722'

describe('picker splits (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const admin: Actor = { id: 'u-admin', name: 'Admin' }
  const q = async <T extends Record<string, unknown>>(s: ReturnType<typeof sql>) => (await h.db.execute<T>(s)).rows

  /** A draft for Test Shop: one scanned box + `hand` pairs typed by hand. */
  async function draft(hand: number) {
    const id = await createDraft(h.db, admin, { shopkeeperName: 'Test Shop' })
    assert.equal((await addDraftScan(h.db, admin, id, BOX.replace('Z76BA', `Z${String(hand).padStart(4, '0')}`), randomUUID())).status, 'added')
    const header = { shopkeeperName: 'Test Shop', manualLines: [{ artNumber: 'PUGN42G', mrp: 339.5, qty: hand }] }
    await saveDraftHeader(h.db, id, header)
    return { id, header }
  }

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName") VALUES ('V901', 'Test Shop')`)
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-admin','Admin','a@test.local','admin'),
      ('pk1','Vikram','v@test.local','picker'), ('pk2','Arjun','ar@test.local','picker'), ('s1','Sales','s@test.local','salesman')`)
    await h.db.execute(sql`INSERT INTO articles ("artName","artCode",color,"colorCode",division) VALUES ('PUG-N42','PUGN42G','White','WHWH','Flite PU')`)
  })
  after(async () => { await h?.close() })

  test('helpers are refused when wrong; nothing is saved', async () => {
    const { id, header } = await draft(9) // 10 pairs
    await assert.rejects(generateDirectBill(h.db, admin, id, header, { pickerId: 'pk1', helpers: [{ pickerId: 'pk2', pairs: 10 }] }), /must keep some/)
    await assert.rejects(generateDirectBill(h.db, admin, id, header, { pickerId: 'pk1', helpers: [{ pickerId: 's1', pairs: 3 }] }), /not a picker/)
    assert.equal(Number((await q<{ n: number }>(sql`SELECT count(*)::int n FROM order_picker_splits`))[0].n), 0)
    assert.equal(Number((await q<{ n: number }>(sql`SELECT count(*)::int n FROM orders`))[0].n), 0)
  })

  test('a shared bill: helper his pairs, main the rest, one bill in the total', async () => {
    const dr = await draft(39)
    const bill = await generateDirectBill(h.db, admin, dr.id, dr.header, { pickerId: 'pk1', helpers: [{ pickerId: 'pk2', pairs: 15 }] }) // 40 pairs
    assert.deepEqual(await helpersOf(h.db, bill.id), [{ pickerId: 'pk2', pairs: 15 }])
    const [{ d }] = await q<{ d: string }>(sql`SELECT "billDate"::text AS d FROM sale_bills WHERE "orderId" = ${bill.id}`)
    const r = { from: d, to: d }
    const rep = await pickerReport(h.db, r)
    assert.deepEqual(rep.rows.map((x) => [x.name, x.bills, x.pairs, x.divisions['Flite PU']]), [['Vikram', 1, 25, 25], ['Arjun', 1, 15, 15]])
    assert.equal(rep.totals.bills, 1)
    assert.equal(rep.totals.pairs, 40)
    assert.equal(rep.totals.payPaise, 40 * rep.rates[rep.rates.length - 1].paise)

    // The helper alone: only his share, and who he shared it with.
    const arjun = await pickerReport(h.db, r, 'pk2')
    assert.deepEqual(arjun.rows.map((x) => [x.name, x.pairs]), [['Arjun', 15]])
    assert.deepEqual(arjun.bills?.map((b) => [b.pairs, b.with]), [[15, ['Vikram']]])
    const vikram = await pickerReport(h.db, r, 'pk1')
    assert.deepEqual(vikram.bills?.map((b) => [b.pairs, b.with]), [[25, ['Arjun']]])
  })
})
