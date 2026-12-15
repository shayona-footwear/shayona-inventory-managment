// Bills to the old ERP's accounts (lib/billing/accounts-mail.ts): the setting, a day's counts, a day
// sent by hand (one PDF, chosen series), and the evening run — bills made since the last email, edited
// and cancelled ones called out, a bill still being saved left for next time, a failed send kept.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { sql, type SQL } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { BillEmailError } from '../../lib/bill-email'
import { SETTING_ACCOUNTS_MAIL, dayCounts, getAccountsMail, runAccountsAuto, saveAccountsMail, sendDayToAccounts, type Deliver } from '../../lib/billing/accounts-mail'
import { istDay } from '../../lib/billing/bill-kind'

type Mail = Parameters<Deliver>[1]

describe('Accounts email (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const actor = { id: null, name: 'Test' }
  const sent: Mail[] = []
  const deliver: Deliver = async (_s, m) => { sent.push(m) }
  let n = 0

  /** A billed order with one line and its saved bill. kind: S = Shayona (R1), E = Sai (R2), W = walk-in. */
  const bill = async (kind: 'S' | 'E' | 'W', billDate: string, createdAt: SQL, cancel?: { at: SQL }) => {
    n += 1
    const no = `${kind}${n}`
    const retailerId = kind === 'S' ? 'R1' : kind === 'E' ? 'R2' : null
    const id = Number((await h.db.execute<{ id: number }>(sql`
      INSERT INTO orders ("orderNumber", "shopkeeperName", "retailerId", status, "billNo", "billedAt")
      VALUES (${`ORD-${no}`}, ${kind === 'W' ? 'Walk-in Ravi' : `Party ${kind}`}, ${retailerId}, 'billed', ${no}, now()) RETURNING id`)).rows[0].id)
    await h.db.execute(sql`INSERT INTO bill_lines ("orderId", "artNumber", mrp, qty, "lineDiscPct") VALUES (${id}, 'PUG183G', 1000, 1, 0)`)
    const gst = kind === 'S' ? 2500 : 0
    await h.db.execute(sql`
      INSERT INTO sale_bills ("orderId", "retailerId", "customerName", "paidMode", "billNo", "billDate", source, "taxType", "totalQty", "lineDiscPct",
        "grossPaise", "discountPct", "discountPaise", "taxablePaise", "cgstPaise", "sgstPaise", "grandTotalPaise", status, "cancelledAt", "cancelReason", "createdAt")
      VALUES (${id}, ${retailerId}, ${kind === 'W' ? 'Walk-in Ravi' : ''}, ${kind === 'W' ? 'cash' : null}, ${no}, ${billDate}::date, 'direct',
        ${kind === 'S' ? 'intra_state' : 'untaxed'}, 1, 0, 100000, 0, 0, 100000, ${gst}, ${gst}, ${100000 + 2 * gst},
        ${cancel ? 'cancelled' : 'active'}, ${cancel ? cancel.at : null}, ${cancel ? 'wrong party' : null}, ${createdAt})`)
    return { id, no }
  }
  /** Edit: the old copy cancelled at `at`, a new active copy made at `at`, same order and number. */
  const reissue = async (b: { id: number; no: string }, at: SQL) => {
    await h.db.execute(sql`UPDATE sale_bills SET status = 'cancelled', "cancelledAt" = ${at}, "cancelReason" = 'edited' WHERE "orderId" = ${b.id} AND status = 'active'`)
    await h.db.execute(sql`
      INSERT INTO sale_bills ("orderId", "retailerId", "billNo", "billDate", source, "taxType", "totalQty", "lineDiscPct", "grossPaise", "discountPct", "discountPaise", "taxablePaise", "cgstPaise", "sgstPaise", "grandTotalPaise", "createdAt")
      SELECT "orderId", "retailerId", "billNo", "billDate", source, "taxType", 2, 0, 200000, 0, 0, 200000, 5000, 5000, 210000, ${at} FROM sale_bills WHERE "orderId" = ${b.id} AND status = 'cancelled' LIMIT 1`)
  }
  const ago = (hours: number) => sql`now() - make_interval(mins => ${Math.round(hours * 60)})`

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", "taxType", gst) VALUES ('R1', 'Party S', 'intra_state', '24ABCDE1234F1Z5'), ('R2', 'Party E', 'untaxed', '')`)
  })
  after(async () => { await h?.close() })

  test('setting: bad address refused; automatic needs an address; turning it on starts from today', async () => {
    await assert.rejects(saveAccountsMail(h.db, actor, { to: 'not-an-email', auto: false }), BillEmailError)
    await assert.rejects(saveAccountsMail(h.db, actor, { to: '', auto: true }), /Enter the accounts email/)
    const s = await saveAccountsMail(h.db, actor, { to: 'Acc@Example.com, b@example.com', auto: true })
    assert.deepEqual(s.to, ['acc@example.com', 'b@example.com'])
    assert.equal(s.auto, true)
    assert.equal(s.sentUpTo, `${istDay()} 00:00:00+05:30`)
    // Saving again while on keeps the stopping point.
    await h.db.execute(sql`UPDATE app_settings SET value = jsonb_set(value, '{sentUpTo}', '"2026-01-01 00:00:00+05:30"') WHERE key = ${SETTING_ACCOUNTS_MAIL}`)
    assert.equal((await saveAccountsMail(h.db, actor, { to: 'acc@example.com', auto: true })).sentUpTo, '2026-01-01 00:00:00+05:30')
  })

  test('a day by hand: counts per series; one PDF with the series ticked, cancelled bills left out', async () => {
    await bill('S', '2026-12-10', ago(200)); await bill('S', '2026-12-10', ago(200)); await bill('E', '2026-12-10', ago(200)); await bill('W', '2026-12-10', ago(200))
    await bill('S', '2026-12-10', ago(200), { at: ago(199) })
    await bill('S', '2026-12-11', ago(200))
    const c = await dayCounts(h.db, '2026-12-10')
    assert.deepEqual(c.map((x) => [x.kind, x.bills, x.totalPaise]), [['shayona', 2, 210000], ['sai', 1, 100000], ['cash', 1, 100000]])

    sent.length = 0
    const r = await sendDayToAccounts(h.db, actor, { date: '2026-12-10', kinds: ['shayona', 'cash'] }, deliver)
    assert.equal(r.bills, 3)
    assert.equal(sent.length, 1)
    assert.deepEqual(sent[0].to, ['acc@example.com'])
    assert.match(sent[0].subject, /^Bills 10 Dec 2026 — 3 bills — /)
    assert.equal(sent[0].attachments?.length, 1)
    assert.equal(sent[0].attachments![0].filename, 'Bills-2026-12-10.pdf')
    assert.equal(sent[0].attachments![0].content.subarray(0, 5).toString(), '%PDF-')
    assert.doesNotMatch(sent[0].text, /\| Sai \|/)
    assert.equal((await getAccountsMail(h.db)).last?.bills, 3)
    await assert.rejects(sendDayToAccounts(h.db, actor, { date: '2026-12-12', kinds: ['shayona'] }, deliver), /No bills on that day/)
  })

  test('evening: bills made since the last email; edited and cancelled called out; a bill still saving waits', async () => {
    const since = (await h.db.execute<{ t: string }>(sql`SELECT (now() - interval '24 hours')::text AS t`)).rows[0].t
    await h.db.execute(sql`UPDATE app_settings SET value = jsonb_set(value, '{sentUpTo}', to_jsonb(${since}::text)) WHERE key = ${SETTING_ACCOUNTS_MAIL}`)
    const old = await bill('S', '2026-12-14', ago(30))                     // sent last time
    const fresh = await bill('E', '2026-12-15', ago(5))                    // new
    const edited = await bill('S', '2026-12-14', ago(30)); await reissue(edited, ago(6)) // sent, then edited
    const gone = await bill('S', '2026-12-14', ago(30), { at: ago(3) })    // sent, then cancelled
    const saving = await bill('W', '2026-12-15', sql`now()`)               // too new: next run

    sent.length = 0
    const r = await runAccountsAuto(h.db, deliver)
    assert.equal(r.status, 'sent')
    assert.equal(sent.length, 1)
    const text = sent[0].text
    assert.match(text, new RegExp(`${edited.no} \\(changed\\)`))
    assert.match(text, new RegExp(`\\n${fresh.no} \\|`))
    assert.doesNotMatch(text, new RegExp(`\\n${old.no} \\|`))
    assert.doesNotMatch(text, new RegExp(`\\n${saving.no} \\|`))
    assert.match(text, new RegExp(`Cancelled since the last email:\\n- Bill ${gone.no}, 14 Dec 2026, Party S, Rs\\. 1,050\\.00 \\(wrong party\\)`))
    assert.deepEqual(r.status === 'sent' && [r.bills, r.cancelled], [2, 1])
    const s = await getAccountsMail(h.db)
    assert.ok(s.sentUpTo && s.sentUpTo > since)
    assert.equal(s.last?.auto, true)

    // Again straight away: nothing new (the bill still saving is not two minutes old yet).
    sent.length = 0
    assert.equal((await runAccountsAuto(h.db, deliver)).status, 'nothing')
    assert.equal(sent.length, 0)
  })

  test('evening: a failed send keeps the stopping point and notes the problem', async () => {
    const before = (await h.db.execute<{ t: string }>(sql`SELECT (now() - interval '1 hour')::text AS t`)).rows[0].t
    await h.db.execute(sql`UPDATE app_settings SET value = jsonb_set(value, '{sentUpTo}', to_jsonb(${before}::text)) WHERE key = ${SETTING_ACCOUNTS_MAIL}`)
    await bill('S', '2026-12-15', ago(0.5))
    const r = await runAccountsAuto(h.db, async () => { throw new BillEmailError('Gmail refused the sign-in.') })
    assert.deepEqual(r, { status: 'failed', error: 'Gmail refused the sign-in.' })
    const s = await getAccountsMail(h.db)
    assert.equal(s.sentUpTo, before)
    assert.equal(s.last?.error, 'Gmail refused the sign-in.')
  })

  test('evening: switched off = no email', async () => {
    await saveAccountsMail(h.db, actor, { to: 'acc@example.com', auto: false })
    sent.length = 0
    assert.equal((await runAccountsAuto(h.db, deliver)).status, 'off')
    assert.equal(sent.length, 0)
  })
})
