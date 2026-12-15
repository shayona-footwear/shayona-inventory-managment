// Bills to the old ERP's accounts (lib/billing/bill-kind.ts, lib/billing/accounts-mail-text.ts):
// the series of a bill, the series asked for, India's date, and the email's subject / body / PDF name.

import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { billKindOf, cleanBillKinds, istDay } from '../../lib/billing/bill-kind'
import { accountsMailContent, datesText, pdfNameFor, seriesTotals, sortForAccounts, type AccountsBillRow } from '../../lib/billing/accounts-mail-text'

const row = (no: string, kind: AccountsBillRow['kind'], date = '2026-12-15', totalPaise = 100_00, extra: Partial<AccountsBillRow> = {}): AccountsBillRow =>
  ({ no, date, party: `Party ${no}`, gstin: kind === 'shayona' ? '24ABCDE1234F1Z5' : '', kind, pairs: 12, taxablePaise: totalPaise, gstPaise: 0, totalPaise, ...extra })

describe('bill series', () => {
  test('walk-in is Cash even though it has no GST; no GST with a party is Sai; else Shayona', () => {
    assert.equal(billKindOf({ taxType: 'untaxed', walkIn: true }), 'cash')
    assert.equal(billKindOf({ taxType: 'untaxed', walkIn: false }), 'sai')
    assert.equal(billKindOf({ taxType: 'intra_state', walkIn: false }), 'shayona')
    assert.equal(billKindOf({ taxType: 'inter_state', walkIn: false }), 'shayona')
  })
  test('series asked for: known ones in order; none or junk = all three', () => {
    assert.deepEqual(cleanBillKinds(['cash', 'sai', 'x']), ['sai', 'cash'])
    assert.deepEqual(cleanBillKinds([]), ['shayona', 'sai', 'cash'])
    assert.deepEqual(cleanBillKinds('cash'), ['shayona', 'sai', 'cash'])
  })
  test("India's date: 8 pm UTC is already the next day", () => {
    assert.equal(istDay(new Date('2026-12-15T20:00:00Z')), '2026-12-16')
    assert.equal(istDay(new Date('2026-12-15T18:29:00Z')), '2026-12-15')
  })
})

describe('accounts email', () => {
  test('bills in PDF order: Shayona, Sai, Cash; each by date, then as given', () => {
    const sorted = sortForAccounts([row('W1', 'cash'), row('E2', 'sai'), row('S5', 'shayona', '2026-12-15'), row('S3', 'shayona', '2026-12-14'), row('S6', 'shayona')])
    assert.deepEqual(sorted.map((b) => b.no), ['S3', 'S5', 'S6', 'E2', 'W1'])
  })
  test('totals per series, empty series left out', () => {
    assert.deepEqual(seriesTotals([row('S1', 'shayona', undefined, 500_00), row('S2', 'shayona', undefined, 250_50), row('W1', 'cash', undefined, 99_00)]), [
      { kind: 'shayona', bills: 2, pairs: 24, totalPaise: 750_50 },
      { kind: 'cash', bills: 1, pairs: 12, totalPaise: 99_00 },
    ])
  })
  test('one day: subject names the day and count; body lists every bill; PDF named by the day', () => {
    const m = accountsMailContent({ bills: [row('S1', 'shayona', undefined, 1234_56), row('E1', 'sai')], shopName: 'SHAYONA SHOE PALACE', contact: 'Ph 0261' })
    assert.equal(m.subject, 'Bills 15 Dec 2026 — 2 bills — SHAYONA SHOE PALACE')
    assert.match(m.text, /^Bills of 15 Dec 2026: 2, all in the attached PDF/)
    assert.match(m.text, /Shayona: 1 bills, 12 pairs, Rs\. 1,234\.56/)
    assert.match(m.text, /S1 \| 15 Dec 2026 \| Shayona \| Party S1 \| 24ABCDE1234F1Z5 \| 12/)
    assert.match(m.text, /E1 \| 15 Dec 2026 \| Sai \| Party E1 \| - \|/)
    assert.match(m.html, /<b>Shayona<\/b>/)
    assert.equal(pdfNameFor([row('S1', 'shayona')]), 'Bills-2026-12-15.pdf')
  })
  test('evening email over two days: changed and cancelled bills are called out', () => {
    const m = accountsMailContent({
      auto: true, shopName: 'SHOP',
      bills: [row('S9', 'shayona', '2026-12-15', 100_00, { changed: true }), row('S8', 'shayona', '2026-12-14')],
      cancelled: [{ no: 'S2', date: '2026-12-14', party: 'Om <Shoes>', totalPaise: 50_00, reason: 'wrong party' }],
    })
    assert.equal(m.subject, 'Bills 14 Dec 2026 – 15 Dec 2026 — 2 bills, 1 cancelled — SHOP')
    assert.match(m.text, /^Bills made since the last email: 2/)
    assert.match(m.text, /Changed after the last email \(the attached copy replaces it\): S9/)
    assert.match(m.text, /- Bill S2, 14 Dec 2026, Om <Shoes>, Rs\. 50\.00 \(wrong party\)/)
    assert.match(m.html, /Om &lt;Shoes&gt;/)
    assert.equal(pdfNameFor([row('a', 'cash', '2026-12-15'), row('b', 'cash', '2026-12-14')]), 'Bills-2026-12-14-to-2026-12-15.pdf')
  })
  test('only cancellations: no PDF bills, says so', () => {
    const m = accountsMailContent({ auto: true, shopName: 'SHOP', bills: [], cancelled: [{ no: 'S2', date: '2026-12-14', party: 'P', totalPaise: 1, reason: '' }] })
    assert.equal(m.subject, 'Bills 14 Dec 2026 — 0 bills, 1 cancelled — SHOP')
    assert.match(m.text, /^No new bills since the last email\./)
    assert.equal(datesText([]), '')
  })
})
