'use client'

// "My work" on the picker's Home screen (owner, 1 Dec 2026; today + this month, 7 Dec 2026): the
// picker's OWN billed pairs and pay — never anyone else's. Pay = billed pairs × rate per pair on the
// bill date (lib/reports/pickers.ts). The figures come with the page (1 query); Refresh asks again
// (1 query). Nothing polls.

import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { MyWork, WorkTotals } from '@/lib/reports/pickers'

const rs2 = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const monthName = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleString('en-IN', { month: 'long', timeZone: 'UTC' })

export function MyWorkCard({ work, large = false }: { work: MyWork | null; large?: boolean }) {
  const [w, setW] = useState(work)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function refresh() {
    setBusy(true); setError('')
    try {
      const r = await fetch('/api/reports?view=my-work', { cache: 'no-store' })
      if (!r.ok) throw new Error()
      setW(await r.json() as MyWork)
    } catch {
      setError('Could not load. Check the internet and tap Refresh again.')
    } finally {
      setBusy(false)
    }
  }

  const box = (label: string, x: WorkTotals) => (
    <div className={`min-w-0 rounded-2xl border border-border bg-card ${large ? 'px-4 py-4' : 'px-3 py-2'}`}>
      <p className={`${large ? 'text-sm' : 'text-[11px]'} font-medium text-muted-foreground`}>{label}</p>
      <p className={`${large ? 'mt-1 text-3xl' : 'text-lg'} font-bold tabular-nums text-foreground`}>{`${x.pairs.toLocaleString('en-IN')} pairs`}</p>
      <p className={`${large ? 'mt-0.5 text-2xl' : 'text-base'} font-semibold tabular-nums text-emerald-600 dark:text-emerald-400`}>{rs2(x.payPaise)}</p>
      <p className="text-xs text-muted-foreground tabular-nums">{`${x.bills} ${x.bills === 1 ? 'bill' : 'bills'}`}</p>
    </div>
  )

  return (
    <section aria-label="My work" className="w-full">
      {w ? (
        <div className={`grid gap-2 sm:gap-3 ${large ? 'grid-cols-1' : 'grid-cols-2'}`}>
          {box('Today', w.today)}
          {box(`This month (${monthName(w.monthFrom)})`, w.month)}
        </div>
      ) : !error && (
        <p className="rounded-2xl border border-border bg-card p-4 text-center text-sm text-muted-foreground">Could not load your figures. Tap Refresh.</p>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      <div className="mt-2 flex items-center justify-between gap-2">
        <p className="text-[11px] text-muted-foreground">{w ? `${rs2(w.ratePaise)} a pair · pairs on bills that name you as picker` : 'Pairs on bills that name you as picker'}</p>
        <button type="button" onClick={refresh} disabled={busy}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-muted active:scale-95 disabled:opacity-60">
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden /> {busy ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
    </section>
  )
}
