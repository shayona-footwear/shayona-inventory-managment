'use client'

// Stocktake report (owner, 10 Dec 2026): opened from Stocktake → More → Reports (/dashboard).
// One request per day chosen (GET /api/stocktake-report, one SQL statement). No polling: it reloads
// when the screen comes back into view (today only) or on Refresh. Bosses (admin, supervisor,
// accountant) see everyone; anyone else sees only their own scans.

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Download, Package, RefreshCw, WifiOff } from 'lucide-react'
import { PageHeader } from '@/app/orders/_components/shared'
import { PageNav } from '@/components/page-nav'
import { card, getJson, inputCls, n } from '@/components/reports/shared'
import type { ReportPerson, StocktakeReport } from '@/lib/inventory/stocktake-report'
import { hourSpan, hourText, istTime, minutesText, trendDays } from '@/lib/inventory/stocktake-report-format'
import { useOnline } from '@/lib/use-online'
import { StackedBars, type BarColumn, type BarSeries } from './stacked-bars'

const TREND_DAYS = 14
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const SLOTS = 8

type Measure = 'pairs' | 'scans'

function addDays(day: string, d: number): string {
  return new Date(new Date(`${day}T00:00:00Z`).getTime() + d * 86_400_000).toISOString().slice(0, 10)
}
function dayText(day: string, today: string): string {
  if (day === today) return 'Today'
  if (day === addDays(today, -1)) return 'Yesterday'
  const d = new Date(`${day}T00:00:00Z`)
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`
}

/**
 * One colour per person, by name order, the same in both charts. More than 8 people: the 7 with the
 * most pairs in the 14 days keep a colour (still in name order), the rest share "Others".
 */
function assignSeries(rep: StocktakeReport): { series: BarSeries[]; keyOf: (who: string) => string } {
  const byWho = new Map<string, { name: string; pairs: number }>()
  for (const d of rep.days) {
    const x = byWho.get(d.who) ?? { name: d.name, pairs: 0 }
    x.pairs += d.pairs
    byWho.set(d.who, x)
  }
  for (const p of rep.people) if (!byWho.has(p.who)) byWho.set(p.who, { name: p.name, pairs: 0 })
  let named = [...byWho.entries()]
  const overflow = named.length > SLOTS
  if (overflow) named = named.sort((a, b) => b[1].pairs - a[1].pairs).slice(0, SLOTS - 1)
  named.sort((a, b) => a[1].name.localeCompare(b[1].name))
  const keep = new Set(named.map(([w]) => w))
  const series: BarSeries[] = named.map(([who, x], i) => ({ key: who, name: x.name, color: `var(--st-series-${i + 1})` }))
  if (overflow) series.push({ key: '__others', name: 'Others', color: 'var(--st-others)' })
  return { series, keyOf: (who) => (keep.has(who) ? who : '__others') }
}

export function StocktakeReportPage({ today, canSeeAll }: { today: string; canSeeAll: boolean }) {
  const online = useOnline()
  const [day, setDayState] = useState(today)
  const [rep, setRep] = useState<StocktakeReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [measure, setMeasure] = useState<Measure>('pairs')
  const abortRef = useRef<AbortController | null>(null)

  const load = useCallback(async (d: string, quiet = false) => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) { setLoading(false); return }
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    if (!quiet) setLoading(true)
    setError('')
    try {
      const r = await getJson<StocktakeReport>(`/api/stocktake-report?day=${d}`, ac.signal)
      if (!ac.signal.aborted) setRep(r)
    } catch (e) {
      if (!ac.signal.aborted) setError(e instanceof Error ? e.message : 'Could not load.')
    } finally {
      if (!ac.signal.aborted) setLoading(false)
    }
  }, [])

  // The day is kept in the address (?day=) so a reload shows the same day.
  const setDay = useCallback((d: string) => {
    const next = d > today ? today : d
    setDayState(next)
    const url = new URL(window.location.href)
    if (next === today) url.searchParams.delete('day'); else url.searchParams.set('day', next)
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
    void load(next)
  }, [load, today])

  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('day')
    const first = q && /^\d{4}-\d{2}-\d{2}$/.test(q) && q <= today ? q : today
    setDayState(first)
    void load(first)
    return () => abortRef.current?.abort()
  }, [load, today])

  // Today's figures move while people scan: reload quietly when the screen is opened again. No timer.
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === 'visible' && day === today) void load(day, true) }
    document.addEventListener('visibilitychange', onShow)
    return () => document.removeEventListener('visibilitychange', onShow)
  }, [day, load, today])

  const view = useMemo(() => (rep && rep.day === day ? rep : null), [rep, day])

  return (
    <div className="stocktake-report mx-auto max-w-6xl space-y-4 px-3 py-4 pb-28 sm:px-4 sm:py-6 md:pb-8">
      <style>{SERIES_CSS}</style>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Link href="/scanner" aria-label="Back to Stocktake" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border hover:bg-muted">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <PageHeader title="Stocktake report"
            subtitle={canSeeAll ? 'Who counted what, hour by hour. Boxes, by-hand pairs and sealed cartons; undone scans left out.' : 'Your own counting, hour by hour. Undone scans left out.'} />
        </div>
        <PageNav />
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {[today, addDays(today, -1)].map((d) => (
          <button key={d} type="button" aria-pressed={day === d} onClick={() => setDay(d)}
            className={`h-9 rounded-full border px-3 text-sm ${day === d ? 'border-primary bg-primary/10 font-semibold text-primary' : 'border-border bg-card hover:bg-muted'}`}>
            {dayText(d, today)}
          </button>
        ))}
        <label className="sr-only" htmlFor="st-day">Date</label>
        <input id="st-day" type="date" value={day} max={today} min="2026-01-01" onChange={(e) => e.target.value && setDay(e.target.value)}
          className={`${inputCls} ${day !== today && day !== addDays(today, -1) ? 'border-primary font-semibold' : ''}`} />
        <div className="ml-auto flex gap-1.5">
          <button type="button" onClick={() => void load(day)} disabled={loading || !online} aria-label="Refresh"
            className="flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-semibold hover:bg-muted disabled:opacity-50">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /><span className="hidden sm:inline">Refresh</span>
          </button>
          <a href={`/api/stocktake-report?day=${day}&xlsx=1`} aria-disabled={!online}
            className={`flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-semibold hover:bg-muted ${online ? '' : 'pointer-events-none opacity-50'}`}>
            <Download className="h-4 w-4" />Excel
          </a>
        </div>
      </div>

      {!online && (
        <p className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm"><WifiOff className="h-4 w-4 shrink-0" />No internet. The report loads when the connection is back.</p>
      )}
      {error && <p role="alert" className="rounded-lg bg-destructive/15 px-3 py-2 text-sm text-destructive">{error}</p>}

      {!view ? (
        <Skeleton busy={loading} />
      ) : (
        <ReportBody rep={view} today={today} canSeeAll={canSeeAll} measure={measure} onMeasure={setMeasure} onPickDay={setDay} refreshing={loading} />
      )}

      <Link href="/inventory" className={`${card} flex items-center gap-3 px-4 py-3 text-sm hover:bg-muted/60`}>
        <Package className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="flex-1">Stock on hand per article, colour and size is on <span className="font-semibold">Inventory</span>.</span>
      </Link>
    </div>
  )
}

function Skeleton({ busy }: { busy: boolean }) {
  return (
    <div aria-busy={busy} className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => <div key={i} className={`${card} h-[86px] animate-pulse`} />)}
      </div>
      <div className={`${card} h-72 animate-pulse`} />
    </div>
  )
}

function ReportBody({ rep, today, canSeeAll, measure, onMeasure, onPickDay, refreshing }: {
  rep: StocktakeReport; today: string; canSeeAll: boolean; measure: Measure; onMeasure: (m: Measure) => void; onPickDay: (d: string) => void; refreshing: boolean
}) {
  const { series, keyOf } = useMemo(() => assignSeries(rep), [rep])
  const sum = (f: (p: ReportPerson) => number) => rep.people.reduce((t, p) => t + f(p), 0)
  const totals = {
    pairs: sum((p) => p.pairs), boxes: sum((p) => p.boxes), manual: sum((p) => p.manualPairs), cartons: sum((p) => p.cartons),
    cartonPairs: sum((p) => p.cartonPairs), missing: sum((p) => p.missingPairs), undone: sum((p) => p.undone),
    people: rep.people.filter((p) => p.scans > 0).length,
  }
  const unit = measure === 'pairs' ? 'pairs' : 'scans'
  const single = series.length <= 1

  const hourCols = useMemo<BarColumn[]>(() => {
    const span = hourSpan(rep.hours.map((h) => h.hour))
    return span.map((h) => {
      const parts = new Map<string, number>()
      for (const x of rep.hours) if (x.hour === h) parts.set(keyOf(x.who), (parts.get(keyOf(x.who)) ?? 0) + x[measure])
      return { key: String(h), axis: h % 12 === 0 ? (h === 12 ? '12' : hourText(h)) : String(h % 12), label: `${hourText(h)} – ${hourText((h + 1) % 24)}`, parts }
    })
  }, [rep.hours, keyOf, measure])

  const dayCols = useMemo<BarColumn[]>(() => trendDays(rep.day, TREND_DAYS).map((d) => {
    const parts = new Map<string, number>()
    for (const x of rep.days) if (x.day === d) parts.set(keyOf(x.who), (parts.get(keyOf(x.who)) ?? 0) + x[measure])
    const dt = new Date(`${d}T00:00:00Z`)
    return { key: d, axis: String(dt.getUTCDate()), label: dayText(d, today), parts, current: d === rep.day }
  }), [rep.day, rep.days, keyOf, measure, today])

  const busiest = hourCols.reduce<BarColumn | null>((best, c) => (total(c) > (best ? total(best) : 0) ? c : best), null)

  return (
    <div className={`space-y-4 ${refreshing ? 'opacity-70 transition-opacity' : ''}`}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Tile label="Pairs counted" value={n(totals.pairs)} sub={busiest ? `Busiest ${busiest.label}` : 'No scans'} big />
        <Tile label="Boxes scanned" value={n(totals.boxes)} sub="1 pair each" />
        <Tile label="Sealed cartons" value={n(totals.cartons)} sub={`${n(totals.cartonPairs)} pairs`} />
        <Tile label="By hand" value={n(totals.manual)} sub="pairs typed" />
        <Tile label={canSeeAll ? 'People scanning' : 'Busy hours'} value={n(canSeeAll ? totals.people : sum((p) => p.busyHours))} sub={canSeeAll ? 'on this day' : 'hours with scans'} />
        <Tile label="Not in master" value={n(totals.missing)} sub={totals.undone ? `${n(totals.undone)} undone scans` : 'pairs waiting'} warn={totals.missing > 0} />
      </div>

      <section className={`${card} p-4`}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="flex-1 text-sm font-bold">{canSeeAll ? 'Scans by hour, each person' : 'Your scans by hour'}</h2>
          <MeasureSwitch value={measure} onChange={onMeasure} />
        </div>
        <StackedBars columns={hourCols} series={series} unit={unit} single={single} empty="No scans on this day."
          hint={single ? 'Tap a bar for its count' : 'Tap a bar to see who scanned in that hour'} firstColumnHeader="Hour" />
        <p className="mt-2 text-xs text-muted-foreground">
          {measure === 'pairs' ? 'Pairs: a box is 1 pair, a sealed carton its pairs, by hand the pairs typed.' : 'Scans: each box, each by-hand entry and each sealed carton counts 1.'} Times are when the scan reached the server.
        </p>
      </section>

      <PeopleTable people={rep.people} series={series} keyOf={keyOf} canSeeAll={canSeeAll} />

      <section className={`${card} p-4`}>
        <div className="mb-3 flex flex-wrap items-baseline gap-2">
          <h2 className="flex-1 text-sm font-bold">Last {TREND_DAYS} days</h2>
        </div>
        <StackedBars columns={dayCols} series={series} unit={unit} single={single} empty="No scans in these days."
          hint="Tap a day to see who scanned; “Open this day” shows its hours" onOpen={(k) => k !== rep.day && onPickDay(k)} openLabel="Open this day" firstColumnHeader="Day" />
      </section>
    </div>
  )
}

const total = (c: BarColumn) => [...c.parts.values()].reduce((t, v) => t + v, 0)

function Tile({ label, value, sub, big, warn }: { label: string; value: string; sub: string; big?: boolean; warn?: boolean }) {
  return (
    <div className={`${card} min-w-0 px-3 py-3 ${big ? 'border-primary/40' : ''}`}>
      <p className="truncate text-xs font-medium text-muted-foreground">{label}</p>
      <p className={`mt-1 truncate font-bold ${big ? 'text-2xl sm:text-3xl' : 'text-xl sm:text-2xl'} ${warn ? 'text-amber-600 dark:text-amber-400' : ''}`}>{value}</p>
      <p className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</p>
    </div>
  )
}

function MeasureSwitch({ value, onChange }: { value: Measure; onChange: (m: Measure) => void }) {
  return (
    <div role="group" aria-label="Count" className="flex rounded-lg border border-border p-0.5">
      {(['pairs', 'scans'] as const).map((m) => (
        <button key={m} type="button" aria-pressed={value === m} onClick={() => onChange(m)}
          className={`h-7 rounded-md px-3 text-xs font-semibold ${value === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
          {m === 'pairs' ? 'Pairs' : 'Scans'}
        </button>
      ))}
    </div>
  )
}

