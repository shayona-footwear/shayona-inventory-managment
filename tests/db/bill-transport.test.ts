import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { checkTransport, type Shipment } from '../../lib/purchases/safexpress'
import { listBills } from '../../lib/purchases/store'

// Rule under test: only open bills of the last 30 days that are not delivered are asked about; every
// answer is kept on its bill in one statement; a bill Safexpress did not answer for keeps what it had.

const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)
const daysAgo = (n: number) => new Date(Date.now() + 5.5 * 3600_000 - n * 86_400_000).toISOString().slice(0, 10)

describe('bill transport (Safexpress) (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const ids: Record<string, number> = {}
  const bill = async (key: string, invoiceNo: string, billDate: string, status = 'expected', transportStatus: string | null = null) => {
    const r = await h.db.execute<{ id: number }>(sql`
      INSERT INTO purchase_bills ("refNo", "invoiceNo", "billDate", "expectedOn", "totalCartons", "totalPairs", status, "fileSha256", "transportStatus")
      VALUES (${'05209' + key}, ${invoiceNo}, ${billDate}, ${billDate}, 1, 12, ${status}, ${key.padEnd(64, '0')}, ${transportStatus}) RETURNING id`)
    ids[key] = Number(r.rows[0].id)
  }

  before(async () => {
    h = await createHarness()
    await bill('a', 'RV0600000001', today())                          // asked
    await bill('b', 'RV0600000002', daysAgo(3))                       // asked; Safexpress fails
    await bill('c', 'RV0600000003', daysAgo(5), 'partial')            // asked; not booked yet
    await bill('d', 'RV0600000004', daysAgo(4), 'expected', 'DELIVERED') // delivered: not asked
    await bill('e', 'RV0600000005', daysAgo(2), 'received')            // received: not asked
    await bill('f', 'RV0600000006', daysAgo(45))                      // too old: not asked
    await bill('g', '', today())                                       // no invoice number: not asked
  })
  after(async () => { await h?.close() })

  test('asks only bills on the way, keeps the answers, survives a failed answer', async () => {
    const asked: string[] = []
    const track = async (inv: string): Promise<Shipment> => {
      asked.push(inv)
      if (inv === 'RV0600000002') throw new Error('timeout')
      if (inv === 'RV0600000003') return { found: false, waybill: null, status: 'NOT_FOUND', note: null, at: null, eta: null, waybillOn: null }
      return { found: true, waybill: '100044084232', status: 'ARRIVED AT DESTINATION', note: 'Consignment Arrived at SURAT', at: '2026-11-29T09:20:31.000Z', eta: '2026-12-02', waybillOn: '2026-11-27' }
    }
    const r = await checkTransport(h.db, track)
    assert.deepEqual(asked.sort(), ['RV0600000001', 'RV0600000002', 'RV0600000003'])
    assert.equal(r.asked, 3)
    assert.equal(r.failed, 1)
    assert.deepEqual(r.bills.map((b) => b.id).sort(), [ids.a, ids.c].sort())

    const rows = new Map((await listBills(h.db, { limit: 50 })).map((b) => [b.id, b.transport]))
    const a = rows.get(ids.a)!
    assert.equal(a.waybill, '100044084232')
    assert.equal(a.status, 'ARRIVED AT DESTINATION')
    assert.equal(a.at, '2026-11-29T09:20:31.000Z')
    assert.equal(a.eta, '2026-12-02')
    assert.equal(a.waybillOn, '2026-11-27')
    assert.ok(a.checkedAt)
    assert.equal(rows.get(ids.b)!.status, null) // not answered: unchanged
    assert.equal(rows.get(ids.c)!.status, 'NOT_FOUND')
    assert.equal(rows.get(ids.d)!.status, 'DELIVERED')
  })

  test('a later "not found" keeps the waybill already known', async () => {
    await checkTransport(h.db, async (inv) => (inv === 'RV0600000001'
      ? { found: false, waybill: null, status: 'NOT_FOUND', note: null, at: null, eta: null, waybillOn: null }
      : { found: true, waybill: '100000000009', status: 'DELIVERED', note: 'Consignment Delivered', at: '2026-12-01T18:29:59.000Z', eta: null, waybillOn: '2026-11-28' }))
    const rows = new Map((await listBills(h.db, { limit: 50 })).map((b) => [b.id, b.transport]))
    assert.equal(rows.get(ids.a)!.waybill, '100044084232')
    assert.equal(rows.get(ids.a)!.waybillOn, '2026-11-27') // kept too
    assert.equal(rows.get(ids.b)!.status, 'DELIVERED')

    // Delivered bills are not asked again.
    const asked: string[] = []
    await checkTransport(h.db, async (inv) => { asked.push(inv); throw new Error('x') })
    assert.ok(!asked.includes('RV0600000002'))
  })

  test('a bill delivered before its waybill date was kept is asked once more, then never again', async () => {
    await h.db.execute(sql`UPDATE purchase_bills SET "transportWaybill" = '100000000004' WHERE id = ${ids.d}`)
    const asked: string[] = []
    const delivered = { found: true, waybill: '100000000004', status: 'DELIVERED', note: 'Consignment Delivered', at: '2026-12-01T18:29:59.000Z', eta: null, waybillOn: '2026-11-26' }
    await checkTransport(h.db, async (inv) => { asked.push(inv); if (inv === 'RV0600000004') return delivered; throw new Error('x') })
    assert.ok(asked.includes('RV0600000004'))
    assert.equal((await listBills(h.db, { limit: 50 })).find((b) => b.id === ids.d)!.transport.waybillOn, '2026-11-26')
    asked.length = 0
    await checkTransport(h.db, async (inv) => { asked.push(inv); throw new Error('x') })
    assert.ok(!asked.includes('RV0600000004'))
  })
})
