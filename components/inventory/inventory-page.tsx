'use client'

import { Suspense, useCallback, useEffect, useRef, useState, useTransition } from 'react'
import { PageHeader } from '@/app/orders/_components/shared'
import { PageNav } from '@/components/page-nav'
import Link from 'next/link'
import { ImageOff, Images, LayoutGrid, List, ScanBarcode } from 'lucide-react'
import { useHashTab } from '@/lib/use-hash-tab'
import { useUrlFilters } from '@/lib/use-url-filters'
import { useListKeys } from '@/lib/shortcuts/list'
import { useTabKeys } from '@/lib/shortcuts/tabs'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { OverviewLoading, OverviewTab } from './overview-tab'
import type { InventoryInsights } from '@/lib/inventory/insights'
import { FilterBar, FiltersButton, activeFilterCount, type ColumnFilterDef, type FilterValues } from '@/components/column-filters'
import { SEGMENTS } from '@/lib/catalog/assortments'

// Inventory → Stock filters (applied in the database query; the list loads 50 at a time).
const STOCK_FILTERS: ColumnFilterDef<StockVariant>[] = [
  { key: 'name', label: 'Article', kind: 'text', get: v => v.artName },
  { key: 'code', label: 'Article code', kind: 'text', get: v => v.artCode },
  { key: 'color', label: 'Colour', kind: 'text', get: v => v.color },
  { key: 'colorCode', label: 'Colour code', kind: 'text', get: v => v.colorCode },
  { key: 'segment', label: 'Segment', kind: 'select', options: SEGMENTS, get: () => '' },
  { key: 'division', label: 'Division', kind: 'select', options: DIVISIONS, get: v => v.division },
]
import { DIVISIONS } from '@/lib/catalog/assortments'
import {
  correctStockAction, getMovements, getStockPage, getStockSummary, getUnscannedDispatch, getVariantDetail, undoCorrectionAction,
} from '@/app/actions/inventory'
import type { Movement, MovementKind, StockSummary, StockVariant, UnscannedDispatch, VariantDetail } from '@/lib/inventory/stock-queries'
import { DialogKeys } from '@/components/dialog-keys'

interface Props {
  initialSummary: StockSummary
  initialStock: { rows: StockVariant[]; total: number }
  /** Overview figures started on the server with the page (streamed); null = load them on the phone. */
  initialInsights?: Promise<InventoryInsights | null>
  staff: { id: string; name: string }[]
  canAdjust: boolean
  /** Shows the Stocktake button (the godown count at /scanner, scan.record). */
  canStocktake: boolean
  /** Shows the Stock photos button (WhatsApp photos of stock, /inventory/photos; stockphotos.share). */
  canStockPhotos?: boolean
}

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
const num = new Intl.NumberFormat('en-IN')
const when = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const inputCls = 'rounded-lg border border-border bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring'

