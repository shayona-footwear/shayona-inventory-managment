// Salesman collections and day sheets (migrations 0031, 0033): recorded as pending + a queued receipt;
// a retry records once; the phone's day; UPI / cheques are counted when their bank statement line is
// confirmed (then a bounce takes its charge); cash is counted when the salesman's deposit line is
// confirmed against his day sheet (cash − expenses + other firms' money); not handed over is never
// counted; waiting collections stay out of the cheque lists; payments stay unchangeable.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { freezeSaleBill } from '../../lib/billing/sale-bill'
import { istDay, listCollections, notHandedOver, recordCollection, sendMessage } from '../../lib/payments/collections'
import { addDayEntry, listDayEntries, listDaySheets, removeDayEntry } from '../../lib/payments/day-sheets'
import { confirmStatementLines, listStatementLines } from '../../lib/payments/statements'
import { listPayments } from '../../lib/payments/queries'
import { bouncePayment, recordPayment, returnCheque } from '../../lib/payments/payments'
import type { Actor } from '../../lib/db/types'

describe('salesman collections and day sheets (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  let n = 0, bank = 0, importId = 0
  const sales: Actor & { id: string } = { id: 'u-sales', name: 'Ramesh' }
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
    await h.db.transaction((tx) => freezeSaleBill(tx, acct, {
      orderId, source: 'invoice', lines: [{ mrp: rupees, qty: 1 }], lineDiscPct: 0, party: { retailerId, taxType: 'untaxed' }, billDate: date,
    }))
  }
  const collect = (input: Record<string, unknown>) => h.db.transaction((tx) => recordCollection(tx, sales, { clientId: randomUUID(), mode: 'cash', ...input }))
  const entry = (input: Record<string, unknown>) => h.db.transaction((tx) => addDayEntry(tx, sales, { clientId: randomUUID(), ...input }))
  /** A bank statement line (money in) on the test bank. */
  const line = async (creditPaise: number, txnDate: string, details: string, reference = '') => Number((await q<{ id: number }>(sql`
    INSERT INTO bank_statement_lines ("bankAccountId", "importId", "lineKey", "txnDate", details, reference, "creditPaise")
    VALUES (${bank}, ${importId}, ${randomUUID()}, ${txnDate}::date, ${details}, ${reference}, ${creditPaise}) RETURNING id`))[0].id)
  const confirm = (items: unknown) => h.db.transaction((tx) => confirmStatementLines(tx, acct, items))
  const status = async (id: number) => (await q<{ status: string; countedOn: string | null }>(sql`SELECT status, "countedOn"::text AS "countedOn" FROM payments WHERE id = ${id}`))[0]

  before(async () => {
    delete process.env.RECEIPT_EMAIL_TO_PARTIES
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-sales', 'Ramesh', 'rs@test.local', 'salesman'), ('u-acct', 'Accountant', 'ac@test.local', 'accountant')`)
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", "taxType", email) VALUES
      ('C1', 'Om Shoes', 'untaxed', 'om@shop.test'), ('C2', 'No Mail Shop', 'untaxed', ''), ('C3', 'Cheque Shop', 'untaxed', 'cq@shop.test'), ('C4', 'Cash Shop', 'untaxed', '')`)
    bank = Number((await q<{ id: number }>(sql`INSERT INTO bank_accounts (name, "slipPrefix") VALUES ('ICICI', 'IC') RETURNING id`))[0].id)
    importId = Number((await q<{ id: number }>(sql`INSERT INTO bank_statement_imports ("bankAccountId", "fileName", sha256) VALUES (${bank}, 'test.xlsx', 'x') RETURNING id`))[0].id)
  })
  after(async () => { await h?.close() })

  test('cash: pending (not counted), receipt queued to the shop inbox; a retry records once', async () => {
    const clientId = randomUUID()
    const r = await collect({ clientId, retailerId: 'C1', amountPaise: 500000, receivedOn: '2020-01-01' })
    assert.equal(r.receivedOn, today, 'the screen cannot choose the day')
    assert.match(r.receiptNo, /^R\d+$/)
    assert.equal(r.messageStatus, 'queued')
    assert.equal(r.testInbox, true)
    const p = (await q<{ status: string; source: string; collectedBy: string; countedOn: string | null }>(sql`SELECT status, source, "collectedBy", "countedOn" FROM payments WHERE id = ${r.paymentId}`))[0]
    assert.deepEqual(p, { status: 'pending', source: 'salesman', collectedBy: 'u-sales', countedOn: null })
    assert.equal(await num(sql`SELECT count(*) FROM party_ledger_entries WHERE "paymentId" = ${r.paymentId}`), 0, 'no ledger entry yet')
    const m = (await q<{ body: string }>(sql`SELECT body FROM receipt_messages WHERE id = ${r.messageId}`))[0]
    assert.match(m.body, /₹5,000\.00 in cash/)
    const again = await collect({ clientId, retailerId: 'C1', amountPaise: 500000 })
    assert.equal(again.repeated, true)
    assert.equal(again.receiptNo, r.receiptNo)
    await assert.rejects(collect({ clientId, retailerId: 'C1', amountPaise: 1 }), /already used/)
    await h.db.transaction((tx) => notHandedOver(tx, acct, r.paymentId, 'test row'))
  })

  test('sent later from the phone: the phone\'s day (up to 7 days), never ahead', async () => {
    const twoDaysAgo = Date.now() - 2 * 86_400_000
    const late = await collect({ retailerId: 'C1', amountPaise: 22200, collectedAt: twoDaysAgo })
    assert.equal(late.receivedOn, istDay(twoDaysAgo))
    const ahead = await collect({ retailerId: 'C1', amountPaise: 22300, collectedAt: Date.now() + 3 * 86_400_000 })
    assert.equal(ahead.receivedOn, today)
    await assert.rejects(collect({ retailerId: 'C1', amountPaise: 22400, collectedAt: Date.now() - 8 * 86_400_000 }), /more than 7 days/)
    assert.ok((await listCollections(h.db, { day: istDay(twoDaysAgo), salesmanId: 'u-sales' })).some((x) => x.paymentId === late.paymentId))
    await h.db.transaction((tx) => notHandedOver(tx, acct, late.paymentId, 'test row'))
    await h.db.transaction((tx) => notHandedOver(tx, acct, ahead.paymentId, 'test row'))
  })

  test('messages: no email while testing → shop inbox; with messages on → no_address; a failed send counts the attempt', async () => {
    const r = await collect({ retailerId: 'C2', amountPaise: 10000 })
    assert.equal(r.messageStatus, 'queued')
    await assert.rejects(collect({ retailerId: 'C2', amountPaise: 10000, mode: 'bank' }), /cash, UPI or cheque/)
    process.env.RECEIPT_EMAIL_TO_PARTIES = 'on'
    try {
      const x = await collect({ retailerId: 'C2', amountPaise: 20000 })
      assert.equal(x.messageStatus, 'no_address')
      await h.db.transaction((tx) => notHandedOver(tx, acct, x.paymentId, 'test row'))
    } finally { delete process.env.RECEIPT_EMAIL_TO_PARTIES }
    const s = await sendMessage(h.db, r.messageId!)
    assert.equal(s.status, 'failed')
    assert.match(s.error, /not set up/)
    await h.db.transaction((tx) => notHandedOver(tx, acct, r.paymentId, 'test row'))
  })

  test('UPI: suggested on its bank statement line (UTR in the line) and counted when the line is confirmed', async () => {
    await bill('C3', 10000, '2026-11-01')
    const u = await collect({ retailerId: 'C3', amountPaise: 834000, mode: 'upi', reference: '631548102209' })
    const lineId = await line(834000, today, 'UPI/631548102209/OM SHOES/okaxis', '631548102209')
    const l = (await listStatementLines(h.db, bank, 'review')).find((x) => x.id === lineId)!
    assert.deepEqual(l.typed.map((t) => [t.paymentId, t.strong]), [[u.paymentId, true]])
    assert.equal(l.exact, true, 'pre-ticked')
    await confirm([{ lineId, link: [u.paymentId] }])
    assert.deepEqual(await status(u.paymentId), { status: 'active', countedOn: today })
    assert.equal(await num(sql`SELECT count(*) FROM party_ledger_entries WHERE "paymentId" = ${u.paymentId} AND kind = 'payment'`), 1)
    assert.equal(await num(sql`SELECT "statementLineId" FROM payments WHERE id = ${u.paymentId}`), lineId)
    await healthy()
  })

  test('cheque: waiting until its statement line; the old cheque actions refuse it; a bounce takes its charge', async () => {
    const c = await collect({ retailerId: 'C3', amountPaise: 70000, mode: 'cheque', chequeNo: '004514', chequeBank: 'HDFC', chequeDate: today })
    await assert.rejects(h.db.transaction((tx) => returnCheque(tx, acct, c.paymentId, 'x')), /bank statement shows it/)
    assert.ok((await listPayments(h.db)).pending.every((x) => x.paymentId !== c.paymentId), 'not a cheque in hand')
    const lineId = await line(70000, today, 'BY CLG CHQ 004514 CHEQUE SHOP', '004514')
    await confirm([{ lineId, link: [c.paymentId] }])
    assert.equal((await status(c.paymentId)).status, 'active')
    const before = await num(sql`SELECT coalesce((SELECT "balancePaise" FROM party_balances WHERE "retailerId" = 'C3'), 0)`)
    const b = await h.db.transaction((tx) => bouncePayment(tx, acct, c.paymentId, 'Insufficient funds', 50000))
    assert.equal(b.party.balancePaise, before + 70000 + 50000, 'payment undone + ₹500 bounce charge')
    assert.equal(await num(sql`SELECT count(*) FROM party_ledger_entries WHERE "retailerId" = 'C3' AND kind = 'charge'`), 1)
    await healthy()
  })

  test('day sheet: cash − expenses + other firm = deposit; the deposit line counts the cash and closes the day', async () => {
    await bill('C4', 20000, '2026-11-01')
    const a = await collect({ retailerId: 'C4', amountPaise: 500000 })
    const b = await collect({ retailerId: 'C4', amountPaise: 300000 })
    const fuel = await entry({ kind: 'expense', label: 'Diesel / petrol', amountPaise: 50000 })
    await entry({ kind: 'expense', label: 'Food', amountPaise: 10000 })
    await entry({ kind: 'other_firm', label: 'Sai Traders', amountPaise: 200000 })
    const wrong = await entry({ kind: 'expense', label: 'Typo', amountPaise: 99900 })
    await h.db.transaction((tx) => removeDayEntry(tx, sales, wrong.id, { office: false }))
    await assert.rejects(entry({ kind: 'expense', label: '', amountPaise: 100 }), /what the expense was/)

    const [s] = await listDaySheets(h.db, { day: today, salesmanId: 'u-sales' })
    assert.equal(s.cashPaise, 800000)
    assert.equal(s.expensesPaise, 60000)
    assert.equal(s.otherPaise, 200000)
    assert.equal(s.toDepositPaise, 800000 - 60000 + 200000)
    assert.ok((await listDaySheets(h.db, { open: true })).some((x) => x.salesmanId === 'u-sales' && x.day === today), 'listed as not deposited')

    const wrongLine = await line(900000, today, 'BY CASH DEPOSIT')
    await assert.rejects(confirm([{ lineId: wrongLine, sheets: [{ salesmanId: 'u-sales', day: today }] }]), /come to ₹9400\.00, not ₹9000\.00/)
    const lineId = await line(940000, today, 'BY CASH DEPOSIT')
    const r = await confirm([{ lineId, sheets: [{ salesmanId: 'u-sales', day: today }] }])
    assert.equal(r.payments, 2, 'two cash collections counted')
    assert.equal((await status(a.paymentId)).status, 'active')
    assert.equal((await status(b.paymentId)).status, 'active')
    assert.equal(await num(sql`SELECT count(*) FROM salesman_day_entries WHERE "salesmanId" = 'u-sales' AND "depositId" IS NOT NULL`), 3)
    await assert.rejects(h.db.transaction((tx) => removeDayEntry(tx, sales, fuel.id, { office: true })), /part of a bank deposit/)
    const [after1] = await listDaySheets(h.db, { day: today, salesmanId: 'u-sales' })
    assert.equal(after1.toDepositPaise, 0)
    assert.deepEqual(after1.deposits.map((d) => [d.amountPaise, d.bank]), [[940000, 'ICICI']])
    assert.ok(!(await listDaySheets(h.db, { open: true })).some((x) => x.salesmanId === 'u-sales' && x.day === today))
    const entries = await listDayEntries(h.db, 'u-sales', today)
    assert.equal(entries.length, 3)
    assert.ok(entries.every((e) => e.deposited))
    await healthy()

    // Cash taken after the deposit opens the day again for the rest only.
    const later = await collect({ retailerId: 'C4', amountPaise: 120000 })
    const [after2] = await listDaySheets(h.db, { day: today, salesmanId: 'u-sales' })
    assert.equal(after2.toDepositPaise, 120000)
    const rest = await line(120000, today, 'BY CASH DEPOSIT')
    await confirm([{ lineId: rest, sheets: [{ salesmanId: 'u-sales', day: today }] }])
    assert.equal((await status(later.paymentId)).status, 'active')
    await assert.rejects(confirm([{ lineId: await line(100, today, 'BY CASH'), sheets: [{ salesmanId: 'u-sales', day: today }] }]), /Nothing is left to deposit/)
    await healthy()
  })

  test('not handed over: never counted, reason kept, correction queued', async () => {
    const r = await collect({ retailerId: 'C1', amountPaise: 400000 })
    await assert.rejects(h.db.transaction((tx) => notHandedOver(tx, acct, r.paymentId, '  ')), /reason/)
    const x = await h.db.transaction((tx) => notHandedOver(tx, acct, r.paymentId, 'Salesman gave only ₹3,000'))
    assert.equal(x.messageStatus, 'queued')
    const m = (await q<{ kind: string; body: string }>(sql`SELECT kind, body FROM receipt_messages WHERE id = ${x.messageId}`))[0]
    assert.equal(m.kind, 'correction')
    assert.match(m.body, /has NOT received the ₹4,000\.00/)
    assert.equal(await num(sql`SELECT count(*) FROM party_ledger_entries WHERE "paymentId" = ${r.paymentId}`), 0)
  })

  test('payments stay unchangeable; the office records cash only', async () => {
    const r = await collect({ retailerId: 'C1', amountPaise: 12300 })
    await assert.rejects(h.db.execute(sql`UPDATE payments SET "amountPaise" = 1 WHERE id = ${r.paymentId}`), dbError(/cannot be edited/))
    await assert.rejects(h.db.execute(sql`DELETE FROM payments WHERE id = ${r.paymentId}`), dbError(/never deleted/))
    await assert.rejects(h.db.transaction((tx) => recordPayment(tx, acct, { clientId: randomUUID(), retailerId: 'C1', receivedOn: today, mode: 'cheque', chequeNo: '1', chequeBank: 'X', chequeDate: today, amountPaise: 100 })), /cash or the bank/)
    const cash = await h.db.transaction((tx) => recordPayment(tx, acct, { clientId: randomUUID(), retailerId: 'C1', receivedOn: today, mode: 'cash', amountPaise: 100, into: { kind: 'cash' } }))
    assert.equal(cash.status, 'active')
    assert.match(cash.receiptNo, /^R\d+$/)
    await h.db.transaction((tx) => notHandedOver(tx, acct, r.paymentId, 'test row'))
  })
})
