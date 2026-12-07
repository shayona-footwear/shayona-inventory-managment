// Payments step 4 (migration 0017; docs/architecture/payments.md): money received, set against bills,
// cheques, early-payment discount, advance, reversals — and the balance always equals the ledger.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { cancelSaleBill, freezeSaleBill } from '../../lib/billing/sale-bill'
import {
  applyAdvance, bouncePayment, loadPartyForPayment, partySummary, recordPayment, returnCheque, reversePayment,
} from '../../lib/payments/payments'
import { listOutstanding, listPayments, partyStatement } from '../../lib/payments/queries'
import { applyOpenings, listOpenings, planOpenings, reverseOpening } from '../../lib/payments/opening'
import { creditStatus, enforceCredit } from '../../lib/payments/credit'
import { createDraft, generateDirectBill } from '../../lib/billing/bill-stock'
import type { Actor } from '../../lib/db/types'

describe('payments and the party ledger (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  let n = 0, bank = 0
  const acct: Actor = { id: 'u-acct', name: 'Accountant' }
  const q = async <T = Record<string, unknown>>(s: ReturnType<typeof sql>) => (await h.db.execute(s)).rows as T[]
  const num = async (s: ReturnType<typeof sql>) => Number(Object.values((await q(s))[0] ?? { x: 0 })[0])
  const dbError = (re: RegExp) => (e: Error) => re.test(String((e as { cause?: Error }).cause?.message ?? e.message))
  const healthy = async () => {
    assert.equal(await num(sql`SELECT count(*) FROM party_balance_mismatches`), 0, 'balance = sum of entries')
    assert.equal(await num(sql`SELECT count(*) FROM party_open_item_mismatches`), 0, 'unpaid − advance = balance')
  }
  /** A party bill of exactly `rupees` (one line, no line discount, untaxed so nothing is added), dated `date`. */
  const bill = async (retailerId: string, rupees: number, date: string) => {
    const orderId = Number((await q<{ id: number }>(sql`
      INSERT INTO orders ("orderNumber", "shopkeeperName", "retailerId", status) VALUES (${`ORD-P-${++n}`}, 'Shop', ${retailerId}, 'packed') RETURNING id`))[0].id)
    const b = await h.db.transaction((tx) => freezeSaleBill(tx, acct, {
      orderId, source: 'invoice', lines: [{ mrp: rupees, qty: 1 }], lineDiscPct: 0, party: { retailerId, taxType: 'untaxed' }, billDate: date,
    }))
    const entryId = await num(sql`SELECT id FROM party_ledger_entries WHERE "saleBillId" = ${b.saleBillId} AND kind = 'bill'`)
    return { orderId, saleBillId: b.saleBillId, entryId, total: b.totals.grandTotalPaise }
  }
  /** Cash at the office; UPI / bank / cheque come in on the bank (as the bank statement import records them). */
  const pay = (input: Record<string, unknown>) => h.db.transaction((tx) => recordPayment(tx, acct, {
    clientId: randomUUID(), receivedOn: '2026-11-20', mode: 'cash', ...input,
    into: input.into ?? ((input.mode ?? 'cash') === 'cash' ? { kind: 'cash' } : { kind: 'bank', bankAccountId: bank }),
  }))
  const unpaid = (entryId: number) => num(sql`SELECT coalesce((SELECT "openPaise" FROM party_open_items WHERE id = ${entryId}), 0)`)

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-acct', 'Accountant', 'ac@test.local', 'accountant'), ('u-pick', 'Picker', 'pk@test.local', 'picker')`)
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", "taxType", "earlyPayDiscountBp", "earlyPayDays") VALUES
      ('P1', 'Om Shoes', 'untaxed', NULL, NULL), ('P2', 'Early Payer', 'untaxed', 200, 30), ('P3', 'Cheque Party', 'untaxed', NULL, NULL),
      ('P4', 'Advance Party', 'untaxed', NULL, NULL), ('P5', 'Mistake Party', 'untaxed', NULL, NULL),
      ('P6', 'Ageing Traders', 'untaxed', NULL, NULL), ('P7', 'Old Dues', 'untaxed', NULL, NULL),
      ('P9', 'Advance Shop', 'untaxed', NULL, NULL), ('PH', 'Held Shop', 'untaxed', NULL, NULL)`)
    bank = await num(sql`INSERT INTO bank_accounts (name, "slipPrefix") VALUES ('SBI', 'SBI') RETURNING id`)
  })
  after(async () => { await h?.close() })

  test('cash: oldest bill first, part payment, receipt numbers; a retry records once', async () => {
    const a = await bill('P1', 1000, '2026-11-01'), b = await bill('P1', 500, '2026-11-05')
    const clientId = randomUUID()
    const r = await pay({ clientId, retailerId: 'P1', amountPaise: 120000 })
    assert.equal(r.status, 'active')
    assert.match(r.receiptNo, /^R\d+$/)
    assert.equal(r.allocatedPaise, 120000)
    assert.equal(await unpaid(a.entryId), 0)
    assert.equal(await unpaid(b.entryId), 30000) // ₹500 − ₹200
    assert.deepEqual(r.party, { retailerId: 'P1', balancePaise: 30000, unpaidPaise: 30000, advancePaise: 0 })
    // Same clientId again (double tap / retry): nothing new.
    const again = await pay({ clientId, retailerId: 'P1', amountPaise: 120000 })
    assert.equal(again.repeated, true)
    assert.equal(again.receiptNo, r.receiptNo)
    assert.equal(await num(sql`SELECT count(*) FROM payments WHERE "retailerId" = 'P1'`), 1)
    await assert.rejects(pay({ clientId, retailerId: 'P1', amountPaise: 1 }), /already used/)
    await healthy()
  })

  test('set against a chosen bill; more than unpaid or than received is refused', async () => {
    const a = await bill('P1', 300, '2026-11-02'), c = await bill('P1', 400, '2026-11-06')
    await assert.rejects(pay({ retailerId: 'P1', amountPaise: 50000, allocations: [{ entryId: c.entryId, amountPaise: 40001 }] }), /more is set against a bill/i)
    await assert.rejects(pay({ retailerId: 'P1', amountPaise: 10000, allocations: [{ entryId: c.entryId, amountPaise: 20000 }] }), /more is set against bills than/i)
    const r = await pay({ retailerId: 'P1', amountPaise: 50000, allocations: [{ entryId: c.entryId, amountPaise: 40000 }] })
    assert.equal(r.allocatedPaise, 40000)
    assert.equal(await unpaid(c.entryId), 0)
    assert.equal(await unpaid(a.entryId), 30000) // untouched: the rest is advance
    assert.equal(r.party.advancePaise, 10000)
    await healthy()
  })

  test('advance: more than owed waits as advance and goes to the next bill', async () => {
    const r = await pay({ retailerId: 'P4', amountPaise: 70000 })
    assert.deepEqual(r.party, { retailerId: 'P4', balancePaise: -70000, unpaidPaise: 0, advancePaise: 70000 })
    const next = await bill('P4', 1000, '2026-11-21')
    const used = await h.db.transaction((tx) => applyAdvance(tx, acct, 'P4', next.saleBillId))
    assert.equal(used, 70000)
    assert.equal(await unpaid(next.entryId), 30000)
    assert.deepEqual(await partySummary(h.db, 'P4'), { retailerId: 'P4', balancePaise: 30000, unpaidPaise: 30000, advancePaise: 0 })
    // A cancelled bill frees what was set against it: it becomes advance again.
    await h.db.transaction((tx) => cancelSaleBill(tx, acct, next.orderId, 'wrong party'))
    assert.deepEqual(await partySummary(h.db, 'P4'), { retailerId: 'P4', balancePaise: -70000, unpaidPaise: 0, advancePaise: 70000 })
    await healthy()
  })

  test('cheque: counted on its bank → bounced with a charge; an older cheque in hand can only be given back', async () => {
    const a = await bill('P3', 800, '2026-11-03')
    const chq = { retailerId: 'P3', mode: 'cheque', amountPaise: 80000, chequeNo: '000123', chequeBank: 'SBI', chequeDate: '2026-11-25' }
    await assert.rejects(pay({ ...chq, chequeNo: '' }), /cheque number/)
    await assert.rejects(pay({ ...chq, into: { kind: 'cash' } }), /Only cash is taken at the office/)
    await assert.rejects(h.db.transaction((tx) => recordPayment(tx, acct, { clientId: randomUUID(), receivedOn: '2026-11-26', ...chq })), /cash or the bank/)
    const r = await pay({ ...chq, receivedOn: '2026-11-26' })
    assert.equal(r.status, 'active')
    assert.equal(r.allocatedPaise, 80000)
    assert.equal(r.party.balancePaise, 0)
    assert.equal((await q<{ c: string }>(sql`SELECT "countedOn"::text c FROM payments WHERE id = ${r.paymentId}`))[0].c, '2026-11-26')
    const bounced = await h.db.transaction((tx) => bouncePayment(tx, acct, r.paymentId, 'insufficient funds', 50000))
    assert.equal(await unpaid(a.entryId), 80000) // the bill is unpaid again
    assert.equal(bounced.party.balancePaise, 130000) // bill + ₹500 charge
    await assert.rejects(h.db.transaction((tx) => bouncePayment(tx, acct, r.paymentId, 'again')), /not a deposited cheque/)
    // Payments are never edited or deleted.
    await assert.rejects(h.db.execute(sql`UPDATE payments SET "amountPaise" = 1 WHERE id = ${r.paymentId}`), dbError(/cannot be edited/))
    await assert.rejects(h.db.execute(sql`DELETE FROM payments WHERE id = ${r.paymentId}`), dbError(/never deleted/))
    // An older cheque in hand (entered before 6 Dec 2026) given back: never counted.
    const old = await num(sql`INSERT INTO payments ("clientId", "receiptNo", "retailerId", "receivedOn", mode, "amountPaise", "chequeNo", "chequeBank", "chequeDate", status)
      VALUES (${randomUUID()}, 'R-OLD-1', 'P3', '2026-11-20', 'cheque', 5000, '000124', 'SBI', '2026-11-20', 'pending') RETURNING id`)
    assert.ok((await listPayments(h.db)).pending.some((x) => x.paymentId === old), 'listed as waiting')
    await h.db.transaction((tx) => returnCheque(tx, acct, old, 'party took it back'))
    assert.equal((await partySummary(h.db, 'P3')).balancePaise, 130000)
    await assert.rejects(h.db.transaction((tx) => reversePayment(tx, acct, old, 'x')), /already returned/)
    await healthy()
  })

  test('early-payment discount: its own ledger entry against the bill; the payment settles the rest', async () => {
    const a = await bill('P2', 10000, '2026-11-10')
    const party = await loadPartyForPayment(h.db, 'P2')
    assert.equal(party?.earlyPayDiscountBp, 200)
    assert.equal(party?.open[0].taxablePaise, 1000000)
    await assert.rejects(pay({ retailerId: 'P2', amountPaise: 980000, discounts: [{ saleBillId: a.saleBillId, amountPaise: 1000001 }] }), /discount on bill/)
    const r = await pay({ retailerId: 'P2', amountPaise: 980000, discounts: [{ saleBillId: a.saleBillId, amountPaise: 20000 }] })
    assert.equal(r.discountPaise, 20000)
    assert.equal(await unpaid(a.entryId), 0)
    assert.equal(r.party.balancePaise, 0)
    const disc = await q<{ kind: string; amountPaise: string; saleBillId: string }>(sql`
      SELECT kind, "amountPaise", "saleBillId" FROM party_ledger_entries WHERE "paymentId" = ${r.paymentId} ORDER BY id`)
    assert.deepEqual(disc.map((x) => [x.kind, Number(x.amountPaise)]), [['discount', -20000], ['payment', -980000]])
    // Reversed by mistake: the discount comes off too, the bill is unpaid again.
    await h.db.transaction((tx) => reversePayment(tx, acct, r.paymentId, 'wrong party'))
    assert.equal(await unpaid(a.entryId), 1000000)
    assert.equal((await partySummary(h.db, 'P2')).balancePaise, 1000000)
    await healthy()
  })

  test('reversed payment needs a reason; bad input is refused', async () => {
    await bill('P5', 200, '2026-11-11')
    const r = await pay({ retailerId: 'P5', amountPaise: 20000, mode: 'upi', reference: 'UPI123' })
    await assert.rejects(h.db.transaction((tx) => reversePayment(tx, acct, r.paymentId, '  ')), /reason/)
    await assert.rejects(pay({ retailerId: 'NOPE', amountPaise: 100 }), /not in the retailer master/)
    await assert.rejects(pay({ retailerId: 'P5', amountPaise: 0 }), /more than ₹0/)
    await healthy()
  })

  test('screens: Outstanding ages what is unpaid; the statement carries a running balance', async () => {
    const ist = (d: number) => new Date(Date.now() + 5.5 * 3600_000 - d * 86_400_000).toISOString().slice(0, 10)
    await bill('P6', 300, ist(100)); await bill('P6', 200, ist(45)); await bill('P6', 100, ist(10))
    await pay({ retailerId: 'P6', amountPaise: 5000, receivedOn: ist(0) }) // oldest first: off the 100-day bill
    const out = await listOutstanding(h.db, { q: 'ageing' })
    assert.equal(out.total, 1)
    const r = out.rows[0]
    assert.deepEqual([r.balancePaise, r.age0, r.age30, r.age60, r.age90, r.oldestUnpaid], [55000, 10000, 20000, 0, 25000, ist(100)])
    assert.equal(out.sums.age90, 25000)
    assert.equal((await listOutstanding(h.db, { q: 'ageing', overdueOnly: true })).total, 1)
    const st = await partyStatement(h.db, 'P6', ist(50), ist(0))
    assert.equal(st?.openingPaise, 30000) // the 100-day bill, before the period
    assert.deepEqual(st?.entries.map((e) => [e.kind, e.runningPaise]), [['bill', 50000], ['bill', 60000], ['payment', 55000]])
    assert.equal(st?.closingPaise, 55000)
    assert.equal(st?.unpaid.length, 3)
    assert.equal(await partyStatement(h.db, 'NOPE', ist(5), ist(0)), null)
    const list = await listPayments(h.db, { q: 'Ageing' })
    assert.equal(list.recent.length, 1)
    await healthy()
  })

  test('opening balances: preview, save, same file again adds nothing, advance matched, reverse and re-enter', async () => {
    // An advance paid before the opening balances are entered.
    await pay({ retailerId: 'P7', amountPaise: 30000 })
    const rows = [
      { rowNumber: 2, party: 'old dues', date: '2026-04-01', amountPaise: 100000, billNo: 'A-1', note: '' },
      { rowNumber: 3, party: 'Old Dues', date: '2026-04-01', amountPaise: 50000, billNo: 'A-2', note: '' },
      { rowNumber: 4, party: 'Old Dues', date: '2026-04-01', amountPaise: 50000, billNo: 'A-2', note: '' }, // same row twice
      { rowNumber: 5, party: 'Nobody', date: '2026-04-01', amountPaise: 100, billNo: '', note: '' },
      { rowNumber: 6, party: 'Old Dues', date: '2026-04-01', amountPaise: 0, billNo: 'Z', note: '' }, // amount 0
      { rowNumber: 7, party: '', partyId: 'P9', date: '2026-04-01', amountPaise: -2500, billNo: '', note: 'advance' },
    ]
    const plan = await planOpenings(h.db, rows)
    assert.deepEqual(plan.rows.map((r) => r.status), ['ok', 'ok', 'error', 'error', 'error', 'ok'])
    assert.match(plan.rows[3].message, /not in the retailer master/)
    assert.match(plan.rows[4].message, /Amount is 0/)
    assert.deepEqual([plan.ok, plan.owedPaise, plan.advancePaise], [3, 150000, 2500])
    const r = await h.db.transaction((tx) => applyOpenings(tx, acct, plan.rows, { fileName: 'old.xlsx' }))
    assert.deepEqual([r.added, r.owedPaise, r.advancePaise, r.matchedPaise], [3, 150000, 2500, 30000])
    // The earlier advance went to the oldest opening bill.
    assert.deepEqual(await partySummary(h.db, 'P7'), { retailerId: 'P7', balancePaise: 120000, unpaidPaise: 120000, advancePaise: 0 })
    assert.equal((await partySummary(h.db, 'P9')).advancePaise, 2500)
    // The same file again: nothing new.
    const again = await planOpenings(h.db, rows)
    assert.deepEqual(again.rows.map((x) => x.status), ['duplicate', 'duplicate', 'error', 'error', 'error', 'duplicate'])
    assert.equal((await h.db.transaction((tx) => applyOpenings(tx, acct, again.rows))).added, 0)
    // A wrong row reversed (what was set against it freed), then entered again.
    const list = await listOpenings(h.db, 'old dues')
    assert.equal(list.count, 2)
    const a1 = list.rows.find((x) => x.refNo === 'A-1')!
    await assert.rejects(h.db.transaction((tx) => reverseOpening(tx, acct, a1.entryId, ' ')), /reason/)
    await h.db.transaction((tx) => reverseOpening(tx, acct, a1.entryId, 'typed twice'))
    assert.deepEqual(await partySummary(h.db, 'P7'), { retailerId: 'P7', balancePaise: 20000, unpaidPaise: 50000, advancePaise: 30000 })
    await assert.rejects(h.db.transaction((tx) => reverseOpening(tx, acct, a1.entryId, 'again')), /already reversed/)
    const re = await planOpenings(h.db, [rows[0]])
    assert.equal(re.rows[0].status, 'ok') // the reversed one does not block it
    assert.equal((await h.db.transaction((tx) => applyOpenings(tx, acct, re.rows))).added, 1)
    assert.equal(await num(sql`SELECT count(*) FROM party_ledger_entries WHERE "idempotencyKey" LIKE 'opening:P7:2026-04-01:A-1:100000%'`), 2)
    assert.equal((await partySummary(h.db, 'P7')).balancePaise, 120000)
    await healthy()
  })

  test('credit hold: unpaid past the credit days holds Direct bills unless an admin allows it', async () => {
    const ist = (d: number) => new Date(Date.now() + 5.5 * 3600_000 - d * 86_400_000).toISOString().slice(0, 10)
    await bill('PH', 400, ist(95))
    let s = await creditStatus(h.db, { name: 'held shop' })
    assert.deepEqual([s?.blocked, s?.creditDays, s?.overduePaise, s?.overdue[0].days], [true, 90, 40000, 95])
    // Its own credit days: 120 → not held yet.
    await h.db.execute(sql`UPDATE retailers SET "creditDays" = 120, "creditLimitPaise" = 10000 WHERE id = 'PH'`)
    s = await creditStatus(h.db, { retailerId: 'PH' })
    assert.deepEqual([s?.blocked, s?.overLimit], [false, true]) // over the limit only warns
    await h.db.execute(sql`UPDATE retailers SET "creditDays" = NULL WHERE id = 'PH'`)
    await assert.rejects(enforceCredit(h.db, { retailerId: 'PH' }, { allowed: false, requested: true }), /^Error: Credit hold: Held Shop has ₹400.00 unpaid for more than 90 days/)
    assert.equal((await enforceCredit(h.db, { retailerId: 'PH' }, { allowed: true, requested: true }))?.overduePaise, 40000)
    assert.equal(await enforceCredit(h.db, { retailerId: 'P5' }, { allowed: false, requested: false }), null) // not held
    const manual = [{ artNumber: 'FL-20', mrp: 239.5, qty: 1 }]
    const d1 = await createDraft(h.db, acct)
    await assert.rejects(generateDirectBill(h.db, acct, d1, { shopkeeperName: 'Held Shop', manualLines: manual }, { pickerId: 'u-pick' }), /Credit hold/)
    await assert.rejects(generateDirectBill(h.db, acct, d1, { shopkeeperName: 'Held Shop', manualLines: manual }, { pickerId: 'u-pick', credit: { allowed: false, requested: true } }), /Credit hold/)
    const ok = await generateDirectBill(h.db, acct, d1, { shopkeeperName: 'Held Shop', manualLines: manual }, { pickerId: 'u-pick', credit: { allowed: true, requested: true } })
    assert.ok(ok.billNo)
    assert.equal(await num(sql`SELECT count(*) FROM audit_events WHERE action = 'direct_bill.credit_override'`), 1)
    // Paying the old bill lifts the hold.
    await pay({ retailerId: 'PH', amountPaise: 40000 })
    assert.equal((await creditStatus(h.db, { retailerId: 'PH' }))?.blocked, false)
    await healthy()
  })
})
