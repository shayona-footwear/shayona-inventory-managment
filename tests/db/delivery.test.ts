// Delivery partners (owner, 4 Dec 2026; migration 0026): Pick Up of one or several bills by one
// driver (lib/delivery/dispatch.ts) and the Dispatcher queue with each bill's shop + the drivers
// (lib/delivery/queue.ts).
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { dispatchBills } from '../../lib/delivery/dispatch'
import { loadDispatchQueue } from '../../lib/delivery/queue'

describe('delivery partners and pick up (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const ids: Record<string, number> = {}
  let ramesh = 0

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('d-1', 'Dinesh', 'd@test.local', 'dispatcher')`)
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", address, city, area) VALUES
      ('V1', 'SHOP ONE', 'Shop 1, Main Road', 'Surat', 'Varachha'),
      ('V2', 'SHOP TWO', 'Kapodra Char Rasta', 'Surat', '')`)
    const r = await h.db.execute<{ id: number; orderNumber: string }>(sql`
      INSERT INTO orders ("orderNumber", "shopkeeperName", "retailerId", status, "packedAt", "totalBundles") VALUES
        ('ORD-1', 'SHOP ONE', 'V1', 'billed', now(), 4),
        ('ORD-2', 'SHOP TWO', NULL, 'billed', now(), NULL),
        ('ORD-3', 'SHOP ONE', 'V1', 'billed', now(), NULL),
        ('ORD-4', 'SHOP TWO', 'V2', 'packed', now(), NULL)
      RETURNING id, "orderNumber"`)
    for (const row of r.rows) ids[row.orderNumber] = Number(row.id)
    const p = await h.db.execute<{ id: number }>(sql`
      INSERT INTO delivery_partners (name, phone, areas) VALUES ('Ramesh', '98250 11111', '{Varachha,Kapodra}'), ('Old Driver', '', '{}') RETURNING id`)
    ramesh = Number(p.rows[0].id)
    await h.db.execute(sql`UPDATE delivery_partners SET status = 'inactive' WHERE name = 'Old Driver'`)
    await h.db.execute(sql`INSERT INTO direct_bill_drafts ("orderId", status) VALUES (${ids['ORD-1']}, 'open')`)
  })
  after(async () => { await h?.close() })

  test('queue: ready bills with their shop (by retailerId, else by name) and the active drivers only', async () => {
    const q = await loadDispatchQueue(h.db)
    assert.deepEqual(q.dispatchOrders.map((o) => o.orderNumber).sort(), ['ORD-1', 'ORD-2', 'ORD-3'])
    const one = q.dispatchOrders.find((o) => o.orderNumber === 'ORD-1')!
    assert.equal(one.retailerId, 'V1')
    assert.equal(one.area, 'Varachha')
    assert.equal(one.shopkeeperAddress, 'Shop 1, Main Road, Surat')
    const two = q.dispatchOrders.find((o) => o.orderNumber === 'ORD-2')!
    assert.equal(two.retailerId, 'V2') // no retailerId on the order: found by party name
    assert.equal(two.address, 'Kapodra Char Rasta')
    assert.deepEqual(q.drivers.map((d) => d.name), ['Ramesh'])
    assert.deepEqual(q.drivers[0].areas, ['Varachha', 'Kapodra'])
  })

  test('several bills to one saved driver at once; open edits of them are thrown away', async () => {
    // ORD-1: 4 bundles + 1 carton (4B/1K); ORD-2: cartons only (2K).
    const done = await dispatchBills(h.db, 'd-1', { bills: [{ orderId: ids['ORD-1'], bundles: 4, cartons: 1 }, { orderId: ids['ORD-2'], bundles: 0, cartons: 2 }], driverName: 'ramesh', partnerId: null })
    assert.deepEqual(done.sort(), [ids['ORD-1'], ids['ORD-2']].sort())
    const rows = (await h.db.execute<{ orderNumber: string; status: string; totalBundles: number | null; totalCartons: number | null; deliveryAgentName: string; deliveryPartnerId: number; dispatcherId: string }>(sql`
      SELECT "orderNumber", status, "totalBundles", "totalCartons", "deliveryAgentName", "deliveryPartnerId", "dispatcherId" FROM orders WHERE "orderNumber" IN ('ORD-1', 'ORD-2') ORDER BY "orderNumber"`)).rows
    // The typed "ramesh" links to the saved Ramesh and is saved with his spelling.
    assert.deepEqual(rows.map((r) => [r.orderNumber, r.status, r.totalBundles, r.totalCartons, r.deliveryAgentName, Number(r.deliveryPartnerId), r.dispatcherId]), [
      ['ORD-1', 'dispatched', 4, 1, 'Ramesh', ramesh, 'd-1'],
      ['ORD-2', 'dispatched', null, 2, 'Ramesh', ramesh, 'd-1'],
    ])
    const [draft] = (await h.db.execute<{ status: string }>(sql`SELECT status FROM direct_bill_drafts WHERE "orderId" = ${ids['ORD-1']}`)).rows
    assert.equal(draft.status, 'discarded')
  })

  test('a bill already picked up, or not billed yet, is skipped; a one-off driver links to no partner', async () => {
    const done = await dispatchBills(h.db, 'd-1', {
      bills: [{ orderId: ids['ORD-1'], bundles: 9 }, { orderId: ids['ORD-3'], bundles: 1 }, { orderId: ids['ORD-4'], bundles: 1 }],
      driverName: 'Kishor (one day)', partnerId: null,
    })
    assert.deepEqual(done, [ids['ORD-3']])
    const rows = (await h.db.execute<{ orderNumber: string; status: string; totalBundles: number | null; deliveryAgentName: string | null; deliveryPartnerId: number | null }>(sql`
      SELECT "orderNumber", status, "totalBundles", "deliveryAgentName", "deliveryPartnerId" FROM orders WHERE "orderNumber" IN ('ORD-1', 'ORD-3', 'ORD-4') ORDER BY "orderNumber"`)).rows
    assert.deepEqual(rows.map((r) => [r.orderNumber, r.status, r.totalBundles, r.deliveryAgentName, r.deliveryPartnerId]), [
      ['ORD-1', 'dispatched', 4, 'Ramesh', ramesh], // unchanged
      ['ORD-3', 'dispatched', 1, 'Kishor (one day)', null],
      ['ORD-4', 'packed', null, null, null], // not billed: untouched
    ])
  })

  test('a driver who took bills cannot be deleted; names are unique in any case', async () => {
    await assert.rejects(h.db.execute(sql`DELETE FROM delivery_partners WHERE id = ${ramesh}`), (e: unknown) => {
      const code = (e as { code?: string; cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code
      return code === '23503'
    })
    await assert.rejects(h.db.execute(sql`INSERT INTO delivery_partners (name) VALUES ('RAMESH')`), (e: unknown) => {
      const code = (e as { code?: string; cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code
      return code === '23505'
    })
  })
})
