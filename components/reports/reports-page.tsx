'use client'

// Reports (owner, 27 Nov 2026; design: redesign canvas "Reports → Sales"). Tabs are added one at a
// time as they are built: Sales (admin, accountant), Pickers (admin, accountant, supervisor; 1 Dec),
// Old ERP check (admin, accountant; 15 Dec — bills against the old billing software's PDFs).
// Every figure comes from the amounts saved on the bills. A period or filter change is ONE request
// (GET /api/reports); the old figures stay on screen, dimmed, until the new ones arrive.
// docs/architecture/reports.md.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { PageHeader } from '@/app/orders/_components/shared'
import { PageNav } from '@/components/page-nav'
import { useHashTab } from '@/lib/use-hash-tab'
import { periodRange, rangeText, type Period, type PeriodRange } from '@/lib/reports/periods'
import type { RetailerRow, SalesReport } from '@/lib/reports/sales'
import type { PickerReport } from '@/lib/reports/pickers'
import { KIND_LABEL, divisionLabel } from '@/lib/reports/sales-labels'
import { PeriodBar, card, getJson, inputCls, n, rs } from './shared'
import { PickersTab } from './pickers-tab'
import { OldErpTab } from './old-erp-tab'

const OTHER_DIVISION = '__other' // same value as lib/reports/sales.ts (server-only module)
const WHO_FIXED: Array<[string, string]> = [['shop', 'Retailer shop'], ['direct', 'Direct bills'], ['walkin', 'Walk-in'], ['none', 'No salesman']]

const pctOf = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0)
const shareText = (part: number, whole: number) => (whole > 0 ? `${pctOf(part, whole).toFixed(1)}%` : '—')

/** "▲ 12%", "▼ 4%", "new", "—" with its colour. */
function trend(cur: number, prev: number): { text: string; cls: string } {
  if (prev <= 0) return cur > 0 ? { text: 'new', cls: 'text-muted-foreground' } : { text: '—', cls: 'text-muted-foreground' }
  const p = ((cur - prev) / prev) * 100
  if (Math.abs(p) < 0.5) return { text: '0%', cls: 'text-muted-foreground' }
  return p > 0 ? { text: `▲ ${Math.round(p)}%`, cls: 'text-emerald-700 dark:text-emerald-400' } : { text: `▼ ${Math.round(-p)}%`, cls: 'text-red-700 dark:text-red-400' }
}

interface Filters { who: string; division: string; day: string; region: string }
const NO_FILTERS: Filters = { who: '', division: '', day: '', region: '' }
const NOT_SET = '__none' // same value as lib/reports/sales.ts
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

function query(r: PeriodRange, f: Filters) {
  return new URLSearchParams({ from: r.from, to: r.to, pfrom: r.prevFrom, pto: r.prevTo, ...f }).toString()
}

interface SalesProps { initial: SalesReport; initialRange: PeriodRange; salesmen: Array<{ id: string; name: string }>; regions: string[]; divisions: string[] }
const TAB_LABEL: Record<string, string> = { sales: 'Sales', pickers: 'Pickers', 'old-erp': 'Old ERP check' }

