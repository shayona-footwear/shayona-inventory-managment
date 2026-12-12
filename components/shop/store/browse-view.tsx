'use client'

// Article list with filters (division, segment, type, size, MRP, extra discount) and sorting. Filters
// live in the address, so Back and a shared link work. Everything runs on the phone: no server call.

import { useEffect, useMemo, useRef, useState } from 'react'
import { SlidersHorizontal, X } from 'lucide-react'
import { SHOP_SORTS, filterProducts, filterTitle, type ShopFilter, type ShopProduct, type ShopSort } from '@/lib/shop/store-model'
import { ProductCard } from './product-card'
import { useStore } from './store-context'
import { useBackdropClose } from '@/lib/use-backdrop-close'

const PAGE = 48

type ListKey = 'division' | 'segment' | 'type'

function FilterPanel({ filter, onFilter, products }: { filter: ShopFilter; onFilter: (f: ShopFilter) => void; products: ShopProduct[] }) {
  const { facets } = useStore()
  const [min, setMin] = useState(filter.minMrp != null ? String(filter.minMrp) : '')
  const [max, setMax] = useState(filter.maxMrp != null ? String(filter.maxMrp) : '')
  useEffect(() => { setMin(filter.minMrp != null ? String(filter.minMrp) : ''); setMax(filter.maxMrp != null ? String(filter.maxMrp) : '') }, [filter.minMrp, filter.maxMrp])
  // How many articles each choice would show with the other filters kept.
  const count = (k: keyof ShopFilter, v: unknown) => filterProducts(products, { ...filter, [k]: v }).length
  const group = (k: ListKey, title: string, values: string[]) => values.length > 0 && (
    <fieldset className="space-y-1">
      <legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</legend>
      {values.map((v) => {
        const on = filter[k] === v
        const n = on ? null : count(k, v)
        if (n === 0) return null
        return (
          <button key={v} type="button" aria-pressed={on} onClick={() => onFilter({ ...filter, [k]: on ? undefined : v })}
            className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-sm ${on ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}>
            <span className="font-medium">{v}</span>{n != null && <span className={`text-xs ${on ? '' : 'text-muted-foreground'}`}>{n}</span>}
          </button>
        )
      })}
    </fieldset>
  )
  const applyMrp = () => {
    const a = min.trim() ? Number(min) : undefined; const b = max.trim() ? Number(max) : undefined
    onFilter({ ...filter, minMrp: a != null && Number.isFinite(a) ? a : undefined, maxMrp: b != null && Number.isFinite(b) ? b : undefined })
  }
  return (
    <div className="space-y-5">
      {facets.discounts > 0 && (
        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-red-600/30 bg-red-600/5 px-3 py-2.5">
          <span className="text-sm font-semibold text-red-700 dark:text-red-300">Extra discount only</span>
          <input type="checkbox" checked={!!filter.discount} onChange={(e) => onFilter({ ...filter, discount: e.target.checked || undefined })} className="h-5 w-5 accent-red-600" />
        </label>
      )}
      {group('type', 'Type', facets.types)}
      {group('segment', 'Segment', facets.segments)}
      {group('division', 'Division', facets.divisions)}
      <fieldset>
        <legend className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Size</legend>
        <div className="flex flex-wrap gap-1.5">
          {facets.sizes.map((s) => {
            const on = filter.size === s
            return (
              <button key={s} type="button" aria-pressed={on} onClick={() => onFilter({ ...filter, size: on ? undefined : s })}
                className={`h-9 min-w-9 rounded-lg border px-2 text-sm font-semibold ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:bg-muted'}`}>{s}</button>
            )
          })}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">MRP (₹)</legend>
        <div className="flex items-center gap-2">
          <input value={min} onChange={(e) => setMin(e.target.value.replace(/[^\d]/g, ''))} onBlur={applyMrp} onKeyDown={(e) => e.key === 'Enter' && applyMrp()} inputMode="numeric" placeholder="Min" aria-label="Lowest MRP"
            className="h-10 w-full rounded-lg border border-input bg-background px-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring" />
          <span className="text-muted-foreground">–</span>
          <input value={max} onChange={(e) => setMax(e.target.value.replace(/[^\d]/g, ''))} onBlur={applyMrp} onKeyDown={(e) => e.key === 'Enter' && applyMrp()} inputMode="numeric" placeholder="Max" aria-label="Highest MRP"
            className="h-10 w-full rounded-lg border border-input bg-background px-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring" />
        </div>
      </fieldset>
    </div>
  )
}

