// Reports period buttons and their comparison periods (lib/reports/periods.ts).

import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { checkRange, fyStart, istToday, periodRange, rangeText } from '../../lib/reports/periods'

describe('report periods', () => {
  const today = '2026-11-27' // a Friday

  test('this month = 1st to today, compared with the same days of last month', () => {
    const r = periodRange('month', today)
    assert.deepEqual([r.from, r.to, r.prevFrom, r.prevTo], ['2026-11-01', '2026-11-27', '2026-10-01', '2026-10-27'])
    assert.equal(r.compareText, '1–27 Oct 2026')
  })

  test('31 March compares with the last day of February, not 3 March', () => {
    const r = periodRange('month', '2026-03-31')
    assert.deepEqual([r.prevFrom, r.prevTo], ['2026-02-01', '2026-02-28'])
  })

  test('today compares with the same weekday last week (the shop is shut on Sundays)', () => {
    const r = periodRange('today', '2026-11-23')
    assert.deepEqual([r.from, r.to, r.prevFrom, r.prevTo], ['2026-11-23', '2026-11-23', '2026-11-16', '2026-11-16'])
  })

  test('this week starts on Monday', () => {
    const r = periodRange('week', today)
    assert.deepEqual([r.from, r.to, r.prevFrom, r.prevTo], ['2026-11-23', '2026-11-27', '2026-11-16', '2026-11-20'])
    assert.deepEqual([periodRange('week', '2026-11-29').from], ['2026-11-23']) // Sunday belongs to the week before it
  })

  test('last week = Monday to Sunday before this week (picker pay)', () => {
    const r = periodRange('lastWeek', today)
    assert.deepEqual([r.from, r.to, r.prevFrom, r.prevTo], ['2026-11-16', '2026-11-22', '2026-11-09', '2026-11-15'])
    assert.equal(periodRange('lastWeek', '2026-11-23').from, '2026-11-16') // on a Monday
  })

  test('last month = the whole month, compared with the month before; January wraps the year', () => {
    const r = periodRange('lastMonth', today)
    assert.deepEqual([r.from, r.to, r.prevFrom, r.prevTo], ['2026-10-01', '2026-10-31', '2026-09-01', '2026-09-30'])
    const j = periodRange('lastMonth', '2027-01-10')
    assert.deepEqual([j.from, j.to, j.prevFrom, j.prevTo], ['2026-12-01', '2026-12-31', '2026-11-01', '2026-11-30'])
  })

  test('this year = financial year from 1 April (owner), compared with the same dates last year', () => {
    assert.equal(fyStart('2026-11-27'), '2026-04-01')
    assert.equal(fyStart('2027-02-10'), '2026-04-01')
    assert.equal(fyStart('2026-04-01'), '2026-04-01')
    const r = periodRange('year', '2027-02-10')
    assert.deepEqual([r.from, r.to, r.prevFrom, r.prevTo], ['2026-04-01', '2027-02-10', '2025-04-01', '2026-02-10'])
  })

  test('picked dates: any order, compared with the same number of days just before', () => {
    const r = periodRange('custom', today, { from: '2026-11-20', to: '2026-11-11' })
    assert.deepEqual([r.from, r.to, r.prevFrom, r.prevTo], ['2026-11-11', '2026-11-20', '2026-11-01', '2026-11-10'])
  })

  test('India date: 23:00 UTC is already the next day in India', () => {
    assert.equal(istToday(new Date('2026-11-26T19:00:00Z')), '2026-11-27')
    assert.equal(istToday(new Date('2026-11-26T18:00:00Z')), '2026-11-26')
  })

  test('range text', () => {
    assert.equal(rangeText('2026-11-27', '2026-11-27'), '27 Nov 2026')
    assert.equal(rangeText('2026-10-28', '2026-11-03'), '28 Oct – 3 Nov 2026')
    assert.equal(rangeText('2026-04-01', '2027-02-10'), '1 Apr 2026 – 10 Feb 2027')
  })

  test('the server refuses bad or huge ranges', () => {
    assert.throws(() => checkRange({ from: 'x', to: '2026-11-01', prevFrom: '2026-10-01', prevTo: '2026-10-02' }), /Choose the dates/)
    assert.throws(() => checkRange({ from: '2026-11-02', to: '2026-11-01', prevFrom: '2026-10-01', prevTo: '2026-10-02' }), /after/)
    assert.throws(() => checkRange({ from: '2020-01-01', to: '2026-11-01', prevFrom: '2019-10-01', prevTo: '2019-10-02' }), /two years/)
    assert.equal(checkRange({ from: '2026-11-01', to: '2026-11-27', prevFrom: '2026-10-01', prevTo: '2026-10-27' }).compareText, '1–27 Oct 2026')
  })
})
