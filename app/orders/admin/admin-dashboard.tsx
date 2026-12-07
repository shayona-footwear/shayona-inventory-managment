'use client'

import { useShowMore } from '@/components/show-more'
import { sizeWithCode } from '@/lib/orders/size-label'
import { useState, useTransition, useMemo, useEffect, useRef } from 'react'
import { useUrlFilters } from '@/lib/use-url-filters'
import { useListKeys } from '@/lib/shortcuts/list'
import { applyColumnFilters, FilterRow, FiltersButton, FilterSummary, type ColumnFilterDef, type FilterValues } from '@/components/column-filters'
import { StatusPill, ChangeTag, fmt, PageHeader, StatCard } from '../_components/shared'
import { ArticleNoteChip } from '@/components/orders/article-note'
import { cleanArticleNotes, noteFor, type ArticleNotes } from '@/lib/orders/article-notes'
import { getOrderWithItems, deleteOrder, getBillsForPrint } from '@/app/actions/orders'
import { restoreBill } from '@/app/actions/billing'
import { BillDetailCard } from '@/components/bill-detail-card'
import { amountsFromLines, type BillAmounts } from '@/lib/billing/bill-amounts'
import { DialogKeys } from '@/components/dialog-keys'

interface MrpLine {
  artNumber: string
  mrp: number
  qty: number
  lineDiscPct?: number
  /** The row's own discount % (item-wise, 2 Dec 2026). */
  disc?: number
}

interface OrderRow {
  id: number
  orderNumber: string
  shopkeeperName: string
  status: string
  orderedAt: Date
  updatedAt: Date
  /** Set once billed: a cancelled order with it had its bill cancelled (Restore bill). */
  billedAt?: Date | null
  salesmanId: string | null
  pickerId: string | null
  dispatcherId: string | null
}

interface Props {
  stats: { total: number; pending: number; packed: number; dispatched: number; delivered: number; cancelled: number }
  orders: OrderRow[]
  pickers: { id: string; name: string | null; email: string; role: string | null; createdAt: Date }[]
  embedded?: boolean
  /** When true, hides destructive actions (Delete Order) — used for accountant role */
  readOnly?: boolean
  /** Externally controlled picker map — when provided, overrides local state */
  pickerMapOverride?: Record<number, string>
  /** No longer called (no Assign picker since 7 Dec 2026); kept so the hub compiles unchanged. */
  onPickerChange?: (orderId: number, pickerId: string | null) => void
}

interface DetailItem {
  id: number
  artNumber: string
  colorNumber: string | null
  sizeNumber: string | null
  artCode?: string | null
  quantityOrdered: number
  quantityPacked: number
  status: string
}

/** Returns 'new' if created within 24 h and never edited, 'updated' if edited after creation, else null */
function orderTag(orderedAt: Date, updatedAt: Date): 'new' | 'updated' | null {
  const now = Date.now()
  const created = new Date(orderedAt).getTime()
  const updated = new Date(updatedAt).getTime()
  if (Math.abs(updated - created) > 5000) return 'updated'
  if (now - created < 24 * 60 * 60 * 1000) return 'new'
  return null
}

const ALL_STATUSES = ['pending', 'assigned', 'packed', 'dispatched', 'delivered', 'cancelled']

