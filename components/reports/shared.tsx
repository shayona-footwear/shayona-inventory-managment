'use client'

// Pieces shared by the Reports tabs: money and number text, the JSON reader, the period buttons.

import { PERIODS, PERIOD_LABEL, type Period } from '@/lib/reports/periods'

export const inputCls = 'h-9 rounded-lg border border-border bg-background px-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring'
export const card = 'rounded-xl border border-border bg-card'

/** Whole rupees, Indian grouping: ₹18,42,560. */
export const rs = (paise: number) => `${paise < 0 ? '−' : ''}₹${Math.round(Math.abs(paise) / 100).toLocaleString('en-IN')}`
/** Rupees and paise: ₹1,552.50 (pay). */
export const rs2 = (paise: number) => `${paise < 0 ? '−' : ''}₹${(Math.abs(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
export const n = (v: number) => v.toLocaleString('en-IN')

export async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { cache: 'no-store', signal })
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((j as { error?: string }).error || 'Could not load. Check the connection.')
  return j as T
}

/** Period buttons, and two date boxes for "Pick dates". */
export function PeriodBar({ period, onPeriod, custom, onCustom, today, idPrefix }: {
  period: Period; onPeriod: (p: Period) => void
  custom: { from: string; to: string }; onCustom: (c: { from: string; to: string }) => void
  today: string; idPrefix: string
}) {
  return (
    <>
      <div role="group" aria-label="Period" className="flex flex-wrap gap-1.5">
        {PERIODS.map((p) => (
          <button key={p} type="button" aria-pressed={period === p} onClick={() => onPeriod(p)}
            className={`h-9 rounded-full border px-3 text-sm ${period === p ? 'border-primary bg-primary/10 font-semibold text-primary' : 'border-border bg-card hover:bg-muted'}`}>
            {PERIOD_LABEL[p]}
          </button>
        ))}
      </div>
      {period === 'custom' && (
        <div className="flex items-center gap-1.5 text-sm">
          <label className="sr-only" htmlFor={`${idPrefix}-from`}>From</label>
          <input id={`${idPrefix}-from`} type="date" value={custom.from} max={today} onChange={(e) => e.target.value && onCustom({ ...custom, from: e.target.value })} className={inputCls} />
          <span className="text-muted-foreground">to</span>
          <label className="sr-only" htmlFor={`${idPrefix}-to`}>To</label>
          <input id={`${idPrefix}-to`} type="date" value={custom.to} max={today} onChange={(e) => e.target.value && onCustom({ ...custom, to: e.target.value })} className={inputCls} />
        </div>
      )}
    </>
  )
}
