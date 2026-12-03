'use client'

// "My work" on the picker's Orders screen (owner, 1 Dec 2026): the picker's OWN billed pairs and pay
// this week and this month — never anyone else's. Pay = billed pairs × rate per pair on the bill
// date (lib/reports/pickers.ts). One request when the screen opens; nothing polls. Hidden for
// anyone who is not a picker (the server answers 403).

import { useEffect, useState } from 'react'
import type { MyWork } from '@/lib/reports/pickers'

const rs2 = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function MyWorkCard() {
  const [w, setW] = useState<MyWork | null>(null)
  useEffect(() => {
    const ctl = new AbortController()
    fetch('/api/reports?view=my-work', { cache: 'no-store', signal: ctl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (j) setW(j as MyWork) })
      .catch(() => { /* offline or not a picker: the card simply stays hidden */ })
    return () => ctl.abort()
  }, [])
  if (!w) return null
  const box = (label: string, x: MyWork['week']) => (
    <div className="min-w-0 rounded-xl border border-border bg-card px-3 py-2">
      <p className="text-[11px] font-medium text-muted-foreground">{label}</p>
      <p className="text-lg font-bold tabular-nums">{rs2(x.payPaise)}</p>
      <p className="text-xs text-muted-foreground tabular-nums">{x.pairs.toLocaleString('en-IN')} pairs · {x.bills} bill{x.bills === 1 ? '' : 's'}</p>
    </div>
  )
  return (
    <section aria-label="My work" className="mb-3">
      <div className="grid grid-cols-2 gap-2 sm:gap-3">
        {box('My pay this week', w.week)}
        {box('My pay this month', w.month)}
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground">{rs2(w.ratePaise)} a pair · pairs on billed orders you picked</p>
    </section>
  )
}
