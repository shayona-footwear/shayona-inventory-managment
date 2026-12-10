'use client'

// Stacked columns, one colour per person (Stocktake report). No chart library: plain divs, like the
// Reports → Sales day chart. Tap / point at a column → who is in it, below the chart (works on phones).
// A table view carries every number for anyone who cannot tell the colours apart.

import { useState } from 'react'
import { n } from '@/components/reports/shared'

export interface BarSeries { key: string; name: string; color: string }
export interface BarColumn { key: string; axis: string; label: string; parts: Map<string, number>; current?: boolean }

/** Plot height (inline: the same on every screen). */
const PLOT_PX = 208

const sumOf = (c: BarColumn) => [...c.parts.values()].reduce((t, v) => t + v, 0)

/** A round top for the axis: 10, 25, 50, 100, 250 … */
function niceMax(v: number): number {
  if (v <= 5) return 5
  const p = 10 ** Math.floor(Math.log10(v))
  return ([1, 2, 2.5, 5, 10].find((s) => s * p >= v) ?? 10) * p
}

export function StackedBars({ columns, series, unit, single, empty, hint, onOpen, openLabel, firstColumnHeader }: {
  columns: BarColumn[]; series: BarSeries[]; unit: string; single: boolean; empty: string; hint: string
  onOpen?: (key: string) => void; openLabel?: string; firstColumnHeader: string
}) {
  const [asTable, setAsTable] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const max = Math.max(0, ...columns.map(sumOf))
  const top = niceMax(max)
  const sel = columns.find((c) => c.key === picked) ?? null
  const fallback = 'var(--primary)'

  if (max === 0) return <p className="py-10 text-center text-sm text-muted-foreground">{empty}</p>

  const best = columns.reduce((a, c) => (sumOf(c) > sumOf(a) ? c : a), columns[0])

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        {!single && (
          <ul aria-label="People" className="flex flex-1 flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {series.map((s) => (
              <li key={s.key} className="flex items-center gap-1.5">
                <span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
                <span data-no-translate>{s.name}</span>
              </li>
            ))}
          </ul>
        )}
        <button type="button" onClick={() => setAsTable((x) => !x)} className="ml-auto h-8 rounded-lg border border-border px-2 text-xs font-semibold hover:bg-muted">
          {asTable ? 'Show as chart' : 'Show as table'}
        </button>
      </div>

      {asTable ? (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1 pr-2 font-semibold">{firstColumnHeader}</th>
                {!single && series.map((s) => <th key={s.key} className="py-1 pr-2 text-right font-semibold" data-no-translate>{s.name}</th>)}
                <th className="py-1 text-right font-semibold">Total</th>
              </tr>
            </thead>
            <tbody>
              {columns.filter((c) => sumOf(c) > 0).map((c) => (
                <tr key={c.key} className="border-t border-border">
                  <td className="whitespace-nowrap py-1 pr-2">{c.label}</td>
                  {!single && series.map((s) => <td key={s.key} className="py-1 pr-2 text-right">{c.parts.get(s.key) ? n(c.parts.get(s.key)!) : '–'}</td>)}
                  <td className="py-1 text-right font-semibold">{n(sumOf(c))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <figure className="m-0 flex gap-2" role="img" aria-label={`Highest: ${best.label}, ${n(sumOf(best))} ${unit}. Use "Show as table" for every number.`}>
            <div aria-hidden="true" className="relative w-9 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground" style={{ height: PLOT_PX }}>
              {[1, 0.5, 0].map((f) => <span key={f} className="absolute right-0" style={{ top: `${(1 - f) * 100}%`, transform: 'translateY(-50%)' }}>{n(top * f)}</span>)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="relative border-b border-border" style={{ height: PLOT_PX }} onPointerLeave={(e) => { if (e.pointerType === 'mouse') setPicked(null) }}>
                <div aria-hidden="true" className="absolute inset-x-0 top-0 border-t border-border/60" />
                <div aria-hidden="true" className="absolute inset-x-0 top-1/2 border-t border-border/60" />
                <div className="absolute inset-0 flex items-end gap-[2px]">
                  {columns.map((c) => {
                    const t = sumOf(c)
                    const shown = single ? [{ key: '__one', v: t, color: series[0]?.color ?? fallback }]
                      : series.map((s) => ({ key: s.key, v: c.parts.get(s.key) ?? 0, color: s.color })).filter((x) => x.v > 0)
                    return (
                      <button key={c.key} type="button" aria-label={`${c.label}: ${n(t)} ${unit}`} aria-pressed={picked === c.key}
                        onPointerEnter={(e) => { if (e.pointerType === 'mouse') setPicked(c.key) }}
                        onClick={() => setPicked((p) => (p === c.key ? null : c.key))}
                        className={`flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-t-md focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${picked === c.key ? 'bg-muted/70' : 'hover:bg-muted/50'}`}>
                        {/* Bar: at most 24 px wide, 2 px gap between people, 4 px round top (inline: fixed geometry). */}
                        <div className="flex flex-col-reverse" style={{ height: `${(t / top) * 100}%`, width: '70%', maxWidth: 24, gap: 2 }}>
                          {shown.map((x, i) => (
                            <div key={x.key}
                              style={{ flexGrow: x.v, flexBasis: 0, minHeight: 2, background: x.color, borderRadius: i === shown.length - 1 ? '4px 4px 0 0' : 0 }} />
                          ))}
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
              <div aria-hidden="true" className="mt-1 flex gap-[2px] text-[11px] text-muted-foreground">
                {columns.map((c) => <span key={c.key} className={`min-w-0 flex-1 overflow-visible whitespace-nowrap text-center ${c.current ? 'font-bold text-foreground' : ''}`}>{c.axis}</span>)}
              </div>
            </div>
          </figure>

          <div aria-live="polite" className="mt-3 min-h-[3rem] rounded-lg bg-muted/40 px-3 py-2 text-sm">
            {!sel ? <p className="text-xs text-muted-foreground">{hint}</p> : (
              <div>
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-semibold">{sel.label}</span>
                  <span className="tabular-nums text-muted-foreground">{n(sumOf(sel))} {unit}</span>
                  {onOpen && !sel.current && (
                    <button type="button" onClick={() => onOpen(sel.key)} className="ml-auto text-xs font-semibold text-primary hover:underline">{openLabel ?? 'Open'}</button>
                  )}
                </div>
                {!single && sumOf(sel) > 0 && (
                  <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                    {series.filter((s) => (sel.parts.get(s.key) ?? 0) > 0)
                      .sort((a, b) => (sel.parts.get(b.key) ?? 0) - (sel.parts.get(a.key) ?? 0))
                      .map((s) => (
                        <li key={s.key} className="flex items-center gap-1.5">
                          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
                          <span data-no-translate>{s.name}</span>
                          <span className="font-semibold tabular-nums">{n(sel.parts.get(s.key)!)}</span>
                        </li>
                      ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
