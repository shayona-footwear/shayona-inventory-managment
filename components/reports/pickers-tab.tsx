'use client'

// Reports → Pickers (owner, 1 Dec 2026): what each picker picked and earns. Pay = billed pairs ×
// the rate per pair on the bill's date (₹0.25 to start; admin can change it from a date on, past
// bills keep their rate). One request per period change; one more when a picker's bills are opened.
// docs/architecture/reports.md.

import { Fragment, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { periodRange, rangeText, type Period } from '@/lib/reports/periods'
import type { PickerBill, PickerReport } from '@/lib/reports/pickers'
import { rateOn, rateText, type RateStep } from '@/lib/reports/picker-rate'
import { divisionLabel } from '@/lib/reports/sales-labels'
import { setPickerRateAction } from '@/app/actions/reports'
import { PeriodBar, card, getJson, inputCls, n, rs2 } from './shared'

const NO_PICKER = 'none' // same value as lib/reports/pickers.ts (server-only module)

export function PickersTab({ today, initial, canEditRate }: { today: string; initial: PickerReport | null; canEditRate: boolean }) {
  const [period, setPeriod] = useState<Period>('month')
  const start = periodRange('month', today)
  const [custom, setCustom] = useState({ from: start.from, to: start.to })
  const range = useMemo(() => periodRange(period, today, custom), [period, today, custom])
  const [data, setData] = useState<PickerReport | null>(initial)
  const [shown, setShown] = useState({ from: start.from, to: start.to })
  const [loading, setLoading] = useState(initial === null)
  const [err, setErr] = useState('')
  const [reload, setReload] = useState(0)
  const [open, setOpen] = useState<string | null>(null)
  const skipFirst = useRef(initial !== null)
  const qs = new URLSearchParams({ from: range.from, to: range.to }).toString()

  useEffect(() => {
    if (skipFirst.current) { skipFirst.current = false; return }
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

  const rates = data?.rates ?? []
  const shownQs = new URLSearchParams(shown).toString()

  return (
    <div className="space-y-4">
      <div className="no-print flex flex-wrap items-center gap-2">
        <PeriodBar period={period} onPeriod={setPeriod} custom={custom} onCustom={setCustom} today={today} idPrefix="pickers" />
        <span className="flex-1" />
        <button type="button" onClick={() => window.print()} className="h-9 rounded-lg border border-border bg-card px-3 text-sm font-semibold hover:bg-muted">Print / PDF</button>
        <a href={`/api/reports?view=pickers-xlsx&${shownQs}`} className="inline-flex h-9 items-center rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground hover:bg-primary/90">Download Excel</a>
      </div>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {rangeText(shown.from, shown.to)} · bills by bill date
        {loading && <span className="ml-2 font-medium text-foreground">Loading…</span>}
      </p>
      {err && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {err}<button type="button" onClick={() => setReload((x) => x + 1)} className="font-semibold underline">Try again</button>
        </div>
      )}

      <RateLine rates={rates} from={shown.from} to={shown.to} today={today} canEdit={canEditRate} onSaved={() => setReload((x) => x + 1)} />

      {data && (
        <div className={`space-y-4 transition-opacity ${loading ? 'opacity-60' : ''}`}>
          <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
            <Stat label="Pay to hand out" value={rs2(data.totals.payPaise)} sub={`${n(data.rows.filter((r) => r.pickerId !== NO_PICKER).length)} pickers`} />
            <Stat label="Pairs billed" value={n(data.totals.pairs)} sub="pairs on the final bills" />
            <Stat label="Bills" value={n(data.totals.bills)} sub="orders and direct bills" />
            <Stat label="Sets" value={n(data.totals.sets)} sub="as on the pick list (Master → Sets)" />
          </div>

          <section className={card}>
            <h2 className="border-b border-border px-4 py-3 text-sm font-bold">Pickers · tap a row for its bills</h2>
            {data.rows.length === 0 ? <p className="p-4 text-sm text-muted-foreground">No bills in this period.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-sm">
                  <thead><tr className="text-left text-xs text-muted-foreground">
                    <th className="px-4 py-2 font-semibold">Picker</th>
                    <th className="px-3 py-2 text-right font-semibold">Bills</th>
                    <th className="px-3 py-2 text-right font-semibold">Pairs</th>
                    <th className="px-3 py-2 text-right font-semibold">Sets</th>
                    {data.divisions.map((d) => <th key={d || 'other'} className="px-3 py-2 text-right font-semibold">{divisionLabel(d)}</th>)}
                    <th className="px-4 py-2 text-right font-semibold">Pay</th>
                  </tr></thead>
                  <tbody className="tabular-nums">
                    {data.rows.map((r) => {
                      const none = r.pickerId === NO_PICKER
                      return (
                        <Fragment key={r.pickerId}>
                          <tr className={`cursor-pointer border-t border-border hover:bg-muted/50 ${open === r.pickerId ? 'bg-muted/40' : ''}`} onClick={() => setOpen(open === r.pickerId ? null : r.pickerId)}>
                            <td className="px-4 py-2">
                              <button type="button" aria-expanded={open === r.pickerId} className="text-left font-semibold">
                                {open === r.pickerId ? '▾' : '▸'} {r.name}
                              </button>
                              {none && <span className="block text-xs text-amber-700 dark:text-amber-400">No pay: the bill names no picker</span>}
                            </td>
                            <td className="px-3 py-2 text-right">{n(r.bills)}</td>
                            <td className="px-3 py-2 text-right font-semibold">{n(r.pairs)}</td>
                            <td className="px-3 py-2 text-right">{n(r.sets)}</td>
                            {data.divisions.map((d) => <td key={d || 'other'} className="px-3 py-2 text-right text-muted-foreground">{r.divisions[d] ? n(r.divisions[d]) : '—'}</td>)}
                            <td className="px-4 py-2 text-right font-bold">{none ? '—' : rs2(r.payPaise)}</td>
                          </tr>
                          {open === r.pickerId && (
                            <tr className="border-t border-border bg-muted/20">
                              <td colSpan={5 + data.divisions.length} className="px-4 py-2"><PickerBills pickerId={r.pickerId} qs={shownQs} /></td>
                            </tr>
                          )}
                        </Fragment>
                      )
                    })}
                    <tr className="border-t-2 border-border font-bold">
                      <td className="px-4 py-2">Total</td>
                      <td className="px-3 py-2 text-right">{n(data.totals.bills)}</td>
                      <td className="px-3 py-2 text-right">{n(data.totals.pairs)}</td>
                      <td className="px-3 py-2 text-right">{n(data.totals.sets)}</td>
                      {data.divisions.map((d) => <td key={d || 'other'} className="px-3 py-2 text-right">{n(data.rows.reduce((t, r) => t + (r.divisions[d] ?? 0), 0))}</td>)}
                      <td className="px-4 py-2 text-right">{rs2(data.totals.payPaise)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <details className={`${card} px-4 py-3 text-sm`}>
            <summary className="cursor-pointer font-semibold">How pay is counted</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
              <li>Pay = pairs on the final bill × the rate per pair on the bill’s date. The picker is the one named on the order or direct bill.</li>
              <li>Cancelled bills earn nothing. An edited bill earns its final pairs. A box returned later on a credit note still counts: it was picked and billed.</li>
              <li>When the rate changes, bills before the change keep the old rate, so pay already worked out never changes.</li>
              <li>Sets: an article colour whose scanned sizes are exactly a set from Master → Sets (or 2, 3 … of it), as on the pick list. Boxes typed by hand have no size, so they count as pairs only.</li>
              <li>Division comes from the article master; articles without one show as Other.</li>
            </ul>
          </details>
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

/** One picker's bills, loaded when the row is opened (1 request). */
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
          <th className="py-1 pr-3 font-semibold">Date</th><th className="py-1 pr-3 font-semibold">Bill</th><th className="py-1 pr-3 font-semibold">Order</th>
          <th className="py-1 pr-3 font-semibold">Party</th><th className="py-1 pr-3 text-right font-semibold">Pairs</th><th className="py-1 pr-3 text-right font-semibold">Sets</th>
          <th className="py-1 text-right font-semibold">Pay</th>
        </tr></thead>
        <tbody>
          {bills.map((b) => (
            <tr key={b.billId} className="border-t border-border">
              <td className="py-1 pr-3">{b.billDate}</td>
              <td className="py-1 pr-3 font-semibold">{b.billNo}{b.direct && <span className="ml-1 rounded bg-muted px-1 text-[10px] font-medium text-muted-foreground">direct</span>}</td>
              <td className="py-1 pr-3 text-muted-foreground">{b.orderNumber}</td>
              <td className="py-1 pr-3">{b.party}{b.with?.length ? <span className="block text-xs text-sky-700 dark:text-sky-400">Shared with {b.with.join(', ')}</span> : null}</td>
              <td className="py-1 pr-3 text-right">{n(b.pairs)}</td>
              <td className="py-1 pr-3 text-right">{b.sets ? n(b.sets) : '—'}</td>
              <td className="py-1 text-right font-semibold">{b.ratePaise ? rs2(b.payPaise) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** The rate per pair in force, any change inside the period, and (admin) "Change rate". */
function RateLine({ rates, from, to, today, canEdit, onSaved }: { rates: RateStep[]; from: string; to: string; today: string; canEdit: boolean; onSaved: () => void }) {
  const [editing, setEditing] = useState(false)
  const [rupees, setRupees] = useState('')
  const [since, setSince] = useState(today)
  const [err, setErr] = useState('')
  const [saving, startSaving] = useTransition()
  if (!rates.length) return null
  const nowRate = rateOn(rates, today)
  const changes = rates.filter((s) => s.from > from && s.from <= to)
  const save = () => startSaving(async () => {
    setErr('')
    const r = await setPickerRateAction({ rupees, from: since })
    if (!r.ok) { setErr(r.error); return }
    setEditing(false); setRupees(''); onSaved()
  })
  return (
    <div className={`${card} flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm`}>
      <span>Pay per pair: <strong className="tabular-nums">{rateText(nowRate)}</strong></span>
      {changes.length > 0 && (
        <span className="text-muted-foreground">
          In this period: {[rateOn(rates, from), ...changes.map((c) => c.paise)].map(rateText).join(' → ')} (changed {changes.map((c) => c.from).join(', ')})
        </span>
      )}
      <span className="flex-1" />
      {canEdit && !editing && <button type="button" onClick={() => { setEditing(true); setRupees((nowRate / 100).toFixed(2)) }} className="no-print font-semibold text-primary hover:underline">Change rate</button>}
      {canEdit && editing && (
        <form className="no-print flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); save() }}>
          <label className="flex items-center gap-1">₹<span className="sr-only">Rate per pair in rupees</span>
            <input value={rupees} onChange={(e) => setRupees(e.target.value)} inputMode="decimal" className={`${inputCls} w-20`} autoFocus />
          </label>
          <label className="flex items-center gap-1 text-muted-foreground">a pair from
            <input type="date" value={since} onChange={(e) => e.target.value && setSince(e.target.value)} className={inputCls} />
          </label>
          <button type="submit" disabled={saving} className="h-9 rounded-lg bg-primary px-3 font-semibold text-primary-foreground disabled:opacity-60">{saving ? 'Saving…' : 'Save'}</button>
          <button type="button" onClick={() => { setEditing(false); setErr('') }} className="h-9 rounded-lg border border-border px-3">Cancel</button>
          <span className="w-full text-xs text-muted-foreground">Bills dated {since} and later use the new rate; earlier bills keep theirs.</span>
          {err && <span role="alert" className="w-full text-xs text-red-700 dark:text-red-400">{err}</span>}
        </form>
      )}
    </div>
  )
}