function PeopleTable({ people, series, keyOf, canSeeAll }: { people: ReportPerson[]; series: BarSeries[]; keyOf: (who: string) => string; canSeeAll: boolean }) {
  const colour = (who: string) => series.find((s) => s.key === keyOf(who))?.color
  const rows = [...people].sort((a, b) => b.pairs - a.pairs || a.name.localeCompare(b.name))
  if (!rows.length) return null
  return (
    <section className={`${card} p-4`}>
      <h2 className="mb-3 text-sm font-bold">{canSeeAll ? 'Each person' : 'Your day'}</h2>
      <div className="-mx-4 overflow-x-auto px-4">
        <table className="w-full min-w-[760px] text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="sticky left-0 bg-card py-1.5 pr-3 font-semibold">Person</th>
              <th className="py-1.5 pr-3 text-right font-semibold">Pairs</th>
              <th className="py-1.5 pr-3 text-right font-semibold">Boxes</th>
              <th className="py-1.5 pr-3 text-right font-semibold">Cartons</th>
              <th className="py-1.5 pr-3 text-right font-semibold">By hand</th>
              <th className="py-1.5 pr-3 font-semibold">First – last scan</th>
              <th className="py-1.5 pr-3 text-right font-semibold" title="Pairs ÷ clock hours with at least one scan">Pairs / busy hour</th>
              <th className="py-1.5 pr-3 font-semibold">Longest break</th>
              <th className="py-1.5 text-right font-semibold">Undone</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {rows.map((p) => (
              <tr key={p.who} className="border-t border-border">
                <td className="sticky left-0 bg-card py-2 pr-3">
                  <span className="flex items-center gap-2 font-semibold">
                    {series.length > 1 && <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: colour(p.who) }} />}
                    <span className="truncate" data-no-translate>{p.name}</span>
                  </span>
                </td>
                <td className="py-2 pr-3 text-right font-bold">{n(p.pairs)}</td>
                <td className="py-2 pr-3 text-right">{n(p.boxes)}</td>
                <td className="py-2 pr-3 text-right">{p.cartons ? <>{n(p.cartons)} <span className="text-xs text-muted-foreground">({n(p.cartonPairs)} pr)</span></> : '–'}</td>
                <td className="py-2 pr-3 text-right">{p.manualPairs ? n(p.manualPairs) : '–'}</td>
                <td className="whitespace-nowrap py-2 pr-3">{p.first && p.last ? `${istTime(p.first)} – ${istTime(p.last)}` : '–'}</td>
                <td className="py-2 pr-3 text-right">{p.busyHours ? `${n(Math.round(p.pairs / p.busyHours))}` : '–'}<span className="text-xs text-muted-foreground">{p.busyHours ? ` · ${p.busyHours} h` : ''}</span></td>
                <td className="whitespace-nowrap py-2 pr-3">
                  {p.longestGapMin != null && p.gapEnd ? <>{minutesText(p.longestGapMin)} <span className="text-xs text-muted-foreground">till {istTime(p.gapEnd)}</span></> : '–'}
                </td>
                <td className={`py-2 text-right ${p.undone ? 'font-semibold text-amber-600 dark:text-amber-400' : ''}`}>{p.undone || '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.some((p) => p.missingPairs > 0) && (
        <p className="mt-3 text-xs text-muted-foreground">
          Not in master: {rows.filter((p) => p.missingPairs > 0).map((p) => `${p.name} ${n(p.missingPairs)}`).join(' · ')} pairs. They go into stock once the article is added in Master → Articles.
        </p>
      )}
    </section>
  )
}

// Categorical colours (validated for colour-blind separation on this app's light and dark cards, 10 Dec 2026).
const SERIES_CSS = `
.stocktake-report { --st-series-1:#257de0; --st-series-2:#f47230; --st-series-3:#00b894; --st-series-4:#f2a600;
  --st-series-5:#ee7fac; --st-series-6:#008a17; --st-series-7:#6a4ce2; --st-series-8:#ec4647; --st-others:#a3a3a3; }
.dark .stocktake-report { --st-series-1:#338ced; --st-series-2:#e76624; --st-series-3:#00a888; --st-series-4:#d28e05;
  --st-series-5:#e24d8b; --st-series-6:#0aac23; --st-series-7:#9887ef; --st-series-8:#eb6263; --st-others:#5c5c5c; }
`
