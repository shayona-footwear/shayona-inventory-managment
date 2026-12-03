// Reports: the period buttons and the period each one is compared with (owner, 27 Nov 2026).
// Pure: safe on server and client. Dates are YYYY-MM-DD business dates in India time.
// "This year" is the Indian financial year, 1 April – 31 March (owner).

export const PERIODS = ['today', 'week', 'lastWeek', 'month', 'lastMonth', 'year', 'custom'] as const
export type Period = (typeof PERIODS)[number]

export const PERIOD_LABEL: Record<Period, string> = {
  today: 'Today', week: 'This week', lastWeek: 'Last week', month: 'This month', lastMonth: 'Last month', year: 'This year (Apr–Mar)', custom: 'Pick dates',
}

export interface DateRange { from: string; to: string }
export interface PeriodRange extends DateRange { prevFrom: string; prevTo: string; compareText: string }

const ISO = /^\d{4}-\d{2}-\d{2}$/
export const isIsoDate = (s: unknown): s is string => typeof s === 'string' && ISO.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))

const toDate = (s: string) => new Date(`${s}T00:00:00Z`)
const iso = (d: Date) => d.toISOString().slice(0, 10)
export const addDays = (s: string, n: number) => { const d = toDate(s); d.setUTCDate(d.getUTCDate() + n); return iso(d) }
export const daysBetween = (a: string, b: string) => Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86_400_000)
const lastDayOfMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate() // m = 1..12
const ymd = (y: number, m: number, d: number) => iso(new Date(Date.UTC(y, m - 1, d)))

/** Today in India time. */
export function istToday(now: Date = new Date()): string {
  return iso(new Date(now.getTime() + 330 * 60_000))
}

/** Start of the financial year (1 April) that holds the date. */
export function fyStart(s: string): string {
  const y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7))
  return `${m >= 4 ? y : y - 1}-04-01`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "1–27 Nov 2026", "28 Oct – 3 Nov 2026", "27 Nov 2026". */
export function rangeText(from: string, to: string): string {
  const [fy, fm, fd] = from.split('-').map(Number), [ty, tm, td] = to.split('-').map(Number)
  if (from === to) return `${td} ${MONTHS[tm - 1]} ${ty}`
  if (fy === ty && fm === tm) return `${fd}–${td} ${MONTHS[tm - 1]} ${ty}`
  if (fy === ty) return `${fd} ${MONTHS[fm - 1]} – ${td} ${MONTHS[tm - 1]} ${ty}`
  return `${fd} ${MONTHS[fm - 1]} ${fy} – ${td} ${MONTHS[tm - 1]} ${ty}`
}

/** Same day-of-month a month earlier, clamped to that month's last day (31 Mar → 28/29 Feb). */
function monthBack(s: string, months = 1): string {
  let y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)) - months
  while (m < 1) { m += 12; y -= 1 }
  return ymd(y, m, Math.min(Number(s.slice(8, 10)), lastDayOfMonth(y, m)))
}

/**
 * The dates of a period button and what it is compared with.
 * today → the same weekday last week (the shop is shut on Sundays, so "yesterday" misleads);
 * this week (Mon–today) → the same days last week; last week (Mon–Sun) → the week before; this month (1st–today) → the same days of
 * last month; last month → the month before; this year → the same dates of last year;
 * picked dates → the same number of days just before.
 */
export function periodRange(period: Period, today: string, custom?: Partial<DateRange>): PeriodRange {
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7))
  let from: string, to: string, prevFrom: string, prevTo: string
  switch (period) {
    case 'today':
      from = to = today; prevFrom = prevTo = addDays(today, -7); break
    case 'week': {
      const dow = (toDate(today).getUTCDay() + 6) % 7 // Monday = 0
      from = addDays(today, -dow); to = today; prevFrom = addDays(from, -7); prevTo = addDays(to, -7); break
    }
    case 'lastWeek': { // Monday–Sunday before this week, compared with the week before it
      const dow = (toDate(today).getUTCDay() + 6) % 7
      from = addDays(today, -dow - 7); to = addDays(from, 6); prevFrom = addDays(from, -7); prevTo = addDays(to, -7); break
    }
    case 'month':
      from = ymd(y, m, 1); to = today; prevFrom = monthBack(from); prevTo = monthBack(today); break
    case 'lastMonth': {
      const ly = m === 1 ? y - 1 : y, lm = m === 1 ? 12 : m - 1
      from = ymd(ly, lm, 1); to = ymd(ly, lm, lastDayOfMonth(ly, lm))
      const py = lm === 1 ? ly - 1 : ly, pm = lm === 1 ? 12 : lm - 1
      prevFrom = ymd(py, pm, 1); prevTo = ymd(py, pm, lastDayOfMonth(py, pm)); break
    }
    case 'year':
      from = fyStart(today); to = today; prevFrom = monthBack(from, 12); prevTo = monthBack(today, 12); break
    default: {
      const a = isIsoDate(custom?.from) ? custom!.from! : today
      const b = isIsoDate(custom?.to) ? custom!.to! : a
      from = a <= b ? a : b; to = a <= b ? b : a
      const len = daysBetween(from, to) + 1
      prevTo = addDays(from, -1); prevFrom = addDays(prevTo, -(len - 1))
    }
  }
  return { from, to, prevFrom, prevTo, compareText: rangeText(prevFrom, prevTo) }
}

/** Longest range a report reads at once (keeps one query small on the free database). */
export const MAX_RANGE_DAYS = 800

/** Check dates sent to the server; throws a plain message. */
export function checkRange(r: Partial<PeriodRange>): PeriodRange {
  const { from, to, prevFrom, prevTo } = r
  if (!isIsoDate(from) || !isIsoDate(to) || !isIsoDate(prevFrom) || !isIsoDate(prevTo)) throw new Error('Choose the dates.')
  if (from > to || prevFrom > prevTo) throw new Error('The start date is after the end date.')
  if (daysBetween(from, to) > MAX_RANGE_DAYS || daysBetween(prevFrom, prevTo) > MAX_RANGE_DAYS) throw new Error('Choose at most two years at a time.')
  return { from, to, prevFrom, prevTo, compareText: rangeText(prevFrom, prevTo) }
}