export function ReportsPage({ today, sales, pickers, canEditRate }: {
  today: string; sales: SalesProps | null; pickers: { initial: PickerReport | null } | null; canEditRate: boolean
}) {
  const tabs = useMemo(() => [...(sales ? ['sales'] : []), ...(pickers ? ['pickers'] : []), ...(sales ? ['old-erp'] : [])], [sales, pickers])
  const [tab, setTab] = useHashTab(tabs, tabs[0] ?? 'sales')
  return (
    <div className="mx-auto max-w-7xl px-3 py-4 sm:px-4 sm:py-6 pb-28 md:pb-8">
      {/* Print only the report itself, not the menus (Print / PDF button). */}
      <style>{`@media print { body * { visibility: hidden !important } #report-print, #report-print * { visibility: visible !important }
        #report-print { position: absolute; left: 0; top: 0; width: 100% } .no-print { display: none !important } }`}</style>
      <div id="report-print" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <PageHeader title="Reports" subtitle="Every figure comes from saved bills — the same amounts printed on the bill. Cancelled bills are left out." />
          <div className="no-print"><PageNav /></div>
        </div>
        {tabs.length > 1 && (
          <div role="tablist" aria-label="Reports" className="no-print flex gap-1 overflow-x-auto rounded-xl border border-border bg-muted/40 p-1">
            {tabs.map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                className={`h-9 shrink-0 rounded-lg px-4 text-sm font-semibold ${tab === t ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
                {TAB_LABEL[t]}
              </button>
            ))}
          </div>
        )}
        {tab === 'sales' && sales && <SalesTab today={today} {...sales} />}
        {tab === 'pickers' && pickers && <PickersTab today={today} initial={pickers.initial} canEditRate={canEditRate} />}
        {tab === 'old-erp' && sales && <OldErpTab />}
      </div>
    </div>
  )
}

function SalesTab({ today, initial, initialRange, salesmen, regions, divisions }: SalesProps & { today: string }) {
  const [period, setPeriod] = useState<Period>('month')
  const [custom, setCustom] = useState({ from: initialRange.from, to: initialRange.to })
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const setFilter = (k: keyof Filters) => (v: string) => setFilters((f) => ({ ...f, [k]: v }))
  const [data, setData] = useState(initial)
  const [shown, setShown] = useState(initialRange) // the range `data` belongs to
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [retry, setRetry] = useState(0)
  const first = useRef(true)

  const range = useMemo(() => periodRange(period, today, custom), [period, today, custom])
  const qs = query(range, filters)

  // One request per change; a newer change cancels the older request. Custom dates wait 400 ms.
  useEffect(() => {
    if (first.current) { first.current = false; return }
    const ctl = new AbortController()
    const t = setTimeout(async () => {
      setLoading(true); setErr('')
      try {
        const rep = await getJson<SalesReport>(`/api/reports?view=sales&${qs}`, ctl.signal)
        setData(rep); setShown(range)
      } catch (e) {
        if (!ctl.signal.aborted) setErr(e instanceof Error ? e.message : 'Could not load.')
      } finally { if (!ctl.signal.aborted) setLoading(false) }
    }, period === 'custom' ? 400 : 0)
    return () => { clearTimeout(t); ctl.abort() }
  }, [qs, retry]) // qs changes exactly when range / filters change

  const filtered = Object.values(filters).some((v) => v !== '')
  const cur = data.cur, prev = data.prev
  const t = trend(cur.amt, prev.amt)
  const shopDays = data.days.length
  const cn = data.creditNotes
  const [cancelOpen, setCancelOpen] = useState(false)

  return (
    <div className="space-y-4">
      {/* Period and filters */}
      <div className="no-print flex flex-wrap items-center gap-2">
        <PeriodBar period={period} onPeriod={setPeriod} custom={custom} onCustom={setCustom} today={today} idPrefix="sales" />
        <span className="flex-1" />
        <button type="button" onClick={() => window.print()} className="h-9 rounded-lg border border-border bg-card px-3 text-sm font-semibold hover:bg-muted">Print / PDF</button>
        <a href={`/api/reports?view=sales-xlsx&${query(shown, filters)}`} className="inline-flex h-9 items-center rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground hover:bg-primary/90">Download Excel</a>
      </div>
      <div className="no-print flex flex-wrap items-center gap-x-3 gap-y-2">
        <FilterSelect label="Salesman" value={filters.who} onChange={setFilter('who')}
          options={[...salesmen.map((s) => [s.id, s.name] as [string, string]), ...WHO_FIXED]} />
        <FilterSelect label="Division" value={filters.division} onChange={setFilter('division')}
          options={[...divisions.map((d) => [d, d] as [string, string]), [OTHER_DIVISION, 'Other']]} />
        <FilterSelect label="Visit day" value={filters.day} onChange={setFilter('day')}
          options={[...DAYS.map((d) => [d, d] as [string, string]), [NOT_SET, 'Not set']]} />
        <FilterSelect label="Region" value={filters.region} onChange={setFilter('region')}
          options={[...regions.map((r) => [r, r] as [string, string]), [NOT_SET, 'Not set']]} />
        {filtered && <button type="button" onClick={() => setFilters(NO_FILTERS)} className="text-sm font-semibold text-primary hover:underline">Clear filters</button>}
      </div>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {rangeText(shown.from, shown.to)} · compared with {shown.compareText}
        {loading && <span className="ml-2 font-medium text-foreground">Loading…</span>}
      </p>
      {err && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {err}<button type="button" onClick={() => setRetry((x) => x + 1)} className="font-semibold underline">Try again</button>
        </div>
      )}

      <div className={`space-y-4 transition-opacity ${loading ? 'opacity-60' : ''}`}>
        {/* Headline figures */}
        <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-5">
          <Stat label="Sales (with GST)" value={rs(cur.amt)} sub={<span className={`font-semibold ${t.cls}`}>{t.text} vs {rs(prev.amt)}</span>} />
          <Stat label="Bills" value={n(cur.bills)} sub={data.cancelled.count > 0
            ? <button type="button" onClick={() => setCancelOpen((o) => !o)} className="underline decoration-dotted">{data.cancelled.count} cancelled, not counted</button>
            : 'none cancelled'} />
          <Stat label="Pairs sold" value={n(cur.pairs)} sub={cur.bills ? `about ${Math.round(cur.pairs / cur.bills)} pairs a bill` : '—'} />
          <Stat label="Average bill" value={cur.bills ? rs(cur.amt / cur.bills) : '—'} sub={shopDays ? `${rs(cur.amt / shopDays)} a billing day` : '—'} />
          <Stat label="After credit notes" value={cn ? rs(cur.amt - cn.amt) : '—'}
            sub={cn ? (cn.count ? `${cn.count} note${cn.count === 1 ? '' : 's'} · −${rs(cn.amt).slice(1)}` : 'no credit notes') : 'not split by division'} />
        </div>

        {cancelOpen && data.cancelled.count > 0 && (
          <section className={card}>
            <h2 className="border-b border-border px-4 py-3 text-sm font-bold">Cancelled bills · {data.cancelled.count} · {rs(data.cancelled.amt)}</h2>
            <ul className="divide-y divide-border text-sm">
              {data.cancelled.rows.map((c) => (
                <li key={`${c.billNo}-${c.billDate}`} className="flex flex-wrap gap-x-3 px-4 py-2">
                  <span className="w-20 font-semibold">{c.billNo}</span>
                  <span className="min-w-0 flex-1"><span className="font-medium">{c.party}</span> · {rs(c.amt)}<span className="block text-muted-foreground">“{c.reason}”{c.by ? ` · ${c.by}` : ''} · {c.billDate}</span></span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <DayChart days={data.days} from={shown.from} to={shown.to} />

        <div className="grid gap-4 lg:grid-cols-2">
          <section className={`${card} p-4`}>
            <h2 className="mb-3 text-sm font-bold">By bill type</h2>
            {data.kinds.length === 0 ? <Empty /> : (
              <div className="space-y-3">
                {data.kinds.map((k) => <BarRow key={k.kind} name={KIND_LABEL[k.kind] ?? k.kind} note={`${n(k.bills)} bill${k.bills === 1 ? '' : 's'}`} amt={k.amt} total={cur.amt} />)}
              </div>
            )}
            <p className="mt-3 text-xs text-muted-foreground">No-GST and walk-in bills use their own number series. Walk-in bills are paid on the spot and never enter a party ledger.</p>
          </section>
          <section className={`${card} p-4`}>
            <h2 className="mb-3 text-sm font-bold">By division</h2>
            {data.divisions.length === 0 ? <Empty /> : (
              <div className="space-y-3">
                {data.divisions.map((d) => <BarRow key={d.division || 'other'} name={divisionLabel(d.division)} note={`${n(d.pairs)} pairs`} amt={d.amt} total={cur.amt} />)}
              </div>
            )}
            <p className="mt-3 text-xs text-muted-foreground">Division comes from the article master; articles without one show as Other. Each bill is shared over its articles by MRP × pairs.</p>
          </section>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <GroupCard title="By visit day" rows={data.visitDays} total={cur.amt} onPick={(k) => setFilter('day')(k === '' ? NOT_SET : k)}
            note="The party’s visit day from Master → Retailers. Tap a day to see only those parties." />
          <GroupCard title="By region" rows={data.regions} total={cur.amt} limit={12} onPick={(k, label) => setFilter('region')(k === '' ? NOT_SET : label)}
            note="Region = the party’s Area in Master → Retailers. Tap a region to see only those parties." />
        </div>

        <RetailersCard data={data} qs={query(shown, filters)} />

        <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <section className={card}>
            <h2 className="border-b border-border px-4 py-3 text-sm font-bold">By salesman</h2>
            {data.who.length === 0 ? <div className="p-4"><Empty /></div> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[460px] text-sm">
                  <thead><tr className="text-left text-xs text-muted-foreground">
                    <th className="px-4 py-2 font-semibold">Who took the order</th><th className="px-3 py-2 text-right font-semibold">Bills</th>
                    <th className="px-3 py-2 text-right font-semibold">Pairs</th><th className="px-3 py-2 text-right font-semibold">Sales</th>
                    <th className="px-4 py-2 text-right font-semibold">vs before</th>
                  </tr></thead>
                  <tbody className="tabular-nums">
                    {data.who.map((w) => {
                      const tr = trend(w.amt, w.prevAmt)
                      return (
                        <tr key={w.who} className="border-t border-border">
                          <td className="px-4 py-2 font-semibold">{w.name}</td><td className="px-3 py-2 text-right">{n(w.bills)}</td>
                          <td className="px-3 py-2 text-right">{n(w.pairs)}</td><td className="px-3 py-2 text-right font-semibold">{rs(w.amt)}</td>
                          <td className={`px-4 py-2 text-right font-semibold ${tr.cls}`}>{tr.text}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <section className={`${card} p-4`}>
            <h2 className="mb-3 text-sm font-bold">Top articles by value</h2>
            {data.articles.length === 0 ? <Empty /> : (
              <ol className="space-y-2 text-sm">
                {data.articles.map((a, i) => (
                  <li key={a.code} className="flex items-center gap-3">
                    <span className="w-5 tabular-nums text-muted-foreground">{i + 1}</span>
                    <span className="min-w-0 flex-1"><span className="block font-semibold">{a.code}</span><span className="text-xs text-muted-foreground">{divisionLabel(a.division)} · {n(a.pairs)} pairs</span></span>
                    <span className="font-bold tabular-nums">{rs(a.amt)}</span>
                  </li>
                ))}
              </ol>
            )}
            <Link href="/inventory" className="no-print mt-3 inline-block text-sm font-semibold text-primary hover:underline">Sizes, reorder and dead stock are in Inventory → Overview →</Link>
          </section>
        </div>

        <details className={`${card} px-4 py-3 text-sm`}>
          <summary className="cursor-pointer font-semibold">How these numbers are counted</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
            <li>Sales = the grand total saved on each bill (after discount, with GST, rounded to the rupee). Bills are never re-priced afterwards.</li>
            <li>A bill counts on its bill date, in India time. An edited bill keeps its number and date.</li>
            <li>Cancelled bills are left out. A bill that was edited or billed again under the same number is not counted as cancelled.</li>
            <li>Credit notes are shown on their own, never hidden inside sales.{filtered ? ' With a salesman chosen, only notes against that salesman’s bills count.' : ''}</li>
            <li>“Compared with” = {period === 'today' ?'the same weekday last week' : 'the same days of the period before'}.</li>
          </ul>
        </details>
      </div>
    </div>
  )
}

function Stat({ label, value, sub }: { label: string; value: string; sub: React.ReactNode }) {
  return (
    <div className={`${card} min-w-0 px-3 py-3 sm:px-4`}>
      <p className="truncate text-xs font-medium text-muted-foreground">{label}</p>
      <p className="mt-1 truncate text-xl font-bold tabular-nums sm:text-2xl">{value}</p>
      <p className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</p>
    </div>
  )
}

function FilterSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: Array<[string, string]> }) {
  return (
    <label className="flex items-center gap-1.5 text-sm text-muted-foreground">{label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className={`${inputCls} max-w-[12rem] ${value ? 'border-primary font-semibold text-foreground' : ''}`}>
        <option value="">All</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  )
}

/** Sales by visit day or by region; tap a row to filter the whole page to it. */
function GroupCard({ title, rows, total, note, onPick, limit }: {
  title: string; rows: SalesReport['regions']; total: number; note: string; onPick: (key: string, label: string) => void; limit?: number
}) {
  const [all, setAll] = useState(false)
  const shown = rows.filter((g) => g.amt > 0 || g.prevAmt > 0)
  const list = limit && !all ? shown.slice(0, limit) : shown
  return (
    <section className={`${card} p-4`}>
      <h2 className="mb-3 text-sm font-bold">{title}</h2>
      {list.length === 0 ? <Empty /> : (
        <div className="space-y-1">
          {list.map((g) => {
            const tr = trend(g.amt, g.prevAmt)
            const note = `${n(g.retailers)} part${g.retailers === 1 ? 'y' : 'ies'} · ${n(g.bills)} bill${g.bills === 1 ? '' : 's'} · `
            const row = <BarRow name={g.label} note={note} trendText={tr} amt={g.amt} total={total} />
            return g.key === '__walkin'
              ? <div key={g.key} className="px-1 py-1">{row}</div>
              : <button key={g.key || 'none'} type="button" onClick={() => onPick(g.key, g.label)} className="block w-full rounded-lg px-1 py-1 text-left hover:bg-muted/60">{row}</button>
          })}
        </div>
      )}
      {limit && shown.length > limit && (
        <button type="button" onClick={() => setAll((x) => !x)} className="no-print mt-2 text-sm font-semibold text-primary hover:underline">{all ? 'Show fewer' : `Show all ${n(shown.length)}`}</button>
      )}
      <p className="mt-3 text-xs text-muted-foreground">{note} The party’s current day and area are used for past bills too.</p>
    </section>
  )
}

function BarRow({ name, note, amt, total, trendText }: { name: string; note: string; amt: number; total: number; trendText?: { text: string; cls: string } }) {
  return (
    <div>
      <div className="flex items-baseline gap-2 text-sm">
        <span className="min-w-0 flex-1 truncate font-semibold">{name}</span>
        <span className="text-xs text-muted-foreground">{note}{trendText && <span className={`font-semibold ${trendText.cls}`}>{trendText.text}</span>}</span>
        <span className="w-24 text-right font-bold tabular-nums">{rs(amt)}</span>
        <span className="w-12 text-right text-xs tabular-nums text-muted-foreground">{shareText(amt, total)}</span>
      </div>
      <div className="mt-1 h-2 rounded-full bg-muted"><div className="h-2 rounded-full bg-primary" style={{ width: `${Math.max(0, Math.min(100, pctOf(amt, total)))}%` }} /></div>
    </div>
  )
}

const Empty = () => <p className="text-sm text-muted-foreground">No bills in this period.</p>

// ── Sales by day (by month when the period is longer than two months) ───────

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function DayChart({ days, from, to }: { days: SalesReport['days']; from: string; to: string }) {
  const [asTable, setAsTable] = useState(false)
  const bars = useMemo(() => {
    const byDay = new Map(days.map((d) => [d.day, d]))
    const out: Array<{ key: string; label: string; axis: string; amt: number; bills: number; sunday: boolean }> = []
    const start = new Date(`${from}T00:00:00Z`), end = new Date(`${to}T00:00:00Z`)
    const span = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1
    if (span > 62) {
      const byMonth = new Map<string, { amt: number; bills: number }>()
      for (const d of days) { const k = d.day.slice(0, 7); const m = byMonth.get(k) ?? { amt: 0, bills: 0 }; m.amt += d.amt; m.bills += d.bills; byMonth.set(k, m) }
      for (let y = start.getUTCFullYear(), m = start.getUTCMonth(); y < end.getUTCFullYear() || (y === end.getUTCFullYear() && m <= end.getUTCMonth()); m === 11 ? (m = 0, y++) : m++) {
        const k = `${y}-${String(m + 1).padStart(2, '0')}`, v = byMonth.get(k) ?? { amt: 0, bills: 0 }
        out.push({ key: k, label: `${MON[m]} ${y}`, axis: MON[m], ...v, sunday: false })
      }
      return { monthly: true, out }
    }
    for (let i = 0; i < span; i++) {
      const d = new Date(start.getTime() + i * 86_400_000), k = d.toISOString().slice(0, 10), v = byDay.get(k)
      const sunday = d.getUTCDay() === 0
      out.push({ key: k, label: `${d.getUTCDate()} ${MON[d.getUTCMonth()]}${sunday ? ' (Sun)' : ''}`, axis: span <= 14 || d.getUTCDay() === 1 || i === 0 ? String(d.getUTCDate()) : '', amt: v?.amt ?? 0, bills: v?.bills ?? 0, sunday })
    }
    return { monthly: false, out }
  }, [days, from, to])
  const max = Math.max(1, ...bars.out.map((b) => b.amt))
  const top = niceMax(max)
  const best = bars.out.reduce((a, b) => (b.amt > a.amt ? b : a), bars.out[0])
  const title = bars.monthly ? 'Sales by month' : 'Sales by day'

  return (
    <section className={`${card} p-4`}>
      <div className="mb-3 flex flex-wrap items-baseline gap-2">
        <h2 className="flex-1 text-sm font-bold">{title}</h2>
        {!bars.monthly && <span className="text-xs text-muted-foreground">Point at a bar for its bills</span>}
        <button type="button" onClick={() => setAsTable((x) => !x)} className="no-print h-8 rounded-lg border border-border px-2 text-xs font-semibold hover:bg-muted">{asTable ? 'Show as chart' : 'Show as table'}</button>
      </div>
      {asTable ? (
        <div className="max-h-80 overflow-auto">
          <table className="w-full text-sm tabular-nums">
            <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 font-semibold">{bars.monthly ? 'Month' : 'Date'}</th><th className="py-1 text-right font-semibold">Bills</th><th className="py-1 text-right font-semibold">Sales</th></tr></thead>
            <tbody>{bars.out.filter((b) => b.bills > 0).map((b) => <tr key={b.key} className="border-t border-border"><td className="py-1">{b.label}</td><td className="py-1 text-right">{n(b.bills)}</td><td className="py-1 text-right font-semibold">{rs(b.amt)}</td></tr>)}</tbody>
          </table>
        </div>
      ) : (
        <figure className="m-0 flex gap-2" role="img"
          aria-label={best && best.amt > 0 ? `${title}. Highest ${best.label}, ${rs(best.amt)} from ${best.bills} bills.` : `${title}. No bills.`}>
          <div aria-hidden="true" className="relative h-48 w-12 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
            {[1, 0.5, 0].map((f) => <span key={f} className="absolute right-0" style={{ top: `${(1 - f) * 100}%`, transform: 'translateY(-50%)' }}>{short(top * f)}</span>)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="relative h-48 border-b border-border">
              <div aria-hidden="true" className="absolute inset-x-0 top-0 border-t border-dashed border-border" />
              <div aria-hidden="true" className="absolute inset-x-0 top-1/2 border-t border-dashed border-border" />
              <div className="absolute inset-0 flex items-end gap-[3px]">
                {bars.out.map((b) => (
                  <div key={b.key} title={b.bills ? `${b.label} · ${rs(b.amt)} · ${b.bills} bill${b.bills === 1 ? '' : 's'}` : `${b.label} · no bills`}
                    className="flex h-full min-w-0 flex-1 items-end justify-center hover:bg-muted/60">
                    <div className="w-full max-w-[28px] rounded-t bg-primary" style={{ height: `${(b.amt / top) * 100}%` }} />
                  </div>
                ))}
              </div>
            </div>
            <div aria-hidden="true" className="mt-1 flex gap-[3px] text-[11px] text-muted-foreground">
              {bars.out.map((b) => <span key={b.key} className="min-w-0 flex-1 overflow-visible whitespace-nowrap text-center">{b.axis}</span>)}
            </div>
            {best && best.amt > 0 && <p className="mt-2 text-xs text-muted-foreground">Best: <span className="font-semibold text-foreground">{best.label} · {rs(best.amt)}</span></p>}
          </div>
        </figure>
      )}
    </section>
  )
}

/** A round top for the axis: 1.2L, 80k … (paise in, paise out). */
function niceMax(paise: number): number {
  const r = paise / 100
  const p = 10 ** Math.floor(Math.log10(r))
  const step = [1, 2, 2.5, 5, 10].find((s) => s * p >= r) ?? 10
  return step * p * 100
}
/** Axis label: ₹1.2L, ₹80k, ₹500. */
function short(paise: number): string {
  const r = paise / 100
  if (r >= 1e7) return `₹${+(r / 1e7).toFixed(1)}Cr`
  if (r >= 1e5) return `₹${+(r / 1e5).toFixed(1)}L`
  if (r >= 1e3) return `₹${+(r / 1e3).toFixed(0)}k`
  return `₹${Math.round(r)}`
}

// ── Top retailers (Show all loads the rest once; search is on the phone) ────

function RetailersCard({ data, qs }: { data: SalesReport; qs: string }) {
  const [all, setAll] = useState<RetailerRow[] | null>(null)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [lapsedOpen, setLapsedOpen] = useState(false)
  // A new period / filter drops the loaded full list.
  useEffect(() => { setAll(null); setQ('') }, [qs])

  const loadAll = useCallback(async () => {
    setBusy(true); setErr('')
    try { setAll(await getJson<RetailerRow[]>(`/api/reports?view=sales-retailers&${qs}`)) } catch (e) { setErr(e instanceof Error ? e.message : 'Could not load.') } finally { setBusy(false) }
  }, [qs])

  const rows = useMemo(() => {
    const base = all ?? data.retailers
    const s = q.trim().toLowerCase()
    return s ? base.filter((r) => r.name.toLowerCase().includes(s) || r.area.toLowerCase().includes(s)) : base
  }, [all, data.retailers, q])

  return (
    <section className={card}>
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-bold">{all ? 'All retailers' : 'Top retailers'}</h2>
          <p className="text-xs text-muted-foreground">{n(data.cur.retailers)} retailer{data.cur.retailers === 1 ? '' : 's'} bought in this period · sorted by sales</p>
        </div>
        {all && (
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a retailer" aria-label="Find a retailer" className={`${inputCls} no-print w-48`} />
        )}
      </div>
      {rows.length === 0 ? <div className="p-4"><Empty /></div> : (
        <div className="max-h-[32rem] overflow-auto">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="sticky top-0 bg-card"><tr className="text-left text-xs text-muted-foreground">
              <th className="px-4 py-2 font-semibold">Retailer</th><th className="px-3 py-2 font-semibold">Region</th><th className="px-3 py-2 font-semibold">Day</th>
              <th className="px-3 py-2 text-right font-semibold">Bills</th>
              <th className="px-3 py-2 text-right font-semibold">Pairs</th><th className="px-3 py-2 text-right font-semibold">Sales</th>
              <th className="px-3 py-2 text-right font-semibold">Share</th><th className="px-3 py-2 text-right font-semibold">vs before</th>
              <th className="px-4 py-2 text-right font-semibold">Owes now</th>
            </tr></thead>
            <tbody className="tabular-nums">
              {rows.map((r) => {
                const tr = trend(r.amt, r.prevAmt)
                const age = r.over90Paise > 0 ? { t: `${rs(r.over90Paise)} over 90 days`, c: 'text-red-700 dark:text-red-400' }
                  : r.oldestDays != null && r.oldestDays > 30 ? { t: `oldest unpaid ${r.oldestDays} days`, c: 'text-amber-700 dark:text-amber-400' }
                  : r.owesPaise > 0 ? { t: 'within 30 days', c: 'text-muted-foreground' } : { t: r.owesPaise < 0 ? 'advance held' : 'paid up', c: 'text-muted-foreground' }
                return (
                  <tr key={r.retailerId} className="border-t border-border">
                    <td className="px-4 py-2"><span className="block font-semibold">{r.name}</span>{r.city && <span className="text-xs text-muted-foreground">{r.city}</span>}</td>
                    <td className="px-3 py-2">{r.area || <span className="text-muted-foreground">—</span>}</td>
                    <td className="px-3 py-2">{r.day ? r.day.slice(0, 3) : <span className="text-muted-foreground">—</span>}</td>
                    <td className="px-3 py-2 text-right">{n(r.bills)}</td><td className="px-3 py-2 text-right">{n(r.pairs)}</td>
                    <td className="px-3 py-2 text-right font-semibold">{rs(r.amt)}</td>
                    <td className="px-3 py-2 text-right text-muted-foreground">{shareText(r.amt, data.cur.amt)}</td>
                    <td className={`px-3 py-2 text-right font-semibold ${tr.cls}`}>{tr.text}</td>
                    <td className="px-4 py-2 text-right"><span className="font-semibold">{rs(Math.max(0, r.owesPaise))}</span><span className={`block text-xs ${age.c}`}>{age.t}</span></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="no-print flex flex-wrap items-center gap-4 border-t border-border px-4 py-3 text-sm">
        {!all && data.cur.retailers > data.retailers.length && (
          <button type="button" onClick={loadAll} disabled={busy} className="font-semibold text-primary hover:underline disabled:opacity-60">{busy ? 'Loading…' : `Show all ${n(data.cur.retailers)} retailers`}</button>
        )}
        {data.lapsed.count > 0 && (
          <button type="button" onClick={() => setLapsedOpen((o) => !o)} aria-expanded={lapsedOpen} className="font-semibold text-primary hover:underline">
            Bought before, nothing now ({n(data.lapsed.count)}) {lapsedOpen ? '▲' : '▼'}
          </button>
        )}
        <Link href="/payments#outstanding" className="font-semibold text-primary hover:underline">Who owes what → Payments</Link>
        {err && <span role="alert" className="text-red-700 dark:text-red-400">{err}</span>}
      </div>
      {lapsedOpen && (
        <ul className="divide-y divide-border border-t border-border text-sm">
          {data.lapsed.rows.map((x) => (
            <li key={x.retailerId} className="flex gap-3 px-4 py-2"><span className="min-w-0 flex-1"><span className="font-semibold">{x.name}</span> <span className="text-muted-foreground">{x.area}</span></span><span className="tabular-nums text-muted-foreground">bought {rs(x.prevAmt)} before</span></li>
          ))}
          {data.lapsed.count > data.lapsed.rows.length && <li className="px-4 py-2 text-muted-foreground">… and {n(data.lapsed.count - data.lapsed.rows.length)} more</li>}
        </ul>
      )}
    </section>
  )
}
