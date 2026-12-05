'use client'

// Retailer shop size matrix (owner, 4 Dec 2026: "matrix like order"): the same layout as the staff
// New Order size matrix — per size the quick buttons 1–5, a Qty box for more, and the pairs — sized
// for fingers on a phone. Tapping the lit button again clears that size.

import { useState } from 'react'

const QUICK = [1, 2, 3, 4, 5]
const COLS = 'minmax(2.5rem,auto) repeat(5, minmax(0,3rem)) minmax(0,3.5rem) 2.25rem'

export function ShopSizeMatrix({ sizes, quantities, onChange }: {
  sizes: string[]
  quantities: Record<string, number>
  onChange: (next: Record<string, number>) => void
}) {
  // A size typed in the Qty box shows its number there even when it is 1–5.
  const [typed, setTyped] = useState<Record<string, boolean>>({})
  const set = (size: string, n: number) => onChange({ ...quantities, [size]: Math.min(999, Math.max(0, n)) })
  const total = sizes.reduce((t, s) => t + (quantities[s] ?? 0), 0)

  return (
    <div className="space-y-1" role="group" aria-label="Pairs per size">
      <div className="grid items-center gap-x-1.5" style={{ gridTemplateColumns: COLS }}>
        <span className="text-xs font-medium text-muted-foreground">Size</span>
        {QUICK.map((q) => <span key={q} className="text-center text-xs font-medium text-muted-foreground">{q}</span>)}
        <span className="text-center text-xs font-medium text-muted-foreground">Qty</span>
        <span className="text-center text-xs font-medium text-muted-foreground">=</span>
      </div>
      {sizes.map((s) => {
        const n = quantities[s] ?? 0
        const manual = !!typed[s]
        return (
          <div key={s} className="grid items-center gap-x-1.5" style={{ gridTemplateColumns: COLS }}>
            <span className="truncate text-base font-bold">{s}</span>
            {QUICK.map((q) => {
              const on = !manual && n === q
              return (
                <button key={q} type="button" aria-pressed={on} aria-label={`Size ${s}: ${q} pairs`}
                  onClick={() => { setTyped((t) => ({ ...t, [s]: false })); set(s, on ? 0 : q) }}
                  className={`h-10 w-full rounded-lg border text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${on
                    ? 'border-green-500 bg-green-500/10 text-green-700 dark:text-green-400'
                    : 'border-border bg-background text-muted-foreground active:bg-muted'}`}>
                  {q}
                </button>
              )
            })}
            <input type="text" inputMode="numeric" aria-label={`Size ${s}: pairs`} placeholder="0"
              value={manual ? (n || '') : (n > 5 ? n : '')}
              onFocus={() => setTyped((t) => ({ ...t, [s]: true }))}
              onChange={(e) => { setTyped((t) => ({ ...t, [s]: true })); set(s, parseInt(e.target.value.replace(/\D/g, '') || '0', 10)) }}
              className={`h-10 w-full rounded-lg border bg-background text-center text-sm font-semibold tabular-nums focus:outline-none focus:ring-2 focus:ring-ring ${(manual && n > 0) || n > 5
                ? 'border-green-500 text-green-700 dark:text-green-400' : 'border-border text-muted-foreground'}`} />
            <span className={`text-center text-sm font-bold tabular-nums ${n > 0 ? 'text-foreground' : 'text-muted-foreground'}`}>{n}</span>
          </div>
        )
      })}
      <div className="flex items-center justify-end gap-3 border-t border-border pt-2">
        <span className="text-sm text-muted-foreground">Pairs in this colour</span>
        <span className="text-xl font-bold tabular-nums">{total}</span>
      </div>
    </div>
  )
}
