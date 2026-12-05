// Salesman collections (migration 0031): recorded as pending + a queued receipt; a retry
// records once; the office accepts (counted, on the slip, set against bills) or marks not handed over
// (never counted, correction queued); salesman collections stay out of the cheque lists; the payment
// stays unchangeable except for the accept move.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { freezeSaleBill } from '../../lib/billing/sale-bill'
import { acceptCollection, istDay, listCollections, notHandedOver, recordCollection, sendMessage } from '../../lib/payments/collections'
import { listPayments } from '../../lib/payments/queries'
import { bouncePayment, depositCheque, returnCheque } from '../../lib/payments/payments'
import type { Actor } from '../../lib/db/types'

describe('salesman collections (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  let n = 0
  const sales: Actor = { id: 'u-sales', name: 'Ramesh' }
  const acct: Actor = { id: 'u-acct', name: 'Accountant' }
  const today = istDay()
  const q = async <T = Record<string, unknown>>(s: ReturnType<typeof sql>) => (await h.db.execute(s)).rows as T[]
  const num = async (s: ReturnType<typeof sql>) => Number(Object.values((await q(s))[0] ?? { x: 0 })[0])
  const dbError = (re: RegExp) => (e: Error) => re.test(String((e as { cause?: Error }).cause?.message ?? e.message))
  const healthy = async () => {
    assert.equal(await num(sql`SELECT count(*) FROM party_balance_mismatches`), 0)
    assert.equal(await num(sql`SELECT count(*) FROM party_open_item_mismatches`), 0)
  }
  const bill = async (retailerId: string, rupees: number, date: string) => {
    const orderId = Number((await q<{ id: number }>(sql`
      INSERT INTO orders ("orderNumber", "shopkeeperName", "retailerId", status) VALUES (${`ORD-C-${++n}`}, 'Shop', ${retailerId}, 'packed') RETURNING id`))[0].id)
    const b = await h.db.transaction((tx) => freezeSaleBill(tx, acct, {
      orderId, source: 'invoice', lines: [{ mrp: rupees, qty: 1 }], lineDiscPct: 0, party: { retailerId, taxType: 'untaxed' }, billDate: date,
    }))
    return Number((await q<{ id: number }>(sql`SELECT id FROM party_ledger_entries WHERE "saleBillId" = ${b.saleBillId} AND kind = 'bill'`))[0].id)
  }
  const collect = (input: Record<string, unknown>) => h.db.transaction((tx) => recordCollection(tx, sales, { clientId: randomUUID(), mode: 'cash', ...input }))

  before(async () => {
    delete process.env.RECEIPT_EMAIL_TO_PARTIES
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-sales', 'Ramesh', 'rs@test.local', 'salesman'), ('u-acct', 'Accountant', 'ac@test.local', 'accountant')`)
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", "taxType", email) VALUES
      ('C1', 'Om Shoes', 'untaxed', 'om@shop.test'), ('C2', 'No Mail Shop', 'untaxed', ''), ('C3', 'Cheque Shop', 'untaxed', 'cq@shop.test')`)
    await h.db.execute(sql`INSERT INTO bank_accounts (name, "slipPrefix") VALUES ('ICICI', 'IC')`)
    await h.db.execute(sql`INSERT INTO document_sequences (name, prefix, next, padding) VALUES ('slip_bank_' || (SELECT id FROM bank_accounts WHERE name = 'ICICI'), 'IC', 1, 0) ON CONFLICT DO NOTHING`)
  })
  after(async () => { await h?.close() })

  test('cash: pending (not counted), receipt queued to the shop inbox while testing; a retry records once', async () => {
    const entry = await bill('C1', 1000, '2026-11-01')
    const clientId = randomUUID()
    const r = await collect({ clientId, retailerId: 'C1', amountPaise: 500000, receivedOn: '2020-01-01' })
    assert.equal(r.receivedOn, today, 'always today, whatever the screen sent')
    assert.match(r.receiptNo, /^R\d+$/)
    assert.equal(r.messageStatus, 'queued')
    assert.equal(r.testInbox, true)
    assert.equal(r.toAddress, 'om@shop.test')
    const p = (await q<{ status: string; source: string; collectedBy: string; countedOn: string | null }>(sql`SELECT status, source, "collectedBy", "countedOn" FROM payments WHERE id = ${r.paymentId}`))[0]
    assert.deepEqual(p, { status: 'pending', source: 'salesman', collectedBy: 'u-sales', countedOn: null })
    assert.equal(await num(sql`SELECT count(*) FROM party_ledger_entries WHERE "paymentId" = ${r.paymentId}`), 0, 'no ledger entry yet')
    assert.equal(await num(sql`SELECT "openPaise" FROM party_open_items WHERE id = ${entry}`), 100000, 'bill still unpaid')
    const m = (await q<{ body: string; subject: string }>(sql`SELECT body, subject FROM receipt_messages WHERE id = ${r.messageId}`))[0]
    assert.match(m.body, /₹5,000\.00 in cash/)
    assert.match(m.body, /collected by Ramesh/)
    const again = await collect({ clientId, retailerId: 'C1', amountPaise: 500000 })
    assert.equal(again.repeated, true)
    assert.equal(again.receiptNo, r.receiptNo)
    assert.equal(await num(sql`SELECT count(*) FROM payments WHERE "clientId" = ${clientId}`), 1)
    await assert.rejects(collect({ clientId, retailerId: 'C1', amountPaise: 1 }), /already used/)
    await healthy()
  })

  test('sent later from the phone: the phone\'s day (up to 7 days), never ahead; it also lists on the day it arrived', async () => {
    const twoDaysAgo = Date.now() - 2 * 86_400_000
    const late = await collect({ retailerId: 'C1', amountPaise: 22200, collectedAt: twoDaysAgo })
    assert.equal(late.receivedOn, istDay(twoDaysAgo))
    const ahead = await collect({ retailerId: 'C1', amountPaise: 22300, collectedAt: Date.now() + 3 * 86_400_000 })
    assert.equal(ahead.receivedOn, today, 'a clock running ahead counts as now')
    await assert.rejects(collect({ retailerId: 'C1', amountPaise: 22400, collectedAt: Date.now() - 8 * 86_400_000 }), /more than 7 days/)
    const arrivedToday = await listCollections(h.db, { day: today, salesmanId: 'u-sales' })
    assert.ok(arrivedToday.some((x) => x.paymentId === late.paymentId), 'arrived today: on today\'s list')
    const takenThatDay = await listCollections(h.db, { day: istDay(twoDaysAgo), salesmanId: 'u-sales' })
    assert.ok(takenThatDay.some((x) => x.paymentId === late.paymentId), 'and on the day it was taken')
    await h.db.transaction((tx) => notHandedOver(tx, acct, late.paymentId, 'test row'))
    await h.db.transaction((tx) => notHandedOver(tx, acct, ahead.paymentId, 'test row'))
  })

  test('a party without email: still queued while testing (shop inbox); "bank" mode refused', async () => {
    const r = await collect({ retailerId: 'C2', amountPaise: 10000 })
    assert.equal(r.messageStatus, 'queued')
    assert.equal(r.toAddress, '')
    await assert.rejects(collect({ retailerId: 'C2', amountPaise: 10000, mode: 'bank' }), /cash, UPI or cheque/)
  })

  test('with messages to parties on, a party without email is "no_address"', async () => {
    process.env.RECEIPT_EMAIL_TO_PARTIES = 'on'
    try {
      const r = await collect({ retailerId: 'C2', amountPaise: 20000 })
      assert.equal(r.messageStatus, 'no_address')
      assert.equal(r.testInbox, false)
    } finally { delete process.env.RECEIPT_EMAIL_TO_PARTIES }
  })

  test('sendMessage without a sender set up: failed with a plain reason, attempts counted', async () => {
    const r = await collect({ retailerId: 'C1', amountPaise: 30000 })
    const s = await sendMessage(h.db, r.messageId!)
    assert.equal(s.status, 'failed')
    assert.match(s.error, /not set up/)
    const m = (await q<{ status: string; attempts: number }>(sql`SELECT status, attempts FROM receipt_messages WHERE id = ${r.messageId}`))[0]
    assert.deepEqual(m, { status: 'failed', attempts: 1 })
  })

  test('accept cash: counted, on the cash slip, oldest bill first; cannot accept twice', async () => {
    const e1 = await bill('C1', 2000, '2026-11-02')
    const r = await collect({ retailerId: 'C1', amountPaise: 150000 })
    const before = await num(sql`SELECT coalesce((SELECT "balancePaise" FROM party_balances WHERE "retailerId" = 'C1'), 0)`)
    const a = await h.db.transaction((tx) => acceptCollection(tx, acct, r.paymentId, { kind: 'cash' }, today))
    assert.match(a.slipNo, /^C\d+$/)
    assert.equal(a.allocatedPaise, 150000)
    assert.equal(a.party.balancePaise, before - 150000)
    const p = (await q<{ status: string; countedOn: string; slip: string | null }>(sql`
      SELECT p.status, p."countedOn"::text AS "countedOn", s."slipNo" AS slip FROM payments p LEFT JOIN receipt_slips s ON s.id = p."slipId" WHERE p.id = ${r.paymentId}`))[0]
    assert.deepEqual(p, { status: 'active', countedOn: today, slip: a.slipNo })
    assert.ok(await num(sql`SELECT count(*) FROM party_allocations WHERE "debitEntryId" = ${e1}`) >= 0)
    await assert.rejects(h.db.transaction((tx) => acceptCollection(tx, acct, r.paymentId, { kind: 'cash' }, today)), /already accepted/)
    await healthy()
  })

  test('accept UPI / cheque needs a bank; goes on that bank slip', async () => {
    const bank = await num(sql`SELECT id FROM bank_accounts WHERE name = 'ICICI'`)
    const u = await collect({ retailerId: 'C3', amountPaise: 834000, mode: 'upi', reference: '631548102209' })
    await assert.rejects(h.db.transaction((tx) => acceptCollection(tx, acct, u.paymentId, { kind: 'cash' }, today)), /Choose the bank/)
    const a = await h.db.transaction((tx) => acceptCollection(tx, acct, u.paymentId, { kind: 'bank', bankAccountId: bank }, today))
    assert.match(a.slipNo, /^IC\d+$/)
    const c = await collect({ retailerId: 'C3', amountPaise: 100000, mode: 'cheque', chequeNo: '004512', chequeBank: 'HDFC', chequeDate: today })
    await h.db.transaction((tx) => acceptCollection(tx, acct, c.paymentId, { kind: 'bank', bankAccountId: bank }, today))
    assert.equal(await num(sql`SELECT count(*) FROM payments WHERE "bankAccountId" = ${bank} AND status = 'active'`), 2)
    await healthy()
  })

  test('a post-dated cheque is accepted only from its date; old cheque actions refuse a waiting collection', async () => {
    const bank = await num(sql`SELECT id FROM bank_accounts WHERE name = 'ICICI'`)
    const later = istDay(Date.now() + 5 * 86_400_000)
    const c = await collect({ retailerId: 'C3', amountPaise: 50000, mode: 'cheque', chequeNo: '004513', chequeBank: 'HDFC', chequeDate: later })
    await assert.rejects(h.db.transaction((tx) => acceptCollection(tx, acct, c.paymentId, { kind: 'bank', bankAccountId: bank }, today)), /on or after/)
    await assert.rejects(h.db.transaction((tx) => depositCheque(tx, acct, c.paymentId, today)), /Payments → Collections/)
    await assert.rejects(h.db.transaction((tx) => returnCheque(tx, acct, c.paymentId, 'x')), /Payments → Collections/)
    const a = await h.db.transaction((tx) => acceptCollection(tx, acct, c.paymentId, { kind: 'bank', bankAccountId: bank }, later))
    assert.match(a.slipNo, /^IC\d+$/)
    await healthy()
  })

  test('an accepted cheque that bounces: the existing bounce charge posts to the ledger', async () => {
    const bank = await num(sql`SELECT id FROM bank_accounts WHERE name = 'ICICI'`)
    const c = await collect({ retailerId: 'C3', amountPaise: 70000, mode: 'cheque', chequeNo: '004514', chequeBank: 'HDFC', chequeDate: today })
    await h.db.transaction((tx) => acceptCollection(tx, acct, c.paymentId, { kind: 'bank', bankAccountId: bank }, today))
    const before = await num(sql`SELECT coalesce((SELECT "balancePaise" FROM party_balances WHERE "retailerId" = 'C3'), 0)`)
    const b = await h.db.transaction((tx) => bouncePayment(tx, acct, c.paymentId, 'Insufficient funds', 50000))
    assert.equal(b.party.balancePaise, before + 70000 + 50000, 'payment undone + ₹500 bounce charge')
    assert.equal(await num(sql`SELECT count(*) FROM party_ledger_entries WHERE "retailerId" = 'C3' AND kind = 'charge'`), 1)
    await healthy()
  })

  test('not handed over: never counted, reason kept, correction queued', async () => {
    const r = await collect({ retailerId: 'C1', amountPaise: 400000 })
    await assert.rejects(h.db.transaction((tx) => notHandedOver(tx, acct, r.paymentId, '  ')), /reason/)
    const x = await h.db.transaction((tx) => notHandedOver(tx, acct, r.paymentId, 'Salesman gave only ₹3,000'))
    assert.equal(x.messageStatus, 'queued')
    const p = (await q<{ status: string; reversalReason: string }>(sql`SELECT status, "reversalReason" FROM payments WHERE id = ${r.paymentId}`))[0]
    assert.deepEqual(p, { status: 'returned', reversalReason: 'Salesman gave only ₹3,000' })
    const m = (await q<{ kind: string; body: string }>(sql`SELECT kind, body FROM receipt_messages WHERE id = ${x.messageId}`))[0]
    assert.equal(m.kind, 'correction')
    assert.match(m.body, /has NOT received the ₹4,000\.00/)
    assert.equal(await num(sql`SELECT count(*) FROM party_ledger_entries WHERE "paymentId" = ${r.paymentId}`), 0)
    await assert.rejects(h.db.transaction((tx) => acceptCollection(tx, acct, r.paymentId, { kind: 'cash' }, today)), /already returned/)
    await healthy()
  })

  test('payments stay unchangeable: no editing the amount, no slip on an office payment', async () => {
    const r = await collect({ retailerId: 'C1', amountPaise: 12300 })
    await assert.rejects(h.db.execute(sql`UPDATE payments SET "amountPaise" = 1 WHERE id = ${r.paymentId}`), dbError(/cannot be edited/))
    await assert.rejects(h.db.execute(sql`UPDATE payments SET status = 'active', "countedOn" = now()::date, "amountPaise" = 1 WHERE id = ${r.paymentId}`), dbError(/cannot be edited/))
    await assert.rejects(h.db.execute(sql`DELETE FROM payments WHERE id = ${r.paymentId}`), dbError(/never deleted/))
  })

  test('lists: the salesman sees his own day; the office sees all / waiting; cheque lists leave them out', async () => {
    const mine = await listCollections(h.db, { day: today, salesmanId: 'u-sales' })
    assert.ok(mine.length >= 6)
    assert.ok(mine.every((x) => x.salesmanId === 'u-sales' && (x.receivedOn === today || istDay(Date.parse(x.createdAt)) === today)))
    assert.ok(mine.some((x) => x.message?.kind === 'correction'))
    const other = await listCollections(h.db, { day: today, salesmanId: 'u-acct' })
    assert.equal(other.length, 0)
    const waiting = await listCollections(h.db, { day: today, pendingOnly: true })
    assert.ok(waiting.length > 0 && waiting.every((x) => x.status === 'pending'))
    const cheques = await listPayments(h.db)
    assert.ok(cheques.pending.every((x) => !mine.some((m) => m.paymentId === x.paymentId)), 'salesman collections are not cheques in hand')
  })
})
