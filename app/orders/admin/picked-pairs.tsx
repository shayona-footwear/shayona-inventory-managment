'use client'

// Orders → Picker (owner, 10 Dec 2026): back as a tab, but it only shows the pairs each picker
// picked — no packing queue, no assigning (pickers pick from the printed order and the biller names
// them on the bill, 7 Dec 2026). Pairs = pairs on the ACTIVE bills that name the picker, by bill date
// (lib/reports/pickers.ts, the same figures as Reports → Pickers; pay stays in Reports).
// Requests: 1 when the tab opens or the period changes (GET /api/reports?view=pickers, 1 query),
// 1 more when a picker's row is opened for its bills. Nothing polls; Refresh asks again.

import { Fragment, useEffect, useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { istToday, periodRange, rangeText, type Period } from '@/lib/reports/periods'
import type { PickerBill, PickerReport } from '@/lib/reports/pickers'
import { divisionLabel } from '@/lib/reports/sales-labels'
import { PeriodBar, card, getJson, n } from '@/components/reports/shared'

const NO_PICKER = 'none' // same value as lib/reports/pickers.ts (server-only module)

export function PickedPairs() {
  const today = useMemo(() => istToday(), [])
  const [period, setPeriod] = useState<Period>('today')
  const [custom, setCustom] = useState(() => ({ from: today, to: today }))
  const range = useMemo(() => periodRange(period, today, custom), [period, today, custom])
  const [data, setData] = useState<PickerReport | null>(null)
  const [shown, setShown] = useState({ from: range.from, to: range.to })
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [reload, setReload] = useState(0)
  const [open, setOpen] = useState<string | null>(null)
  const qs = new URLSearchParams({ from: range.from, to: range.to }).toString()

  useEffect(() => {
    const ctl = new AbortController()
    const t = setTimeout(async () => {
      setLoading(true); setErr('')
      try {
        const rep = await getJson<PickerReport>(`/api/reports?view=pickers&${qs}`, ctl.signal)
        setData(rep); setShown({ from: range.from, to: range.to }); setOpen(null)
      } catch (e) {
        if (!ctl.signal.aborted) setErr(e instanceof Error ? e.message : 'Could not load.')
      } finally { if (!ctl.signal.aborted) setLoading(false) }
    }, period === 'custom' ? 400 : 0)
    return () => { clearTimeout(t); ctl.abort() }
  }, [qs, reload]) // qs changes exactly when the period changes

  const shownQs = new URLSearchParams(shown).toString()
  const pickers = data ? data.rows.filter((r) => r.pickerId !== NO_PICKER).length : 0

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <PeriodBar period={period} onPeriod={setPeriod} custom={custom} onCustom={setCustom} today={today} idPrefix="picked" />
        <span className="flex-1" />
        <button type="button" onClick={() => setReload((x) => x + 1)} disabled={loading}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-sm font-medium hover:bg-muted active:scale-95 disabled:opacity-60">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden /> Refresh
        </button>
      </div>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {rangeText(shown.from, shown.to)} · pairs on bills that name the picker, by bill date
        {loading && <span className="ml-2 font-medium text-foreground">Loading…</span>}
      </p>
      {err && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {err}<button type="button" onClick={() => setReload((x) => x + 1)} className="font-semibold underline">Try again</button>
        </div>
      )}

      {!data && loading && (
        <div className="space-y-3 animate-pulse" aria-busy="true" aria-label="Loading">
          <div className="grid grid-cols-3 gap-3">{[0, 1, 2].map((i) => <div key={i} className="h-20 rounded-xl bg-muted" />)}</div>
          {[0, 1, 2].map((i) => <div key={i} className="h-12 rounded-xl bg-muted" />)}
        </div>
      )}

      {data && (
        <div className={`space-y-4 transition-opacity ${loading ? 'opacity-60' : ''}`}>
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            <Stat label="Pairs picked" value={n(data.totals.pairs)} sub={`${n(pickers)} ${pickers === 1 ? 'picker' : 'pickers'}`} />
            <Stat label="Bills" value={n(data.totals.bills)} sub="orders and direct bills" />
            <Stat label="Sets" value={n(data.totals.sets)} sub="as on the pick list" />
          </div>

          <section className={card}>
            <h2 className="border-b border-border px-4 py-3 text-sm font-bold">Pickers · tap a row for its bills</h2>
            {data.rows.length === 0 ? <p className="p-4 text-sm text-muted-foreground">No bills in this period.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-xs text-muted-foreground">
                    <th className="px-4 py-2 font-semibold">Picker</th>
                    <th className="px-3 py-2 text-right font-semibold">Pairs</th>
                    <th className="px-3 py-2 text-right font-semibold">Bills</th>
                    <th className="px-3 py-2 text-right font-semibold">Sets</th>
                    {data.divisions.map((d) => <th key={d || 'other'} className="hidden px-3 py-2 text-right font-semibold sm:table-cell">{divisionLabel(d)}</th>)}
                  </tr></thead>
                  <tbody className="tabular-nums">
                    {data.rows.map((r) => {
                      const isOpen = open === r.pickerId
                      return (
                        <Fragment key={r.pickerId}>
                          <tr className={`cursor-pointer border-t border-border hover:bg-muted/50 ${isOpen ? 'bg-muted/40' : ''}`} onClick={() => setOpen(isOpen ? null : r.pickerId)}>
                            <td className="px-4 py-2.5">
                              <button type="button" aria-expanded={isOpen} className="text-left font-semibold">
                                {isOpen ? '▾' : '▸'} {r.name}
                              </button>
                              {r.pickerId === NO_PICKER && <span className="block text-xs text-amber-700 dark:text-amber-400">The bill names no picker</span>}
                            </td>
                            <td className="px-3 py-2.5 text-right text-base font-bold">{n(r.pairs)}</td>
                            <td className="px-3 py-2.5 text-right">{n(r.bills)}</td>
                            <td className="px-3 py-2.5 text-right">{r.sets ? n(r.sets) : '—'}</td>
                            {data.divisions.map((d) => <td key={d || 'other'} className="hidden px-3 py-2.5 text-right text-muted-foreground sm:table-cell">{r.divisions[d] ? n(r.divisions[d]) : '—'}</td>)}
                          </tr>
                          {isOpen && (
                            <tr className="border-t border-border bg-muted/20">
                              <td colSpan={4 + data.divisions.length} className="px-4 py-2"><PickerBills pickerId={r.pickerId} qs={shownQs} /></td>
                            </tr>
                          )}
                        </Fragment>
                      )
                    })}
                    <tr className="border-t-2 border-border font-bold">
                      <td className="px-4 py-2.5">Total</td>
                      <td className="px-3 py-2.5 text-right text-base">{n(data.totals.pairs)}</td>
                      <td className="px-3 py-2.5 text-right">{n(data.totals.bills)}</td>
                      <td className="px-3 py-2.5 text-right">{n(data.totals.sets)}</td>
                      {data.divisions.map((d) => <td key={d || 'other'} className="hidden px-3 py-2.5 text-right sm:table-cell">{n(data.rows.reduce((t, r) => t + (r.divisions[d] ?? 0), 0))}</td>)}
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <p className="text-xs text-muted-foreground">Cancelled bills do not count; an edited bill counts its final pairs. Pay is in Reports → Pickers.</p>
        </div>
      )}
    </div>
  )
}

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className={`${card} min-w-0 px-3 py-3 sm:px-4`}>
      <p className="truncate text-xs font-medium text-muted-foreground">{label}</p>
      <p className="mt-1 truncate text-xl font-bold tabular-nums sm:text-2xl">{value}</p>
      <p className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</p>
    </div>
  )
}