/** Chips for the filters that are on, each with × to take it off. */
function ActiveChips({ filter, onFilter }: { filter: ShopFilter; onFilter: (f: ShopFilter) => void }) {
  const chips: Array<{ label: string; off: ShopFilter }> = []
  if (filter.discount) chips.push({ label: 'Extra discount', off: { ...filter, discount: undefined } })
  for (const k of ['type', 'segment', 'division'] as const) if (filter[k]) chips.push({ label: filter[k]!, off: { ...filter, [k]: undefined } })
  if (filter.codes) chips.push({ label: `Code ${filter.codes}`, off: { ...filter, codes: undefined } })
  if (filter.size) chips.push({ label: `Size ${filter.size}`, off: { ...filter, size: undefined } })
  if (filter.minMrp != null || filter.maxMrp != null) chips.push({ label: `MRP ${filter.minMrp ?? 0}–${filter.maxMrp ?? '…'}`, off: { ...filter, minMrp: undefined, maxMrp: undefined } })
  if (filter.q) chips.push({ label: `“${filter.q}”`, off: { ...filter, q: undefined } })
  if (chips.length === 0) return null
  return (
    <div className="flex flex-wrap gap-1.5">
      {chips.map((c) => (
        <button key={c.label} type="button" onClick={() => onFilter(c.off)} className="flex h-8 items-center gap-1 rounded-full border border-border bg-muted/50 pl-3 pr-2 text-xs font-semibold hover:bg-muted">
          {c.label}<X className="h-3.5 w-3.5" aria-hidden /><span className="sr-only">remove</span>
        </button>
      ))}
      {chips.length > 1 && <button type="button" onClick={() => onFilter({})} className="h-8 px-2 text-xs font-semibold text-primary hover:underline">Clear all</button>}
    </div>
  )
}

export function BrowseView({ filter, sort, title, onFilter, onSort }: {
  filter: ShopFilter; sort: ShopSort; title: string | null
  onFilter: (f: ShopFilter) => void; onSort: (s: ShopSort) => void
}) {
  const { products } = useStore()
  const list = useMemo(() => filterProducts(products, filter, sort), [products, filter, sort])
  const [shown, setShown] = useState(PAGE)
  const [panel, setPanel] = useState(false)
  const backdrop = useBackdropClose(() => setPanel(false))
  useEffect(() => { setShown(PAGE) }, [filter, sort])

  // Next page as the bottom comes near (no server call; photos load lazily).
  const moreRef = useRef<HTMLDivElement>(null)
  const hasMore = list.length > shown
  useEffect(() => {
    const el = moreRef.current
    if (!el || !hasMore || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setShown((n) => n + PAGE) }, { rootMargin: '0px 0px 800px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [hasMore, shown])

  return (
    <div className="lg:grid lg:grid-cols-[15rem_1fr] lg:gap-8">
      <aside className="hidden lg:block">
        <div className="sticky top-36 max-h-[calc(100dvh-10rem)] overflow-y-auto pr-1"><FilterPanel filter={filter} onFilter={onFilter} products={products} /></div>
      </aside>
      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div className="min-w-0">
            <h1 className="font-display text-xl font-bold leading-tight sm:text-2xl">{title || filterTitle(filter)}</h1>
            <p className="text-sm text-muted-foreground">{`${list.length} article${list.length === 1 ? '' : 's'}`}</p>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setPanel(true)} className="flex h-10 items-center gap-1.5 rounded-xl border border-border px-3 text-sm font-semibold hover:bg-muted lg:hidden">
              <SlidersHorizontal className="h-4 w-4" aria-hidden />Filters
            </button>
            <label className="flex h-10 items-center gap-1.5 rounded-xl border border-border px-2 text-sm">
              <span className="sr-only sm:not-sr-only sm:text-muted-foreground">Sort</span>
              <select value={sort} onChange={(e) => onSort(e.target.value as ShopSort)} className="h-full bg-transparent pr-1 font-semibold outline-none">
                {SHOP_SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </label>
          </div>
        </div>
        <ActiveChips filter={filter} onFilter={onFilter} />
        {list.length === 0 && <p className="py-16 text-center text-sm text-muted-foreground">Nothing matches. Try another word or take a filter off.</p>}
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
          {list.slice(0, shown).map((p) => <li key={p.key}><ProductCard product={p} className="h-full" /></li>)}
        </ul>
        {hasMore && (
          <div ref={moreRef} className="pt-2">
            <button type="button" onClick={() => setShown((n) => n + PAGE)} className="mx-auto block h-11 rounded-xl border border-border px-5 text-sm font-semibold hover:bg-muted">
              {`Show more (${list.length - shown} more)`}
            </button>
          </div>
        )}
      </div>

      {panel && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/60 lg:hidden" {...backdrop}>
          <div role="dialog" aria-modal="true" aria-label="Filters" onClick={(e) => e.stopPropagation()} className="flex h-full w-[88%] max-w-sm flex-col bg-background shadow-2xl">
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <p className="text-base font-bold">Filters</p>
              <button type="button" onClick={() => setPanel(false)} aria-label="Close filters" className="flex h-10 w-10 items-center justify-center rounded-xl hover:bg-muted"><X className="h-5 w-5" aria-hidden /></button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4"><FilterPanel filter={filter} onFilter={onFilter} products={products} /></div>
            <div className="border-t border-border p-3">
              <button type="button" onClick={() => setPanel(false)} className="h-12 w-full rounded-xl bg-primary text-base font-bold text-primary-foreground">{`Show ${list.length} articles`}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