const KIND_LABEL: Record<MovementKind, string> = { scan: 'Stocktake', received: 'Sealed carton · purchase', billed: 'Billed', undo: 'Undo', correction: 'Correction', other: 'Other' }
/** What each movement is, in the owner's words (7 Dec 2026: "Carton received" was unclear). */
const TYPE_LABEL: Record<string, { label: string; help: string }> = {
  stocktake_scan: { label: 'Box scanned', help: 'One box scanned into stock with the warehouse scanner.' },
  stocktake_manual: { label: 'Hand count', help: 'Pairs typed in by hand at stocktake (no label scanned).' },
  stocktake_carton: { label: 'Sealed carton · stocktake', help: 'Unopened carton counted at stocktake: pairs per size come from its carton assortment.' },
  receipt: { label: 'Sealed carton · purchase', help: 'Unopened carton received against a supplier bill in Purchases: pairs per size come from its carton assortment. Boxes inside are not scanned one by one.' },
  provenance_transfer: { label: 'Box from carton', help: 'Before 9 Dec 2026 only: a box scan also took one pair off carton stock. Stopped and undone, as the box may not have come from a carton.' },
  legacy_import: { label: 'Old stock import', help: 'Opening stock loaded from the old software.' },
  dispatch: { label: 'Billed', help: 'Pair sent out on a bill.' },
  reversal: { label: 'Undo', help: 'Cancels an earlier movement (undone scan, bill or correction).' },
  adjustment: { label: 'Correction', help: 'Stock corrected by hand.' },
}
const monthName = (ym: string) => new Date(`${ym}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })
function madeLabel(from: string, to: string): string {
  if (from && to) return from === to ? `in ${monthName(from)}` : `${monthName(from)} – ${monthName(to)}`
  return from ? `from ${monthName(from)}` : `up to ${monthName(to)}`
}
/** Reasons the system writes on every row of a type; the type label already says it. */
const GENERIC_REASON = new Set(['carton received', 'carton counted at stocktake'])
const mfgDate = (iso: string) => new Date(`${iso.length === 7 ? `${iso}-01` : iso}T00:00:00`).toLocaleDateString('en-IN',
  iso.length === 7 ? { month: 'short', year: 'numeric' } : { day: '2-digit', month: 'short', year: 'numeric' })
const KIND_STYLE: Record<MovementKind, string> = {
  scan: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300',
  received: 'bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-300',
  billed: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300',
  undo: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
  correction: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
  other: 'bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-300',
}

function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // Plain-http LAN testing has no crypto.randomUUID.
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

/** Inventory: stock on hand per article / colour / size, its value at MRP, and the movement history. */
/** Sections (sidebar sub-items on computers, tab row on phones). */
const INVENTORY_TABS = ['overview', 'stock', 'movements', 'dispatch'] as const
const INVENTORY_LABEL: Record<string, string> = { overview: 'Overview', stock: 'Stock', movements: 'Movements', dispatch: 'Unscanned dispatch' }

export function InventoryPage({ initialSummary, initialStock, initialInsights, staff, canAdjust, canStocktake, canStockPhotos }: Props) {
  const [summary, setSummary] = useState(initialSummary)
  const [tab, setTab] = useHashTab(INVENTORY_TABS, 'overview')
  useTabKeys(INVENTORY_TABS.map((t) => ({ value: t, label: INVENTORY_LABEL[t] })), setTab, { group: 'Inventory tabs' })
  const [openId, setOpenId] = useState<number | null>(null)
  // Overview stays on the page once shown, so going back to it is instant (no new server call). The
  // figures sent with the page are used only if Overview opens within 2 minutes; later it loads fresh.
  const pageLoadedAt = useRef(0)
  const [overview, setOverview] = useState<{ fromPage: boolean } | null>(null)
  useEffect(() => { if (!pageLoadedAt.current) pageLoadedAt.current = Date.now() }, [])
  useEffect(() => {
    if (tab === 'overview') setOverview((o) => o ?? { fromPage: Date.now() - (pageLoadedAt.current || Date.now()) < 120_000 })
  }, [tab])
  const [stockPatch, setStockPatch] = useState<StockVariant | null>(null)

  const refreshSummary = useCallback(() => { getStockSummary().then(setSummary).catch(() => {}) }, [])

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-7xl mx-auto px-4 py-6">
        {/* Wraps on narrow phones: the buttons go under the title instead of over its subtitle (audit UI-04). */}
        <div className="flex flex-wrap items-start justify-between gap-x-2 mb-2">
          <PageHeader title={`Inventory · ${INVENTORY_LABEL[tab] ?? ''}`} subtitle="Stock health, what sells, and every movement" />
          <div className="mb-4 sm:mb-6 flex shrink-0 items-center gap-2">
            {/* WhatsApp stock photos (owner, 15 Dec 2026): reachable on phones too, where the sidebar is hidden. */}
            {canStockPhotos && (
              <Link
                href="/inventory/photos"
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-semibold transition-colors hover:bg-muted active:scale-95"
              >
                <Images className="h-4 w-4" aria-hidden />
                <span className="hidden sm:inline">Stock photos</span><span className="sm:hidden">Photos</span>
              </Link>
            )}
            {/* The godown count moved here from the home page (owner, 6 Dec 2026). */}
            {canStocktake && (
              <Link
                href="/scanner"
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 active:scale-95"
              >
                <ScanBarcode className="h-4 w-4" aria-hidden />
                Stocktake
              </Link>
            )}
            <PageNav />
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-3">
          <Tile label="Pairs in stock" value={num.format(summary.pairs)} />
          <Tile label="Value at MRP" value={inr.format(summary.value)} hint={summary.unvaluedPairs ? `${num.format(summary.unvaluedPairs)} pairs have no MRP` : undefined} />
          <Tile label="Articles in stock" value={num.format(summary.variantsInStock)} hint={`${num.format(summary.sizesInStock)} sizes`} />
          <Tile label="Movements today" value={num.format(summary.movementsToday)} />
        </div>
        {(summary.negativeSizes > 0 || summary.waitingScans > 0) && (
          <div className="mb-4 space-y-1.5 text-xs">
            {summary.negativeSizes > 0 && (
              <p className="rounded-lg px-3 py-2 bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-300">
                {summary.negativeSizes} size{summary.negativeSizes === 1 ? '' : 's'} below zero — check and correct them.
              </p>
            )}
            {summary.waitingScans > 0 && (
              <p className="rounded-lg px-3 py-2 bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                {num.format(summary.waitingPairs)} scanned pairs ({summary.waitingScans} scans) are waiting for their article to be added — not counted above.{' '}
                <a href="/master#articles" className="underline">Master → Articles → Missing articles</a>
              </p>
            )}
          </div>
        )}

        <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="w-full">
          <TabsList className="flex w-full mb-4 md:hidden">
            <TabsTrigger value="overview" className="text-xs sm:text-sm">Overview</TabsTrigger>
            <TabsTrigger value="stock" className="text-xs sm:text-sm">Stock</TabsTrigger>
            <TabsTrigger value="movements" className="text-xs sm:text-sm">Movements</TabsTrigger>
            <TabsTrigger value="dispatch" className="text-xs sm:text-sm">Unscanned dispatch ({num.format(summary.unscannedDispatch)})</TabsTrigger>
          </TabsList>
          <TabsContent value="overview" keepMounted>
            {overview && (
              <Suspense fallback={<OverviewLoading />}>
                <OverviewTab onOpen={setOpenId} initial={overview.fromPage ? initialInsights : undefined} />
              </Suspense>
            )}
          </TabsContent>
          <TabsContent value="stock">
            <StockTab initial={initialStock} onOpen={setOpenId} patch={stockPatch} />
          </TabsContent>
          <TabsContent value="movements">
            {tab === 'movements' && <MovementsTab staff={staff} onOpen={setOpenId} />}
          </TabsContent>
          <TabsContent value="dispatch">
            {tab === 'dispatch' && <DispatchTab />}
          </TabsContent>
        </Tabs>
      </div>

      {openId != null && (
        <VariantDialog
          articleId={openId}
          canAdjust={canAdjust}
          onClose={() => setOpenId(null)}
          onChanged={(v) => { setStockPatch(v); refreshSummary() }}
        />
      )}
    </div>
  )
}

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-border bg-card p-3 sm:p-4">
      <p className="text-[11px] text-muted-foreground font-medium uppercase tracking-wide">{label}</p>
      <p className="text-xl sm:text-2xl font-bold mt-1 text-foreground tabular-nums">{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground mt-0.5">{hint}</p>}
    </div>
  )
}

function SizeChips({ sizes, compact }: { sizes: StockVariant['sizes']; compact?: boolean }) {
  // Stacked boxes like the article dialog (owner, 8 Dec 2026: the inline "6 2" chips were hard to
  // read): size on top, pairs big and bold below. Sizes with no pairs are faded and dashed.
  const box = `inline-flex flex-col items-center rounded-lg border leading-tight tabular-nums ${compact ? 'min-w-[2.25rem] px-1.5 py-0.5' : 'min-w-[2.75rem] px-2 py-1'}`
  const madeOn = sizes.some((s) => s.made != null)
  return (
    <div className={`flex flex-wrap ${compact ? 'gap-1' : 'gap-1.5'}`}>
      {sizes.map((s) => {
        // Made filter on: pairs made in the months (big) and the size's pairs in stock below.
        const n = madeOn ? (s.made ?? 0) : s.pairs
        const tone = s.pairs < 0 ? 'border-red-400 bg-red-50 text-red-800 dark:border-red-700 dark:bg-red-950/40 dark:text-red-200'
          : n === 0 ? 'border-dashed border-border text-muted-foreground opacity-50'
            : madeOn ? 'border-sky-400 bg-sky-50 text-sky-900 dark:border-sky-600 dark:bg-sky-950/50 dark:text-sky-50'
              : 'border-zinc-300 bg-zinc-50 text-foreground dark:border-zinc-600 dark:bg-zinc-800/70'
        return (
          <span key={s.skuId} className={`${box} ${tone}`}>
            <span className="text-xs font-medium opacity-80">{s.size}</span>
            <span className={`${compact ? 'text-sm' : 'text-base'} font-bold`}>{n}</span>
            {madeOn && <span className="text-[10px] opacity-75">{`of ${s.pairs}`}</span>}
          </span>
        )
      })}
    </div>
  )
}

// ── Stock ──────────────────────────────────────────────────────────────

/** Article photo on white (catalogue photos have white backgrounds), or a quiet "No photo" box. */
function ArticlePhoto({ src, className }: { src: string | null; className: string }) {
  if (!src) {
    return (
      <div className={`${className} flex flex-col items-center justify-center gap-1 bg-muted/50 text-muted-foreground`}>
        <ImageOff className="h-6 w-6 opacity-50" aria-hidden />
        <span className="text-[11px]">No photo</span>
      </div>
    )
  }
  // eslint-disable-next-line @next/next/no-img-element -- photos already small (Blob, ≤1000 px), no image optimiser
  return <img src={src} alt="" loading="lazy" decoding="async" className={`${className} bg-white object-contain`} />
}

type StockView = 'cards' | 'list'
const VIEW_KEY = 'inventory.stock.view'

/** One article colour as a card (owner, 15 Dec 2026: "like the Stock photos cards"): photo, name, sizes, pairs. */
function StockCard({ v, onOpen }: { v: StockVariant; onOpen: (id: number) => void }) {
  return (
    <button type="button" data-list-row onClick={() => onOpen(v.articleId)}
      className="flex flex-col overflow-hidden rounded-xl border border-border bg-card text-left transition hover:ring-2 hover:ring-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <ArticlePhoto src={v.photo} className="aspect-square w-full" />
      <div className="flex flex-1 flex-col gap-1.5 p-2">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-foreground">{v.artName}</p>
            <p className="truncate text-xs text-muted-foreground">{v.color}</p>
            <p className="truncate font-mono text-[10px] text-muted-foreground">
              {v.artCode} {v.colorCode}{v.division ? <span className="font-sans"> · {v.division}</span> : null}
              {!v.active && <span className="font-sans"> · retired</span>}
            </p>
          </div>
          {v.made != null ? (
            <div className="shrink-0 text-right leading-tight">
              <p className="text-base font-bold tabular-nums text-sky-700 dark:text-sky-300">{num.format(v.made)}</p>
              <p className="text-[10px] text-muted-foreground">{`made · of ${num.format(v.pairs)}`}</p>
            </div>
          ) : (
            <div className="shrink-0 text-right leading-tight">
              <p className={`text-base font-bold tabular-nums ${v.pairs < 0 ? 'text-red-600 dark:text-red-400' : 'text-foreground'}`}>{num.format(v.pairs)}</p>
              <p className="text-[10px] text-muted-foreground">pairs</p>
            </div>
          )}
        </div>
        <SizeChips sizes={v.sizes} compact />
        {v.made == null && v.value > 0 && <p className="mt-auto text-[11px] text-muted-foreground tabular-nums">{inr.format(v.value)} at MRP</p>}
      </div>
    </button>
  )
}

function StockTab({ initial, onOpen, patch }: { initial: { rows: StockVariant[]; total: number }; onOpen: (id: number) => void; patch: StockVariant | null }) {
  const [rows, setRows] = useState(initial.rows)
  const [total, setTotal] = useState(initial.total)
  const [page, setPage] = useState(0)
  const [filters, setFilters] = useState<FilterValues>({})
  const [showEmpty, setShowEmpty] = useState(false)
  // Made from / up to ('YYYY-MM', '' = open): only stock made in those months (box or carton label).
  const [madeFrom, setMadeFrom] = useState('')
  const [madeTo, setMadeTo] = useState('')
  const [madeTotal, setMadeTotal] = useState(0)
  const madeOn = Boolean(madeFrom || madeTo)
  const [error, setError] = useState('')
  const [busy, start] = useTransition()
  // Cards with photos by default; List is the older compact rows. Remembered on this device.
  const [view, setView] = useState<StockView>('cards')
  useEffect(() => { if (localStorage.getItem(VIEW_KEY) === 'list') setView('list') }, [])
  const chooseView = (v: StockView) => { setView(v); try { localStorage.setItem(VIEW_KEY, v) } catch { /* private mode */ } }
  // Opened from Ctrl+K "# " search (/inventory?f.code=…#stock): show the article even with no stock.
  useUrlFilters(['code', 'name'], (v) => { setFilters((f) => ({ ...f, ...v })); setShowEmpty(true) })
  const listRef = useRef<HTMLDivElement>(null)
  useListKeys(listRef, { label: 'Stock list' })
  const fq = useDebounced(JSON.stringify(filters))
  const query = (page: number) => {
    const v = JSON.parse(fq) as FilterValues
    return { name: v.name, code: v.code, color: v.color, colorCode: v.colorCode, segment: v.segment || undefined, division: v.division || undefined, inStockOnly: !showEmpty, page,
      madeFrom: madeFrom || undefined, madeTo: madeTo || undefined }
  }
  const first = useRef(true)
  const req = useRef(0)

  // Re-query when a filter changes (the first render already has page 0 from the server).
  useEffect(() => {
    if (first.current) { first.current = false; return }
    const id = ++req.current
    start(async () => {
      try {
        const r = await getStockPage(query(0))
        if (id !== req.current) return
        setRows(r.rows); setTotal(r.total); setMadeTotal(r.madeTotal ?? 0); setPage(0); setError('')
      } catch (e) { if (id === req.current) setError(errText(e, 'Could not load stock.')) }
    })
  }, [fq, showEmpty, madeFrom, madeTo])

  // A correction in the detail dialog: replace that row in place.
  useEffect(() => {
    // With the Made filter on, keep the row's made figures (the dialog does not know the months).
    if (patch) setRows((rs) => rs.map((r) => (r.articleId !== patch.articleId ? r : r.made == null ? patch
      : { ...patch, made: r.made, sizes: patch.sizes.map((s) => ({ ...s, made: r.sizes.find((x) => x.skuId === s.skuId)?.made ?? 0 })) })))
  }, [patch])

  function loadMore() {
    const next = page + 1
    const id = ++req.current
    start(async () => {
      try {
        const r = await getStockPage(query(next))
        if (id !== req.current) return
        setRows((rs) => [...rs, ...r.rows]); setTotal(r.total); setPage(next)
      } catch (e) { setError(errText(e, 'Could not load more.')) }
    })
  }

  return (
    <div ref={listRef}>
      <FilterBar className="mb-2" defs={STOCK_FILTERS} values={filters} onChange={setFilters} />
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <FiltersButton className="sm:hidden" defs={STOCK_FILTERS} values={filters} onChange={setFilters} />
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={showEmpty} disabled={madeOn} onChange={(e) => setShowEmpty(e.target.checked)} className="accent-foreground" />
          Show articles with no stock
        </label>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          Made from
          <input type="month" value={madeFrom} max={madeTo || undefined} onChange={(e) => setMadeFrom(e.target.value)} className={`${inputCls} text-xs py-1 px-2`} />
        </label>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          up to
          <input type="month" value={madeTo} min={madeFrom || undefined} onChange={(e) => setMadeTo(e.target.value)} className={`${inputCls} text-xs py-1 px-2`} />
        </label>
        {madeOn && <button type="button" onClick={() => { setMadeFrom(''); setMadeTo('') }} className="rounded-lg border border-border px-2 py-1 text-xs font-medium hover:bg-muted">Clear months</button>}
        <div className="ml-auto flex overflow-hidden rounded-lg border border-border text-xs font-medium" role="radiogroup" aria-label="Show as">
          {([['cards', 'Cards', LayoutGrid], ['list', 'List', List]] as const).map(([k, label, Icon]) => (
            <button key={k} type="button" role="radio" aria-checked={view === k} onClick={() => chooseView(k)}
              className={`flex items-center gap-1 px-2.5 py-1.5 ${view === k ? 'bg-foreground text-background' : 'hover:bg-muted'}`}>
              <Icon className="h-3.5 w-3.5" aria-hidden />{label}
            </button>
          ))}
        </div>
      </div>
      {madeOn && (
        <p className="text-[11px] text-muted-foreground mb-2">Made month from the box label, or the carton label date for sealed cartons. Hand-counted pairs have no month and are left out. Chips: made then / in stock.</p>
      )}
      <p className="text-xs text-muted-foreground mb-2">
        {busy && rows.length === 0 ? 'Loading…' : `${num.format(total)} article${total === 1 ? '' : 's'}${madeOn ? ` · ${num.format(madeTotal)} pairs made ${madeLabel(madeFrom, madeTo)}` : ''}${busy ? ' · updating…' : ''}`}
      </p>
      {error && <p role="alert" className="mb-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      {!busy && rows.length === 0 && (
        <p className="text-center py-10 text-sm text-muted-foreground">
          {madeOn ? 'No pairs in stock were made in these months.' : activeFilterCount(filters) ? 'Nothing matches.' : showEmpty ? 'No articles.' : 'No stock yet. Scanned boxes appear here.'}
        </p>
      )}

      {view === 'cards' && (
        <div className={`grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 ${rows.length ? '' : 'hidden'} ${busy ? 'opacity-70' : ''}`}>
          {rows.map((v) => <StockCard key={v.articleId} v={v} onOpen={onOpen} />)}
        </div>
      )}
      <div className={`rounded-xl border border-border divide-y divide-border overflow-hidden ${rows.length && view === 'list' ? '' : 'hidden'} ${busy ? 'opacity-70' : ''}`}>
        {view === 'list' && rows.map((v) => (
          <button key={v.articleId} data-list-row onClick={() => onOpen(v.articleId)} className="w-full text-left px-3 sm:px-4 py-3 hover:bg-muted/40 transition-colors flex gap-3">
            <ArticlePhoto src={v.photo} className="h-14 w-14 shrink-0 rounded-lg border border-border" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-foreground truncate">
                {v.artName} <span className="font-normal text-muted-foreground">· {v.color}</span>
                {!v.active && <span className="ml-1.5 rounded bg-muted px-1 text-[10px] text-muted-foreground align-middle">retired</span>}
              </p>
              <p className="text-[11px] text-muted-foreground font-mono mb-1.5">{v.artCode} {v.colorCode}{v.division ? <span className="font-sans"> · {v.division}</span> : null}</p>
              <SizeChips sizes={v.sizes} />
            </div>
            {v.made != null ? (
              <div className="text-right shrink-0">
                <p className="text-lg font-bold tabular-nums text-sky-700 dark:text-sky-300">{num.format(v.made)}</p>
                <p className="text-[11px] text-muted-foreground">made then</p>
                <p className="text-xs text-muted-foreground tabular-nums mt-0.5">{`of ${num.format(v.pairs)} pairs`}</p>
              </div>
            ) : (
            <div className="text-right shrink-0">
              <p className={`text-lg font-bold tabular-nums ${v.pairs < 0 ? 'text-red-600 dark:text-red-400' : 'text-foreground'}`}>{num.format(v.pairs)}</p>
              <p className="text-[11px] text-muted-foreground">pairs</p>
              {v.value > 0 && <p className="text-xs text-muted-foreground tabular-nums mt-0.5">{inr.format(v.value)}</p>}
            </div>
            )}
          </button>
        ))}
      </div>
      {rows.length < total && (
        <button type="button" data-show-more onClick={loadMore} disabled={busy} className="mt-3 w-full rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50">
          {busy ? 'Loading…' : `Show more (${num.format(total - rows.length)} left)`}
        </button>
      )}
    </div>
  )
}

// ── Movements ──────────────────────────────────────────────────────────

function MovementRow({ m, onOpen, action }: { m: Movement; onOpen?: () => void; action?: React.ReactNode }) {
  const body = (
    <>
      <div className="w-[68px] shrink-0 text-[11px] text-muted-foreground tabular-nums leading-tight pt-0.5">{when.format(new Date(m.at))}</div>
      <div className="flex-1 min-w-0">
        <p className="text-sm text-foreground truncate">
          {m.artName} <span className="text-muted-foreground">· {m.color} · size {m.size}</span>
        </p>
        <p className="text-[11px] text-muted-foreground">
          <span title={TYPE_LABEL[m.movementType]?.help} className={`rounded-full px-1.5 py-px mr-1.5 text-[10px] font-medium ${KIND_STYLE[m.kind]}`}>{TYPE_LABEL[m.movementType]?.label ?? KIND_LABEL[m.kind]}</span>
          {m.userName || '—'}
          {m.made && <span className="font-semibold text-foreground">{` · MFG ${mfgDate(m.made)}`}</span>}
          {`${m.mrp != null ? ` · MRP ₹${m.mrp}` : ''}${m.billRef ? ` · bill ${m.billRef}` : ''}${m.undone ? ' · undone' : ''}`}
        </p>
        {m.reason && !GENERIC_REASON.has(m.reason.trim().toLowerCase()) && <p className="text-[11px] text-muted-foreground italic truncate">“{m.reason}”</p>}
      </div>
      <div className={`shrink-0 text-sm font-semibold tabular-nums ${m.quantity > 0 ? 'text-green-700 dark:text-green-400' : 'text-red-600'}`}>
        {m.quantity > 0 ? `+${m.quantity}` : m.quantity}
      </div>
      {action}
    </>
  )
  return onOpen
    ? <button type="button" data-list-row onClick={onOpen} className="w-full text-left flex items-start gap-2.5 px-3 py-2.5 hover:bg-muted/40">{body}</button>
    : <div className="flex items-start gap-2.5 px-3 py-2.5">{body}</div>
}

function MovementsTab({ staff, onOpen }: { staff: Props['staff']; onOpen: (id: number) => void }) {
  const listRef = useRef<HTMLDivElement>(null)
  useListKeys(listRef, { label: 'Movements list' })
  const [rows, setRows] = useState<Movement[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [kind, setKind] = useState<MovementKind | 'all'>('all')
  const [userId, setUserId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [busy, start] = useTransition()
  const q = useDebounced(search)
  const req = useRef(0)
  const filters = { kind, userId: userId || undefined, from: from || undefined, to: to || undefined, search: q || undefined }

  useEffect(() => {
    const id = ++req.current
    start(async () => {
      try {
        const r = await getMovements({ kind, userId: userId || undefined, from: from || undefined, to: to || undefined, search: q || undefined })
        if (id !== req.current) return
        setRows(r.rows); setHasMore(r.hasMore); setError('')
      } catch (e) { if (id === req.current) setError(errText(e, 'Could not load movements.')) }
    })
  }, [kind, userId, from, to, q])

  function loadMore() {
    const last = rows[rows.length - 1]
    if (!last) return
    const id = ++req.current
    start(async () => {
      try {
        const r = await getMovements({ ...filters, before: last.id })
        if (id !== req.current) return
        setRows((rs) => [...rs, ...r.rows]); setHasMore(r.hasMore)
      } catch (e) { setError(errText(e, 'Could not load more.')) }
    })
  }

  return (
    <div ref={listRef}>
      <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 mb-3">
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Article, code or colour…" aria-label="Search movements" className={`${inputCls} col-span-2 sm:flex-1 sm:min-w-[160px]`} />
        <select value={kind} onChange={(e) => setKind(e.target.value as MovementKind | 'all')} aria-label="Type" className={`${inputCls} text-xs`}>
          <option value="all">All types</option>
          <option value="scan">Stocktake (boxes, sealed cartons, hand counts)</option>
          <option value="received">Sealed cartons from purchase bills</option>
          <option value="billed">Billed</option>
          <option value="undo">Undone (scans, bills, corrections)</option>
          <option value="correction">Corrections</option>
          <option value="other">Other (box from carton, …)</option>
        </select>
        <select value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="Staff" className={`${inputCls} text-xs`}>
          <option value="">All staff</option>
          {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <label className="flex items-center gap-1 text-xs text-muted-foreground">From
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={`${inputCls} text-xs py-1.5 w-full`} />
        </label>
        <label className="flex items-center gap-1 text-xs text-muted-foreground">To
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={`${inputCls} text-xs py-1.5 w-full`} />
        </label>
      </div>
      {error && <p role="alert" className="mb-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      {busy && rows.length === 0 && <p className="text-center py-10 text-sm text-muted-foreground">Loading…</p>}
      {!busy && rows.length === 0 && !error && <p className="text-center py-10 text-sm text-muted-foreground">No movements.</p>}
      <div className={`rounded-xl border border-border divide-y divide-border overflow-hidden ${rows.length ? '' : 'hidden'} ${busy ? 'opacity-70' : ''}`}>
        {rows.map((m) => <MovementRow key={m.id} m={m} onOpen={() => onOpen(m.articleId)} />)}
      </div>
      {hasMore && (
        <button type="button" data-show-more onClick={loadMore} disabled={busy} className="mt-3 w-full rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50">
          {busy ? 'Loading…' : 'Show older'}
        </button>
      )}
    </div>
  )
}

// ── One article: sizes, corrections, history ──────────────────────────

function VariantDialog({ articleId, canAdjust, onClose, onChanged }: { articleId: number; canAdjust: boolean; onClose: () => void; onChanged: (v: StockVariant) => void }) {
  const [detail, setDetail] = useState<VariantDetail | null>(null)
  const [error, setError] = useState('')
  const [busy, start] = useTransition()
  const [skuId, setSkuId] = useState<number | null>(null)
  const [dir, setDir] = useState<'add' | 'remove'>('add')
  const [qty, setQty] = useState('')
  const [reason, setReason] = useState('')
  const [requestId, setRequestId] = useState(uuid)
  const [undoing, setUndoing] = useState<number | null>(null)
  const [undoReason, setUndoReason] = useState('')

  useEffect(() => {
    let live = true
    getVariantDetail(articleId).then((d) => { if (live) setDetail(d) }).catch((e) => { if (live) setError(errText(e, 'Could not load.')) })
    return () => { live = false }
  }, [articleId])

  // Esc: <DialogKeys> (focus returns to the opener).

  const v = detail?.variant
  const selected = v?.sizes.find((s) => s.skuId === skuId)
  const amount = Number(qty)
  const valid = !!selected && Number.isInteger(amount) && amount > 0 && reason.trim().length >= 3 && (dir === 'add' || amount <= selected.pairs)

  function applied(d: VariantDetail) {
    setDetail(d)
    if (d.variant) onChanged(d.variant)
  }

  function saveCorrection() {
    if (!selected || !valid) return
    setError('')
    start(async () => {
      try {
        applied(await correctStockAction({ articleId, skuId: selected.skuId, delta: dir === 'add' ? amount : -amount, reason: reason.trim(), requestId }))
        setQty(''); setReason(''); setSkuId(null); setRequestId(uuid())
      } catch (e) { setError(errText(e, 'Could not save the correction.')) }
    })
  }

  function undo(movementId: number) {
    setError('')
    start(async () => {
      try {
        applied(await undoCorrectionAction({ articleId, movementId, reason: undoReason.trim() }))
        setUndoing(null); setUndoReason('')
      } catch (e) { setError(errText(e, 'Could not undo.')) }
    })
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm sm:px-4" onClick={() => !busy && onClose()}>
      <DialogKeys onClose={() => !busy && onClose()} />
      <div role="dialog" aria-modal="true" aria-label={v ? `${v.artName} ${v.color}` : 'Article stock'}
        className="w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl border border-border bg-background shadow-2xl max-h-[92vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-border">
          {v ? (
            <div className="min-w-0">
              <p className="font-semibold text-foreground truncate">{v.artName} · {v.color}</p>
              <p className="text-xs text-muted-foreground font-mono">{v.artCode} {v.colorCode}{v.division ? <span className="font-sans"> · {v.division}</span> : null}{!v.active ? <span className="font-sans"> · retired</span> : null}</p>
            </div>
          ) : <p className="text-sm text-muted-foreground">{error || 'Loading…'}</p>}
          <button onClick={onClose} disabled={busy} aria-label="Close" className="rounded-lg border border-border px-2 py-1 text-xs hover:bg-muted">✕</button>
        </div>

        {v && (
          <div className="overflow-y-auto p-5 space-y-5">
            {v.photo && (
              // eslint-disable-next-line @next/next/no-img-element -- photos already small (Blob), no image optimiser
              <img src={v.photo} alt={`${v.artName} ${v.color}`} className="mx-auto max-h-64 w-full rounded-xl border border-border bg-white object-contain" />
            )}
            <div className="flex items-baseline gap-4">
              <p><span className="text-2xl font-bold tabular-nums">{num.format(v.pairs)}</span> <span className="text-sm text-muted-foreground">pairs</span></p>
              {v.value > 0 && <p className="text-sm text-muted-foreground tabular-nums">{inr.format(v.value)} at MRP</p>}
              {v.unvaluedPairs > 0 && <p className="text-xs text-muted-foreground">{v.unvaluedPairs} without MRP</p>}
            </div>

            <div>
              <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide mb-1.5">
                Pairs per size{canAdjust ? ' — tap a size to correct it' : ''}
              </p>
              <div className="grid grid-cols-5 sm:grid-cols-7 gap-1.5">
                {v.sizes.map((s) => {
                  const on = s.skuId === skuId
                  return (
                    <button key={s.skuId} type="button" aria-pressed={on} aria-label={`Size ${s.size}: ${s.pairs} pairs`} disabled={!canAdjust || busy} onClick={() => setSkuId(on ? null : s.skuId)}
                      className={`rounded-lg border px-1 py-1.5 text-center transition-colors ${on ? 'border-foreground bg-muted' : 'border-border'} ${canAdjust ? 'hover:bg-muted' : 'cursor-default'}`}>
                      <span className="block text-[10px] text-muted-foreground">{s.size}</span>
                      <span className={`text-sm font-semibold tabular-nums ${s.pairs < 0 ? 'text-red-600 dark:text-red-400' : s.pairs === 0 ? 'text-muted-foreground/60' : ''}`}>{s.pairs}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            {canAdjust && selected && (
              <div className="rounded-xl border border-border p-3 space-y-2.5">
                <p className="text-sm font-medium">Correct size {selected.size} <span className="text-muted-foreground font-normal">(now {selected.pairs})</span></p>
                <div className="flex gap-2">
                  <div className="flex rounded-lg border border-border overflow-hidden text-xs font-medium">
                    {(['add', 'remove'] as const).map((d) => (
                      <button key={d} onClick={() => setDir(d)} className={`px-3 py-2 ${dir === d ? 'bg-foreground text-background' : 'hover:bg-muted'}`}>{d === 'add' ? '+ Add' : '− Remove'}</button>
                    ))}
                  </div>
                  <input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} placeholder="Pairs" aria-label="Pairs" className={`${inputCls} w-24`} />
                </div>
                <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (required), e.g. counted shelf, damaged" aria-label="Reason" className={`${inputCls} w-full`} />
                {dir === 'remove' && amount > selected.pairs && <p className="text-xs text-red-600 dark:text-red-400">Only {selected.pairs} in stock for this size.</p>}
                <button data-primary onClick={saveCorrection} disabled={!valid || busy} className="w-full rounded-lg bg-foreground text-background px-3 py-2 text-sm font-semibold hover:opacity-90 disabled:opacity-50">
                  {busy ? 'Saving…' : qty ? `${dir === 'add' ? 'Add' : 'Remove'} ${amount} pair${amount === 1 ? '' : 's'} — size ${selected.size} becomes ${selected.pairs + (dir === 'add' ? amount : -amount)}` : 'Enter pairs'}
                </button>
              </div>
            )}

            {error && <p role="alert" className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 rounded-lg px-3 py-2">{error}</p>}

            <div>
              <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide mb-1.5">Latest movements</p>
              {detail.movements.length === 0 && <p className="text-sm text-muted-foreground">No movements yet.</p>}
              <div className="rounded-xl border border-border divide-y divide-border overflow-hidden">
                {detail.movements.map((m) => (
                  <div key={m.id}>
                    <MovementRow m={m} action={canAdjust && m.canUndo ? (
                      <button onClick={() => { setUndoing(undoing === m.id ? null : m.id); setUndoReason('') }} className="shrink-0 rounded-md border border-border px-2 py-0.5 text-[11px] hover:bg-muted">Undo</button>
                    ) : null} />
                    {undoing === m.id && (
                      <div className="flex gap-2 px-3 pb-2.5">
                        <input value={undoReason} onChange={(e) => setUndoReason(e.target.value)} placeholder="Why undo?" aria-label="Reason for undo" className={`${inputCls} flex-1 py-1.5`} />
                        <button onClick={() => undo(m.id)} disabled={busy || undoReason.trim().length < 3} className="rounded-lg bg-foreground text-background px-3 text-xs font-semibold disabled:opacity-50">Undo</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              {detail.hasMore && <p className="mt-1.5 text-[11px] text-muted-foreground">Older movements: Movements tab, search “{v.artCode}”.</p>}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

// ── Unscanned dispatch ─────────────────────────────────────────────────

/** Billed boxes the warehouse never scanned into stock (and with no hand-counted stock to take from). */
function DispatchTab() {
  const [rows, setRows] = useState<UnscannedDispatch[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState('')
  const [busy, start] = useTransition()

  useEffect(() => {
    start(async () => {
      try { const r = await getUnscannedDispatch(); setRows(r.rows); setHasMore(r.hasMore) }
      catch (e) { setError(errText(e, 'Could not load.')) }
    })
  }, [])

  function loadMore() {
    const last = rows[rows.length - 1]
    if (!last) return
    start(async () => {
      try { const r = await getUnscannedDispatch(last.id); setRows((rs) => [...rs, ...r.rows]); setHasMore(r.hasMore) }
      catch (e) { setError(errText(e, 'Could not load more.')) }
    })
  }

  return (
    <div>
      <p className="text-xs text-muted-foreground mb-3">
        Boxes billed that were never scanned into stock, so stock was not reduced. Check whether they should have been counted.
      </p>
      {error && <p role="alert" className="mb-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      {busy && rows.length === 0 && <p className="text-center py-10 text-sm text-muted-foreground">Loading…</p>}
      {!busy && rows.length === 0 && !error && <p className="text-center py-10 text-sm text-muted-foreground">None. Every billed box came out of stock.</p>}
      <div className={`rounded-xl border border-border divide-y divide-border overflow-hidden ${rows.length ? '' : 'hidden'}`}>
        {rows.map((d) => (
          <div key={d.id} className="flex items-start gap-2.5 px-3 py-2.5">
            <div className="w-[68px] shrink-0 text-[11px] text-muted-foreground tabular-nums leading-tight pt-0.5">{when.format(new Date(d.at))}</div>
            <div className="flex-1 min-w-0">
              <p className="text-sm text-foreground truncate">
                {d.artName ?? d.articleCode} <span className="text-muted-foreground">· {d.color ?? d.colourCode} · size {d.size || '?'}</span>
              </p>
              <p className="text-[11px] text-muted-foreground">
                Bill {d.orderNumber} · {d.userName || '—'}{d.mrp != null ? ` · MRP ₹${d.mrp}` : ''}{d.artName ? '' : ' · article not in master'}
              </p>
            </div>
          </div>
        ))}
      </div>
      {hasMore && (
        <button type="button" data-show-more onClick={loadMore} disabled={busy} className="mt-3 w-full rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50">
          {busy ? 'Loading…' : 'Show older'}
        </button>
      )}
    </div>
  )
}