/** One picker's bills, loaded when the row is opened (1 request). Pairs only, no pay. */
function PickerBills({ pickerId, qs }: { pickerId: string; qs: string }) {
  const [bills, setBills] = useState<PickerBill[] | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    const ctl = new AbortController()
    getJson<PickerReport>(`/api/reports?view=pickers&${qs}&picker=${encodeURIComponent(pickerId)}`, ctl.signal)
      .then((r) => setBills(r.bills ?? []))
      .catch((e) => { if (!ctl.signal.aborted) setErr(e instanceof Error ? e.message : 'Could not load.') })
    return () => ctl.abort()
  }, [pickerId, qs])
  if (err) return <p role="alert" className="text-sm text-red-700 dark:text-red-400">{err}</p>
  if (!bills) return <p className="text-sm text-muted-foreground">Loading bills…</p>
  if (bills.length === 0) return <p className="text-sm text-muted-foreground">No bills.</p>
  return (
    <div className="max-h-80 overflow-auto">
      <table className="w-full text-sm tabular-nums">
        <thead><tr className="text-left text-xs text-muted-foreground">
          <th className="py-1 pr-3 font-semibold">Date</th><th className="py-1 pr-3 font-semibold">Bill</th>
          <th className="hidden py-1 pr-3 font-semibold sm:table-cell">Order</th>
          <th className="py-1 pr-3 font-semibold">Party</th><th className="py-1 pr-3 text-right font-semibold">Pairs</th>
          <th className="py-1 text-right font-semibold">Sets</th>
        </tr></thead>
        <tbody>
          {bills.map((b) => (
            <tr key={b.billId} className="border-t border-border">
              <td className="py-1 pr-3 whitespace-nowrap">{b.billDate}</td>
              <td className="py-1 pr-3 font-semibold">{b.billNo}{b.direct && <span className="ml-1 rounded bg-muted px-1 text-[10px] font-medium text-muted-foreground">direct</span>}</td>
              <td className="hidden py-1 pr-3 text-muted-foreground sm:table-cell">{b.orderNumber}</td>
              <td className="py-1 pr-3">{b.party}{b.with?.length ? <span className="block text-xs text-sky-700 dark:text-sky-400">Shared with {b.with.join(', ')}</span> : null}</td>
              <td className="py-1 pr-3 text-right font-semibold">{n(b.pairs)}</td>
              <td className="py-1 text-right">{b.sets ? n(b.sets) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
