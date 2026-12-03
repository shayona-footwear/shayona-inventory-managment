// Picker pay per pair ("commission"; owner, 1 Dec 2026: ₹0.25 a pair, same for every picker, editable).
// Pure: safe on server and client. Kept as a list of steps in app_settings ('pickers.commission'):
// each step is a rate from a date on. A change adds a step from its date, so bills before that date
// keep the rate they were earned at — past pay never changes when the rate changes.

export const SETTING_PICKER_RATE = 'pickers.commission'

export interface RateStep { from: string; paise: number }

/** Before anyone sets a rate: ₹0.25 a pair. */
export const DEFAULT_RATES: RateStep[] = [{ from: '2000-01-01', paise: 25 }]

const ISO = /^\d{4}-\d{2}-\d{2}$/

/** The saved setting as clean steps, oldest first; anything unreadable falls back to the default. */
export function cleanRates(v: unknown): RateStep[] {
  const raw = (v as { steps?: unknown } | null)?.steps
  const steps = (Array.isArray(raw) ? raw : [])
    .map((s) => ({ from: String((s as RateStep)?.from ?? ''), paise: Number((s as RateStep)?.paise) }))
    .filter((s) => ISO.test(s.from) && Number.isInteger(s.paise) && s.paise >= 0 && s.paise <= 10_000)
    .sort((a, b) => a.from.localeCompare(b.from))
  return steps.length ? steps : DEFAULT_RATES
}

/** Rate (paise a pair) for a bill dated `day`. */
export function rateOn(steps: readonly RateStep[], day: string): number {
  let p = steps[0]?.paise ?? DEFAULT_RATES[0].paise
  for (const s of steps) if (s.from <= day) p = s.paise
  return p
}

/** "₹0.25" from typed rupees; throws a plain message. Up to ₹100 a pair, 2 decimals. */
export function parseRupees(typed: string): number {
  const t = String(typed ?? '').trim().replace(/^₹/, '')
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) throw new Error('Type the amount per pair, e.g. 0.25')
  const paise = Math.round(Number(t) * 100)
  if (paise > 10_000) throw new Error('That is more than ₹100 a pair. Check the amount.')
  return paise
}

/** A new rate from `from` on: later steps are replaced, earlier ones kept. */
export function withRate(steps: readonly RateStep[], from: string, paise: number): RateStep[] {
  if (!ISO.test(from) || from <= '2000-01-01') throw new Error('Choose the date the new rate starts.')
  return [...steps.filter((s) => s.from < from), { from, paise }]
}

export const rateText = (paise: number) => `₹${(paise / 100).toFixed(2)}`
