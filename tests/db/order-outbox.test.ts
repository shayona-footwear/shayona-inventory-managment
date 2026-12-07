// Orders sent from the phone's outbox (migration 0032, lib/orders/new-order.ts): the same clientId
// saves one order — sent again later, or twice at the same moment — and a resend is never refused by
// a credit hold that started after the order was saved.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { saveNewOrder } from '../../lib/orders/new-order'
import { freezeSaleBill } from '../../lib/billing/sale-bill'

describe('orders from the phone outbox (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const sales = { id: 'u-sales', name: 'Ramesh', roles: ['salesman' as const] }
  const num = async (s: ReturnType<typeof sql>) => Number(Object.values((await h.db.execute(s)).rows[0] ?? { x: 0 })[0])
  const order = (clientId?: string, shop = 'Om Shoes') => ({
    shopkeeperName: shop, notes: '', clientId,
    items: [{ artNumber: 'SS-101', colorNumber: 'BLACK', sizeNumber: '7', quantityOrdered: 6 }],
  })

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-sales', 'Ramesh', 'rs@test.local', 'salesman')`)
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", "taxType", "creditDays") VALUES ('O1', 'Om Shoes', 'untaxed', 30)`)
  })
  after(async () => { await h?.close() })

  test('sent again: the same order, one set of lines', async () => {
    const clientId = randomUUID()
    const a = await saveNewOrder(h.db, sales, order(clientId))
    const b = await saveNewOrder(h.db, sales, order(clientId))
    assert.equal(b.id, a.id)
    assert.equal(b.orderNumber, a.orderNumber)
    assert.equal(await num(sql`SELECT count(*) FROM orders WHERE "clientId" = ${clientId}`), 1)
    assert.equal(await num(sql`SELECT count(*) FROM order_items WHERE "orderId" = ${a.id}`), 1)
  })

  test('sent twice at the same moment: one order', async () => {
    const clientId = randomUUID()
    const [a, b] = await Promise.all([saveNewOrder(h.db, sales, order(clientId)), saveNewOrder(h.db, sales, order(clientId))])
    assert.equal(a.id, b.id)
    assert.equal(await num(sql`SELECT count(*) FROM orders WHERE "clientId" = ${clientId}`), 1)
    assert.equal(await num(sql`SELECT count(*) FROM order_items WHERE "orderId" = ${a.id}`), 1)
  })

  test('without a clientId (older screens, other callers): every save is a new order', async () => {
    const a = await saveNewOrder(h.db, sales, order())
    const b = await saveNewOrder(h.db, sales, order())
    assert.notEqual(a.id, b.id)
    assert.equal(a.clientId, null)
    await assert.rejects(saveNewOrder(h.db, sales, order('not-a-uuid')), /missing order id/)
  })

  test('credit hold after the order was saved: the resend still returns it; a new order is refused', async () => {
    const clientId = randomUUID()
    const first = await saveNewOrder(h.db, sales, order(clientId))
    const billOrder = Number((await h.db.execute<{ id: number }>(sql`
      INSERT INTO orders ("orderNumber", "shopkeeperName", "retailerId", status) VALUES ('ORD-OLD-1', 'Om Shoes', 'O1', 'packed') RETURNING id`)).rows[0].id)
    const old = new Date(Date.now() - 100 * 86_400_000).toISOString().slice(0, 10)
    await h.db.transaction((tx) => freezeSaleBill(tx, { id: 'u-sales', name: 'Ramesh' }, {
      orderId: billOrder, source: 'invoice', lines: [{ mrp: 1000, qty: 1 }], lineDiscPct: 0, party: { retailerId: 'O1', taxType: 'untaxed' }, billDate: old,
    }))
    const again = await saveNewOrder(h.db, sales, order(clientId))
    assert.equal(again.id, first.id)
    await assert.rejects(saveNewOrder(h.db, sales, order(randomUUID())), /Credit hold/)
  })
})