export function AdminDashboard({ stats, orders, pickers, embedded, readOnly = false, pickerMapOverride }: Props) {
  const [filters, setFilters] = useState<FilterValues>({})
  // Opened from Ctrl+K "# " search: /orders/admin?f.order=…#overview
  useUrlFilters(['order', 'shop'], v => setFilters(f => ({ ...f, ...v })))
  // Keyboard: ↑↓ / j k rows, Enter opens, / filters (lib/shortcuts/list.ts).
  const listRef = useRef<HTMLDivElement>(null)
  useListKeys(listRef, { label: 'Orders list' })

  // ── Filter + sort ──
  const [sortBy, setSortBy] = useState<'date-desc' | 'date-asc' | 'order'>('date-desc')

  // ── Picker assignments: orderId → pickerId ────────────────────────────────────
  // When pickerMapOverride is provided (AdminHub context), use it as the source of truth.
  // Otherwise fall back to local state (standalone page).
  const [localPickerMap, setLocalPickerMap] = useState<Record<number, string>>(() =>
    Object.fromEntries(orders.filter(o => o.pickerId).map(o => [o.id, o.pickerId!]))
  )
  const pickerMap = pickerMapOverride ?? localPickerMap

  // Sync local map whenever server re-renders with fresh orders prop (standalone page only)
  useEffect(() => {
    if (pickerMapOverride) return // AdminHub owns the map; don't clobber it
    setLocalPickerMap(prev => {
      const next = { ...prev }
      for (const o of orders) {
        if (o.pickerId) next[o.id] = o.pickerId
        else delete next[o.id]
      }
      return next
    })
  }, [orders, pickerMapOverride])

  // ── Detail panel ──
  const [detailOrder, setDetailOrder] = useState<OrderRow | null>(null)
  const [detailItems, setDetailItems] = useState<DetailItem[]>([])
  const [detailNotes, setDetailNotes] = useState<ArticleNotes>({})
  const [detailBillLines, setDetailBillLines] = useState<MrpLine[]>([])
  // The bill's saved amounts and line discount (getBillsForPrint: the same query the printed bill uses).
  const [detailBill, setDetailBill] = useState<{ lineDiscPct: number; amounts: BillAmounts; unpaidPaise: number | null } | null>(null)
  const [detailBillLinesLoading, setDetailBillLinesLoading] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')

  // ── Delete confirmation ──
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null)
  const [isDeleting, startDeleteTransition] = useTransition()
  const [deletedIds, setDeletedIds] = useState<Set<number>>(new Set())

  // ── Restore a cancelled bill (admins, 2 Dec 2026): 1 server call; the row shows its old status again ──
  const [restoredStatus, setRestoredStatus] = useState<Record<number, string>>({})
  const [isRestoring, startRestoreTransition] = useTransition()
  const [restoreError, setRestoreError] = useState('')
  function handleRestoreBill(order: OrderRow) {
    if (!window.confirm(`Restore the cancelled bill of ${order.orderNumber} (${order.shopkeeperName})?

It comes back with the same bill number, date and amount. Its boxes go out of stock again, and money paid against it is set against it again.`)) return
    setRestoreError('')
    startRestoreTransition(async () => {
      try {
        const r = await restoreBill(order.id)
        setRestoredStatus(prev => ({ ...prev, [order.id]: r.status }))
        setDetailOrder(null)
        const notes = [
          `Bill ${r.billNo} restored (${r.status}). ${r.boxes} box${r.boxes === 1 ? '' : 'es'} out of stock again.`,
          r.stock.unscanned_dispatch ? `${r.stock.unscanned_dispatch} box${r.stock.unscanned_dispatch === 1 ? ' was' : 'es were'} not in stock (listed under Unscanned dispatch).` : '',
          r.discountDropped ? 'The early-payment discount on this bill was removed when it was cancelled. Enter it again in Payments if it still applies.' : '',
        ].filter(Boolean)
        window.alert(notes.join('\n\n'))
      } catch (e) {
        setRestoreError(e instanceof Error && e.message ? e.message : 'Could not restore the bill (network problem). Try again.')
      }
    })
  }

  function handleDeleteOrder(orderId: number) {
    startDeleteTransition(async () => {
      await deleteOrder(orderId)
      setDeleteConfirmId(null)
      setDetailOrder(null)
      setDeletedIds(prev => new Set([...prev, orderId]))
    })
  }

  async function handleViewOrder(order: OrderRow) {
    setDetailOrder(order)
    setDetailItems([])
    setDetailBillLines([])
    setDetailBill(null)
    setDetailError('')
    setRestoreError('')
    setDetailLoading(true)
    try {
      const { order: o, items } = await getOrderWithItems(order.id)
      setDetailNotes(cleanArticleNotes(o.articleNotes))
      setDetailItems(items as DetailItem[])
    } catch (e: unknown) {
      setDetailError(e instanceof Error ? e.message : 'Failed to load order details.')
    } finally {
      setDetailLoading(false)
    }

    // If billed (or later status), fetch persisted bill items; a cancelled bill's items too (owner, 3 Dec 2026)
    const wasBilled = order.status === 'cancelled' && !!order.billedAt
    if (['billed', 'dispatched', 'delivered'].includes(order.status) || wasBilled) {
      setDetailBillLinesLoading(true)
      try {
        const bill = (await getBillsForPrint([order.id], { cancelled: wasBilled }))[order.id]
        const lines = bill?.lines ?? []
        const disc = bill?.lineDiscPct ?? 30
        setDetailBillLines(lines)
        if (lines.length) setDetailBill({ lineDiscPct: disc, amounts: bill?.amounts ?? amountsFromLines(lines, disc, 'intra_state'), unpaidPaise: bill?.unpaidPaise ?? null })
      } catch {
        setDetailBillLines([])
      } finally {
        setDetailBillLinesLoading(false)
      }
    }
  }

  // Who picked an order: named by the biller on the bill (owner, 7 Dec 2026: no Assign picker here).
  const pickerName = (orderId: number) => { const p = pickers.find(x => x.id === (pickerMap[orderId] ?? '')); return p ? (p.name ?? p.email) : '' }

  // Orders list filters (one per column; phones: Filters button).
  const orderFilters: ColumnFilterDef<OrderRow>[] = useMemo(() => [
    { key: 'order', label: 'Order', kind: 'text', get: o => o.orderNumber },
    { key: 'shop', label: 'Shopkeeper', kind: 'text', get: o => o.shopkeeperName },
    { key: 'status', label: 'Status', kind: 'select', options: ALL_STATUSES, get: o => o.status },
    { key: 'date', label: 'Date', kind: 'text', placeholder: 'e.g. 20 Nov', get: o => `${fmt(o.orderedAt)} ${fmt(o.updatedAt)}` },
    { key: 'picker', label: 'Picker', kind: 'text', get: o => { const p = pickers.find(x => x.id === (pickerMap[o.id] ?? '')); return p ? (p.name ?? p.email) : '' } },
  ], [pickers, pickerMap])

  const filteredOrders = useMemo(() => {
    const live = orders.filter(o => !deletedIds.has(o.id)).map(o => (restoredStatus[o.id] ? { ...o, status: restoredStatus[o.id] } : o))
    let list = applyColumnFilters(live, orderFilters, filters)
    if (sortBy === 'date-desc') list = [...list].sort((a, b) => new Date(b.orderedAt).getTime() - new Date(a.orderedAt).getTime())
    if (sortBy === 'date-asc')  list = [...list].sort((a, b) => new Date(a.orderedAt).getTime() - new Date(b.orderedAt).getTime())
    if (sortBy === 'order')     list = [...list].sort((a, b) => a.orderNumber.localeCompare(b.orderNumber))
    return list
  }, [orders, deletedIds, restoredStatus, orderFilters, filters, sortBy])
  // Draw 100 orders at a time (filters still search every loaded order).
  const { visible: shownOrders, more: moreOrders } = useShowMore(filteredOrders, 100, [filters, sortBy])

  return (
    <div className={embedded ? '' : 'min-h-screen bg-background'}>
      <div className={embedded ? '' : 'max-w-6xl mx-auto px-4 py-6'}>
        {!embedded && (
        <div className="flex items-center justify-between mb-6">
          <PageHeader title="Orders &amp; Billing" subtitle="Every order from booking to billing and dispatch" />
          <a href="/home" className="text-sm text-muted-foreground hover:text-foreground transition-colors">← Home</a>
        </div>
        )}

        {/* Stats */}
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-3 mb-6">
          <StatCard label="Active"     value={stats.total}      />
          <StatCard label="Pending"    value={stats.pending}    color="text-yellow-600 dark:text-yellow-400" />
          <StatCard label="Packed"     value={stats.packed}     color="text-purple-600 dark:text-purple-400" />
          <StatCard label="Dispatched" value={stats.dispatched} color="text-orange-600 dark:text-orange-400" />
          <StatCard label="Delivered"  value={stats.delivered}  color="text-green-600 dark:text-green-400"  />
          <StatCard label="Cancelled"  value={stats.cancelled}  color="text-red-600 dark:text-red-400"    />
        </div>

        {/* ── Detail panel overlay ── */}
        {detailOrder && (
          <div
            className="fixed inset-0 z-50 flex flex-col justify-end sm:flex-row sm:justify-end bg-black/40 backdrop-blur-sm"
            onClick={() => setDetailOrder(null)}
          >
            <DialogKeys onClose={() => setDetailOrder(null)} />
            <div
              className="relative w-full sm:max-w-md bg-background sm:border-l border-t sm:border-t-0 border-border sm:h-full max-h-[85dvh] sm:max-h-none overflow-y-auto pb-[env(safe-area-inset-bottom)] shadow-2xl rounded-t-2xl sm:rounded-none"
              onClick={e => e.stopPropagation()}
            >
              {/* Mobile drag handle */}
              <div className="sm:hidden flex justify-center pt-3 pb-1">
                <div className="w-10 h-1 rounded-full bg-border" />
              </div>

              {/* Panel header */}
              <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-4 bg-background border-b border-border">
                <div>
                  <p className="font-semibold text-sm text-foreground">{detailOrder.shopkeeperName}</p>
                  <p className="font-mono text-xs text-muted-foreground mt-0.5">{detailOrder.orderNumber}</p>
                </div>
                <button type="button" onClick={() => setDetailOrder(null)}
                  className="flex items-center justify-center w-8 h-8 rounded-lg hover:bg-muted transition-colors">
                  <svg className="w-4 h-4 text-muted-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>

              <div className="p-5 space-y-5">
                {/* Summary */}
                <div className="rounded-xl border border-border bg-card p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <StatusPill status={detailOrder.status} />
                    {(() => {
                      const tag = orderTag(detailOrder.orderedAt, detailOrder.updatedAt)
                      return <ChangeTag tag={tag} />
                    })()}
                  </div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                    <span className="text-muted-foreground">Ordered</span>
                    <span className="text-foreground">{fmt(detailOrder.orderedAt)}</span>
                    {Math.abs(new Date(detailOrder.updatedAt).getTime() - new Date(detailOrder.orderedAt).getTime()) > 5000 && (
                      <>
                        <span className="text-muted-foreground">Last updated</span>
                        <span className="text-foreground">{fmt(detailOrder.updatedAt)}</span>
                      </>
                    )}
                  </div>
                </div>

                {/* Who picked it: named by the biller on the bill (owner, 7 Dec 2026: no Assign picker). */}
                <div className="rounded-xl border border-border bg-card px-4 py-3">
                  <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide mb-1">Picker</p>
                  <p className="text-sm text-foreground">{pickerName(detailOrder.id) || 'Named by the biller when billing'}</p>
                </div>

                {/* Items */}
                <div className="rounded-xl border border-border bg-card overflow-hidden">
                  <div className="px-4 py-3 bg-muted/30 border-b border-border">
                    <p className="text-sm font-semibold text-foreground">Order Items</p>
                  </div>
                  {detailLoading && (
                    <p className="px-4 py-6 text-sm text-muted-foreground text-center">Loading items…</p>
                  )}
                  {detailError && (
                    <p role="alert" className="px-4 py-4 text-sm text-red-600 dark:text-red-400">{detailError}</p>
                  )}
                  {!detailLoading && !detailError && detailItems.length === 0 && (
                    <p className="px-4 py-6 text-sm text-muted-foreground text-center">No items found.</p>
                  )}
                  {!detailLoading && detailItems.length > 0 && (() => {
                    const showPacked = ['packed', 'billed', 'dispatched', 'delivered'].includes(detailOrder.status)
                    const isBilled   = ['billed', 'dispatched', 'delivered'].includes(detailOrder.status)
                    // Group: artNumber → colorNumber → items
                    const artMap = new Map<string, Map<string, DetailItem[]>>()
                    for (const item of detailItems) {
                      if (!artMap.has(item.artNumber)) artMap.set(item.artNumber, new Map())
                      const colorKey = item.colorNumber ?? '—'
                      if (!artMap.get(item.artNumber)!.has(colorKey)) artMap.get(item.artNumber)!.set(colorKey, [])
                      artMap.get(item.artNumber)!.get(colorKey)!.push(item)
                    }
                    const articleGroups = Array.from(artMap.entries()).map(([artNumber, colorMap]) => ({
                      artNumber,
                      colorGroups: Array.from(colorMap.entries()).map(([color, items]) => ({ color, items })),
                    }))
                    return (
                      <table className="w-full text-sm border-collapse">
                        <thead className="bg-muted/20 border-b border-border">
                          <tr>
                            <th className="text-left px-4 py-2.5 text-xs font-medium text-muted-foreground w-24">Article</th>
                            <th className="text-left px-3 py-2.5 text-xs font-medium text-muted-foreground w-28">Color</th>
                            <th className="text-left px-3 py-2.5 text-xs font-medium text-muted-foreground">
                              {showPacked ? (
                                <>
                                  Size
                                  <span className="ml-1 text-[10px] font-normal text-muted-foreground/50">→</span>
                                  <span className="text-[10px] font-semibold text-muted-foreground/70">ord</span>
                                  <span className="mx-0.5 text-[10px] text-muted-foreground/40">→</span>
                                  <span className="text-[10px] font-semibold text-green-600 dark:text-green-400">pkd</span>
                                  {isBilled && (
                                    <>
                                      <span className="mx-0.5 text-[10px] text-muted-foreground/40">→</span>
                                      <span className="text-[10px] font-semibold text-blue-600 dark:text-blue-400">ver</span>
                                    </>
                                  )}
                                </>
                              ) : (
                                'Size / Qty'
                              )}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {articleGroups.map(({ artNumber, colorGroups }) =>
                            colorGroups.map(({ color, items }, ci) => {
                              const allOrd = colorGroups.flatMap(cg => cg.items).reduce((s, i) => s + i.quantityOrdered, 0)
                              const allPkd = colorGroups.flatMap(cg => cg.items).reduce((s, i) => s + (i.status === 'out_of_stock' ? 0 : i.quantityPacked), 0)
                              const allVer = isBilled ? allPkd : 0
                              return (
                                <tr key={`${artNumber}-${color}`} className="border-b border-border hover:bg-muted/20">
                                  {ci === 0 && (
                                    <td
                                      className="px-4 py-2.5 font-semibold text-xs align-top border-r border-border"
                                      rowSpan={colorGroups.length}
                                    >
                                      {artNumber}
                                      <ArticleNoteChip note={noteFor(detailNotes, artNumber)} className="mt-1 block w-fit max-w-[10rem]" />
                                      {showPacked && (
                                        <>
                                          <span className="block font-normal text-muted-foreground tabular-nums mt-0.5">{allOrd} ord</span>
                                          <span className="block font-semibold tabular-nums text-green-600 dark:text-green-400">{allPkd} pkd</span>
                                          {isBilled && <span className="block font-semibold tabular-nums text-blue-600 dark:text-blue-400">{allVer} ver</span>}
                                        </>
                                      )}
                                    </td>
                                  )}
                                  <td className="px-3 py-2.5 text-xs font-medium text-foreground align-top w-28 border-r border-border">{color}</td>
                                  <td className="px-3 py-2.5 align-top">
                                    <div className="flex flex-wrap gap-x-2 gap-y-1">
                                      {items.map(item => {
                                        if (!showPacked) return (
                                          <span key={item.id} className="text-xs tabular-nums whitespace-nowrap">
                                            <span className="text-muted-foreground">{sizeWithCode(item, items)}</span>
                                            <span className="mx-0.5 text-muted-foreground">/</span>
                                            <span className="font-semibold text-foreground">{item.quantityOrdered}</span>
                                          </span>
                                        )
                                        const isOOS  = item.status === 'out_of_stock'
                                        const pkd    = isOOS ? 0 : item.quantityPacked
                                        const verified = isBilled ? pkd : 0
                                        return (
                                          <span key={item.id} className="inline-flex items-baseline gap-0.5 tabular-nums whitespace-nowrap">
                                            <span className="text-xs text-muted-foreground">{sizeWithCode(item, items)}</span>
                                            <span className="text-[10px] text-muted-foreground/50 mx-px">/</span>
                                            <span className="text-xs font-bold text-muted-foreground">{item.quantityOrdered}</span>
                                            <span className="text-[10px] text-muted-foreground/40">→</span>
                                            <span className={`text-xs font-bold ${isOOS ? 'text-red-500' : 'text-green-600 dark:text-green-400'}`}>
                                              {isOOS ? 'OOS' : pkd}
                                            </span>
                                            {isBilled && !isOOS && (
                                              <>
                                                <span className="text-[10px] text-muted-foreground/40">→</span>
                                                <span className="text-xs font-bold text-blue-600 dark:text-blue-400">{verified}</span>
                                              </>
                                            )}
                                          </span>
                                        )
                                      })}
                                    </div>
                                  </td>
                                </tr>
                              )
                            })
                          )}
                        </tbody>
                        <tfoot className="border-t-2 border-border bg-muted/20">
                          <tr>
                            <td colSpan={2} className="px-4 py-2.5 text-xs font-medium text-muted-foreground text-right">Total</td>
                            <td className="px-3 py-2.5 text-xs">
                              {showPacked ? (() => {
                                const totalOrd = detailItems.reduce((s, i) => s + i.quantityOrdered, 0)
                                const totalPkd = detailItems.reduce((s, i) => s + (i.status === 'out_of_stock' ? 0 : i.quantityPacked), 0)
                                const totalVer = isBilled ? totalPkd : 0
                                return (
                                  <>
                                    <span className="font-bold tabular-nums text-muted-foreground">{totalOrd}</span>
                                    <span className="text-muted-foreground mx-1">ord /</span>
                                    <span className="font-bold tabular-nums text-green-600 dark:text-green-400">{totalPkd}</span>
                                    <span className="text-muted-foreground mx-1">pkd</span>
                                    {isBilled && (
                                      <>
                                        <span className="text-muted-foreground mx-0.5">/</span>
                                        <span className="font-bold tabular-nums text-blue-600 dark:text-blue-400">{totalVer}</span>
                                        <span className="text-muted-foreground ml-1">ver</span>
                                      </>
                                    )}
                                  </>
                                )
                              })() : (
                                <span className="font-bold tabular-nums">{detailItems.reduce((s, i) => s + i.quantityOrdered, 0)}</span>
                              )}
                            </td>
                          </tr>
                        </tfoot>
                      </table>
                    )
                  })()}
                </div>

                {/* ── Bill Details ── shown when billed / dispatched / delivered, and for a cancelled bill */}
                {(['billed', 'dispatched', 'delivered'].includes(detailOrder.status) || (detailOrder.status === 'cancelled' && !!detailOrder.billedAt)) && (() => {
                  if (detailBillLinesLoading) {
                    return (
                      <div className="rounded-xl border border-border bg-card overflow-hidden">
                        <div className="px-4 py-3 bg-muted/30 border-b border-border">
                          <p className="text-sm font-semibold text-foreground">Bill Items</p>
                        </div>
                        <div className="px-4 py-6 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                          <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                          </svg>
                          Loading bill data…
                        </div>
                      </div>
                    )
                  }

                  if (detailBillLines.length === 0) {
                    return (
                      <div className="rounded-xl border border-border bg-card overflow-hidden">
                        <div className="px-4 py-3 bg-muted/30 border-b border-border">
                          <p className="text-sm font-semibold text-foreground">Bill Items</p>
                        </div>
                        <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                          Bill data not available for this order.
                        </div>
                      </div>
                    )
                  }

                  const card = detailBill && <BillDetailCard lines={detailBillLines} lineDiscPct={detailBill.lineDiscPct} amounts={detailBill.amounts} unpaidPaise={detailBill.unpaidPaise} />
                  if (detailOrder.status !== 'cancelled') return card
                  return (
                    <div className="space-y-1.5">
                      <p className="text-xs font-medium text-red-600 dark:text-red-400">Cancelled bill — these boxes are back in stock until the bill is restored.</p>
                      {card}
                    </div>
                  )
                })()}

                {/* Restore a cancelled bill — admins only (the server checks too) */}
                {!readOnly && detailOrder.status === 'cancelled' && detailOrder.billedAt && (
                <div className="pt-2 space-y-2">
                  {restoreError && (
                    <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300">{restoreError}</p>
                  )}
                  <button
                    type="button"
                    onClick={() => handleRestoreBill(detailOrder)}
                    disabled={isRestoring}
                    className="w-full rounded-xl bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50 transition-opacity"
                  >
                    {isRestoring ? 'Restoring…' : 'Restore bill (same number)'}
                  </button>
                </div>
                )}

                {/* Delete order — hidden for read-only roles (e.g. accountant) */}
                {!readOnly && (
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={() => setDeleteConfirmId(detailOrder.id)}
                    className="w-full rounded-xl border border-red-200 dark:border-red-800 text-red-500 px-4 py-2.5 text-sm font-medium hover:bg-red-50 dark:hover:bg-red-950/20 transition-colors"
                  >
                    Delete Order
                  </button>
                </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ── Delete confirmation dialog ── */}
        {deleteConfirmId !== null && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
            <DialogKeys onClose={() => setDeleteConfirmId(null)} />
            <div className="w-full max-w-sm rounded-2xl bg-background border border-border p-6 shadow-lg">
              <h2 className="text-base font-semibold mb-1 text-foreground">Delete Order?</h2>
              <p className="text-xs text-muted-foreground mb-5">
                This will permanently delete <span className="font-medium text-foreground">{detailOrder?.orderNumber}</span> and all its items. This cannot be undone.
              </p>
              <div className="flex gap-3">
                <button data-autofocus
                  type="button"
                  onClick={() => setDeleteConfirmId(null)}
                  disabled={isDeleting}
                  className="flex-1 rounded-lg border border-border px-4 py-2 text-sm font-medium hover:bg-muted transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button data-primary data-destructive
                  type="button"
                  onClick={() => handleDeleteOrder(deleteConfirmId)}
                  disabled={isDeleting}
                  className="flex-1 rounded-lg bg-red-500 px-4 py-2 text-sm font-medium text-white hover:bg-red-600 disabled:opacity-50 transition-colors"
                >
                  {isDeleting ? 'Deleting…' : 'Delete'}
                </button>
              </div>
            </div>
          </div>
        )}

        <div ref={listRef}>
        {/* Filters (under each column on wide screens; Filters button on phones) + sort */}
        <div className="flex flex-wrap items-center gap-2 mb-4">
          <FiltersButton className="sm:hidden" defs={orderFilters} values={filters} onChange={setFilters} />
          <div className="hidden sm:block"><FilterSummary values={filters} onChange={setFilters} shown={filteredOrders.length} total={orders.length - deletedIds.size} /></div>
          <span className="text-xs text-muted-foreground ml-auto">Sort:</span>
          <select
            value={sortBy}
            onChange={e => setSortBy(e.target.value as typeof sortBy)}
            className="rounded-lg border border-border bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
          >
            <option value="date-desc">Newest first</option>
            <option value="date-asc">Oldest first</option>
            <option value="order">Order number</option>
          </select>
        </div>

        {filteredOrders.length === 0 && (
          <p className="text-center py-10 text-sm text-muted-foreground">No orders found</p>
        )}

        {/* ── Mobile: card list ── */}
        <div className="sm:hidden space-y-3">
          {shownOrders.map(order => {
            const tag = orderTag(order.orderedAt, order.updatedAt)
            return (
              <button
                key={order.id}
                type="button"
                data-list-row
                onClick={() => handleViewOrder(order)}
                className="w-full text-left rounded-xl border border-border bg-card p-4 hover:bg-muted/30 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {/* Header row */}
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-xs font-semibold text-foreground">{order.orderNumber}</p>
                    <p className="text-sm font-medium text-foreground mt-0.5">{order.shopkeeperName}</p>
                    <div className="flex items-center gap-2 flex-wrap mt-0.5">
                      <ChangeTag tag={tag} />
                      <span className="text-xs text-muted-foreground">
                        {tag === 'updated' ? fmt(order.updatedAt) : fmt(order.orderedAt)}
                      </span>
                    </div>
                  </div>
                  <StatusPill status={order.status} />
                </div>
              </button>
            )
          })}
        </div>

        {/* ── Desktop: table ── */}
        <div className="hidden sm:block rounded-xl border border-border overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/50">
                <tr>
                  <th className="text-left px-4 py-3 font-medium text-muted-foreground">Order</th>
                  <th className="text-left px-4 py-3 font-medium text-muted-foreground">Shopkeeper</th>
                  <th className="text-left px-4 py-3 font-medium text-muted-foreground">Status</th>
                  <th className="text-left px-4 py-3 font-medium text-muted-foreground">Date</th>
                  <th className="text-left px-4 py-3 font-medium text-muted-foreground">Picker</th>
                </tr>
                <FilterRow columns={orderFilters} values={filters} onChange={setFilters} firstCellClass="px-4" cellClass="px-4" />
              </thead>
              <tbody className="divide-y divide-border">
                {shownOrders.map(order => {
                  const tag = orderTag(order.orderedAt, order.updatedAt)
                  return (
                    <tr key={order.id} data-list-row
                      className="hover:bg-muted/30 transition-colors cursor-pointer"
                      onClick={() => handleViewOrder(order)}
                    >
                      <td className="px-4 py-3 font-mono text-xs font-medium">
                        <button type="button" data-row-open onClick={e => { e.stopPropagation(); handleViewOrder(order) }} className="rounded hover:underline">{order.orderNumber}</button>
                      </td>
                      <td className="px-4 py-3">{order.shopkeeperName}</td>
                      <td className="px-4 py-3"><StatusPill status={order.status} /></td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <ChangeTag tag={tag} />
                          <span className="text-muted-foreground text-xs">
                            {tag === 'updated' ? fmt(order.updatedAt) : fmt(order.orderedAt)}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground">{pickerName(order.id) || '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
        {moreOrders}
        </div>
      </div>
    </div>
  )
}
