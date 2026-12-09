'use client'

import { sizeWithCode } from '@/lib/orders/size-label'
import { useRef, useState, useTransition } from 'react'
import { useListKeys } from '@/lib/shortcuts/list'
import { StatusPill, fmt, PageHeader } from '../_components/shared'
import { markDelivered, getDispatchDetail } from '@/app/actions/orders'
import { PageNav } from '@/components/page-nav'
import { DialogKeys } from '@/components/dialog-keys'
import { PickupDialog, type Packages } from '@/components/orders/pickup-dialog'
import { packagesLabel } from '@/lib/billing/bundles'
import type { DeliveryDriver, DispatchOrder } from '@/lib/delivery/queue'

interface Props { orders: DispatchOrder[]; drivers?: DeliveryDriver[]; currentDispatcherId?: string; embedded?: boolean }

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

export function DispatcherDashboard({ orders: initialOrders, drivers = [], currentDispatcherId = '', embedded }: Props) {
  const [orders, setOrders] = useState(initialOrders)
  const [isPending, startTransition] = useTransition()
  // Keyboard: ↑↓ / j k rows, Enter opens (lib/shortcuts/list.ts).
  const listRef = useRef<HTMLDivElement>(null)
  useListKeys(listRef, { label: 'Dispatch list' })
  const [activeId, setActiveId] = useState<number | null>(null)

  // Pick Up: one bill, or the ticked ready bills together, by one driver (components/orders/pickup-dialog.tsx).
  const [pickupBills, setPickupBills] = useState<DispatchOrder[] | null>(null)
  const [ticked, setTicked] = useState<Set<number>>(new Set())
  const [notice, setNotice] = useState('')
  const [view, setView] = useState<'ready' | 'out' | null>(null)
  const [search, setSearch] = useState('')

  // Order detail panel state
  const [detailOrder, setDetailOrder] = useState<DispatchOrder | null>(null)
  const [detailItems, setDetailItems] = useState<DetailItem[]>([])
  // A direct bill made at the counter has no order lines, only bill lines (article, MRP, pairs).
  const [detailBillLines, setDetailBillLines] = useState<{ id: number; artNumber: string; mrp: number; qty: number }[]>([])
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const detailFor = useRef<number | null>(null)

  const counts = {
    active:         orders.length,
    billed:         orders.filter(o => o.status === 'billed').length,
    dispatched:     orders.filter(o => o.status === 'dispatched').length,
    myBundlesOut:   orders
      .filter(o => o.status === 'dispatched' && o.dispatcherId === currentDispatcherId)
      .reduce((s, o) => s + (o.totalBundles ?? 0), 0),
  }

  async function handleViewOrder(order: DispatchOrder) {
    setDetailOrder(order)
    setDetailItems([])
    setDetailBillLines([])
    setDetailError('')
    setDetailLoading(true)
    detailFor.current = order.id
    try {
      const { items, billLines } = await getDispatchDetail(order.id)
      if (detailFor.current !== order.id) return // another bill was opened meanwhile
      setDetailItems(items as DetailItem[])
      setDetailBillLines(billLines)
    } catch (e: unknown) {
      if (detailFor.current === order.id) setDetailError(e instanceof Error ? e.message : 'Failed to load order details.')
    } finally {
      if (detailFor.current === order.id) setDetailLoading(false)
    }
  }

  function openPickupModal(order: DispatchOrder) {
    setNotice('')
    setPickupBills([order])
  }

  function openPickupTogether() {
    setNotice('')
    setPickupBills(orders.filter(o => ticked.has(o.id) && o.status === 'billed'))
  }

  function toggleTick(id: number) {
    setTicked(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function handlePickedUp({ doneIds, skipped, packages, driverName }: { doneIds: number[]; skipped: number; packages: Record<number, Packages>; driverName: string }) {
    const done = new Set(doneIds)
    const picked = (o: DispatchOrder): DispatchOrder => ({ ...o, status: 'dispatched', totalBundles: packages[o.id]?.bundles || null, totalCartons: packages[o.id]?.cartons || null, dispatcherId: currentDispatcherId, deliveryAgentName: driverName })
    setOrders(prev => prev.map(o => done.has(o.id) ? picked(o) : o))
    if (detailOrder && done.has(detailOrder.id)) setDetailOrder(picked(detailOrder))
    setTicked(prev => new Set([...prev].filter(id => !done.has(id) && !pickupBills?.some(b => b.id === id))))
    setPickupBills(null)
    setNotice(skipped
      ? `${skipped} bill${skipped === 1 ? ' was' : 's were'} already picked up or changed by someone else. Open Orders again to see the latest.`
      : '')
  }

  /** A shop's area was set from Pick Up: every bill of that shop shows it (and suggests its drivers). */
  function handleAreaSet(retailerId: string, area: string) {
    setOrders(prev => prev.map(o => o.retailerId === retailerId ? { ...o, area } : o))
  }

  const readyIds = orders.filter(o => o.status === 'billed').map(o => o.id)
  const tickedReady = readyIds.filter(id => ticked.has(id))
  // Bundles the biller put on the ticked bills (a bill without bundles counts once filled in on Pick Up).
  const tickedBills = orders.filter(o => ticked.has(o.id) && o.status === 'billed')
  const tickedPackages = packagesLabel(tickedBills.reduce((s, o) => s + (o.totalBundles ?? 0), 0), tickedBills.reduce((s, o) => s + (o.totalCartons ?? 0), 0))

  function handleDeliver(orderId: number) {
    setActiveId(orderId)
    startTransition(async () => {
      await markDelivered(orderId)
      setOrders(prev => prev.filter(o => o.id !== orderId))
      if (detailOrder?.id === orderId) setDetailOrder(null)
      setActiveId(null)
    })
  }

  // Build consolidated grouping for the detail panel
  const articleGroups = (() => {
    const artMap = new Map<string, Map<string, DetailItem[]>>()
    for (const item of detailItems) {
      if (!artMap.has(item.artNumber)) artMap.set(item.artNumber, new Map())
      const colorKey = item.colorNumber ?? '—'
      if (!artMap.get(item.artNumber)!.has(colorKey)) artMap.get(item.artNumber)!.set(colorKey, [])
      artMap.get(item.artNumber)!.get(colorKey)!.push(item)
    }
    return Array.from(artMap.entries()).map(([artNumber, colorMap]) => ({
      artNumber,
      colorGroups: Array.from(colorMap.entries()).map(([color, items]) => ({ color, items })),
    }))
  })()

  // Ready / Out for delivery switch + search, all in memory (no extra queries).
  const effectiveView = view ?? (counts.billed > 0 || counts.dispatched === 0 ? 'ready' : 'out')
  const q = search.trim().toLowerCase()
  const visible = orders.filter(o =>
    (effectiveView === 'ready' ? o.status === 'billed' : o.status === 'dispatched') &&
    (!q || [o.shopkeeperName, o.orderNumber, o.billNo, o.area, o.city, o.shopkeeperAddress, o.deliveryAgentName, o.shopkeeperPhone]
      .some(v => v?.toLowerCase().includes(q))))
  // Ready bills grouped by area (drivers go by area); out-for-delivery grouped by driver.
  const groups = (() => {
    const map = new Map<string, DispatchOrder[]>()
    for (const o of visible) {
      const key = effectiveView === 'ready' ? (o.area || '') : (o.deliveryAgentName || '')
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(o)
    }
    return [...map.entries()]
      .sort(([a, x], [b, y]) => (a === '' ? 1 : 0) - (b === '' ? 1 : 0) || y.length - x.length || a.localeCompare(b))
      .map(([key, list]) => ({ key, list }))
  })()
  const canTick = readyIds.length > 1

  function setTickMany(ids: number[], on: boolean) {
    setTicked(prev => {
      const next = new Set(prev)
      for (const id of ids) { if (on) next.add(id); else next.delete(id) }
      return next
    })
  }

  const tabBtn = (active: boolean) =>
    `inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${active ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`

  return (
    <div className={embedded ? '' : 'min-h-screen bg-background'}>
      <div className={embedded ? '' : 'max-w-3xl mx-auto px-4 py-6'}>
        {!embedded && (
        <div className="flex items-center justify-between mb-6">
          <PageHeader title="Dispatch Queue" subtitle="Packed orders ready for delivery" />
          <PageNav />
        </div>
        )}

        {/* Ready / Out switch, my bundles, search */}
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div role="tablist" className="inline-flex rounded-xl border border-border bg-muted/50 p-1">
            <button type="button" role="tab" aria-selected={effectiveView === 'ready'} onClick={() => setView('ready')} className={tabBtn(effectiveView === 'ready')}>
              Ready <span className="rounded-full bg-blue-500/15 px-1.5 text-xs font-semibold tabular-nums text-blue-600 dark:text-blue-400">{counts.billed}</span>
            </button>
            <button type="button" role="tab" aria-selected={effectiveView === 'out'} onClick={() => setView('out')} className={tabBtn(effectiveView === 'out')}>
              Out for delivery <span className="rounded-full bg-orange-500/15 px-1.5 text-xs font-semibold tabular-nums text-orange-600 dark:text-orange-400">{counts.dispatched}</span>
            </button>
          </div>
          {counts.myBundlesOut > 0 && (
            <span className="text-xs text-muted-foreground">My bundles out: <span className="font-semibold tabular-nums text-foreground">{counts.myBundlesOut}</span></span>
          )}
          <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search shop, area, ORD…"
            aria-label="Search bills"
            className="ml-auto h-9 w-full rounded-lg border border-border bg-background px-3 text-sm outline-none focus:border-primary sm:w-64" />
        </div>

        {notice && <p role="status" className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">{notice}</p>}

        {/* Several ready bills, one driver: tick them, then Pick up together */}
        {effectiveView === 'ready' && canTick && (
          <div className={`mb-3 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs ${tickedReady.length ? 'sticky top-2 z-20 border-orange-500/50 bg-background shadow-md' : 'border-border bg-card'}`}>
            <span className={tickedReady.length ? 'font-semibold text-foreground' : 'text-muted-foreground'}>
              {tickedReady.length ? `${tickedReady.length} bill${tickedReady.length === 1 ? '' : 's'} ticked${tickedPackages ? ` · ${tickedPackages}` : ''}` : 'Tick bills (or a whole area) to give them to one driver'}
            </span>
            {tickedReady.length > 0 && (
              <button type="button" onClick={() => setTicked(new Set())} className="rounded-lg px-2 py-1 font-medium text-muted-foreground hover:bg-muted">Clear</button>
            )}
            <button type="button" onClick={openPickupTogether} disabled={tickedReady.length === 0}
              className="ml-auto rounded-lg bg-orange-500 px-3 py-1.5 font-semibold text-white hover:bg-orange-600 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground">
              Pick up together
            </button>
          </div>
        )}

        <div ref={listRef} className="space-y-4">
          {visible.length === 0 && (
            <div className="rounded-xl border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
              {q ? 'No bills match the search.' : effectiveView === 'ready' ? 'No bills waiting for pick up 🎉' : 'Nothing out for delivery.'}
            </div>
          )}
          {groups.map(({ key, list }) => {
            const groupReady = list.filter(o => o.status === 'billed').map(o => o.id)
            const allTicked = groupReady.length > 0 && groupReady.every(id => ticked.has(id))
            const someTicked = groupReady.some(id => ticked.has(id))
            const groupPackages = packagesLabel(list.reduce((s, o) => s + (o.totalBundles ?? 0), 0), list.reduce((s, o) => s + (o.totalCartons ?? 0), 0))
            const label = key || (effectiveView === 'ready' ? 'No area set' : 'No driver')
            return (
              <section key={key || '__none'} className="overflow-hidden rounded-xl border border-border bg-card">
                <header className="flex items-center gap-3 border-b border-border bg-muted/40 px-3 py-2">
                  {effectiveView === 'ready' && canTick && (
                    <input type="checkbox" checked={allTicked}
                      ref={el => { if (el) el.indeterminate = someTicked && !allTicked }}
                      onChange={() => setTickMany(groupReady, !allTicked)}
                      aria-label={`Tick all bills in ${label}`}
                      className="h-4 w-4 shrink-0 cursor-pointer accent-orange-500" />
                  )}
                  <span className={`text-xs font-semibold uppercase tracking-wide ${key ? 'text-foreground' : 'text-muted-foreground'}`}>
                    {effectiveView === 'out' && key ? `Driver · ${label}` : label}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {list.length} bill{list.length === 1 ? '' : 's'}{groupPackages ? ` · ${groupPackages}` : ''}
                  </span>
                </header>
                <ul className="divide-y divide-border">
                  {list.map(order => {
                    const pk = packagesLabel(order.totalBundles, order.totalCartons)
                    const place = order.city || order.shopkeeperAddress
                    const isTicked = ticked.has(order.id)
                    return (
                      <li
                        key={order.id}
                        data-list-row
                        onClick={() => handleViewOrder(order)}
                        className={`flex cursor-pointer items-center gap-3 px-3 py-2.5 transition-colors hover:bg-muted/40 ${isTicked ? 'bg-orange-500/5' : ''}`}
                      >
                        {order.status === 'billed' && canTick && (
                          <input type="checkbox" checked={isTicked} onChange={() => toggleTick(order.id)} onClick={e => e.stopPropagation()}
                            aria-label={`Tick ${order.shopkeeperName} to pick up together`}
                            className="h-4 w-4 shrink-0 cursor-pointer accent-orange-500" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline gap-2">
                            <button type="button" data-row-open onClick={e => { e.stopPropagation(); handleViewOrder(order) }}
                              className="truncate rounded text-left text-sm font-medium text-foreground hover:underline">{order.shopkeeperName}</button>
                            {pk && <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-foreground">{pk}</span>}
                          </div>
                          <p className="mt-0.5 truncate text-xs text-muted-foreground">
                            {order.billNo && <span className="font-mono font-semibold text-foreground/80">{order.billNo} · </span>}
                            <span className="font-mono">{order.orderNumber}</span>
                            {place && place !== key ? ` · ${place}` : ''}
                            {(order.billedAt ?? order.packedAt) ? ` · ${fmt(order.billedAt ?? order.packedAt)}` : ''}
                            {order.shopkeeperPhone ? ` · ${order.shopkeeperPhone}` : ''}
                          </p>
                        </div>
                        <div className="shrink-0" onClick={e => e.stopPropagation()}>
                          {order.status === 'billed' && (
                            <button
                              type="button"
                              onClick={() => openPickupModal(order)}
                              disabled={isPending && activeId === order.id}
                              className="rounded-lg border border-orange-500/60 px-3 py-1.5 text-xs font-semibold text-orange-600 transition-colors hover:bg-orange-500 hover:text-white disabled:opacity-50 dark:text-orange-400"
                            >
                              {isPending && activeId === order.id ? '…' : 'Pick Up'}
                            </button>
                          )}
                          {order.status === 'dispatched' && (
                            <button
                              type="button"
                              onClick={() => handleDeliver(order.id)}
                              disabled={isPending && activeId === order.id}
                              className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-green-700 disabled:opacity-50"
                            >
                              {isPending && activeId === order.id ? '…' : '✓ Delivered'}
                            </button>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )
          })}
        </div>
      </div>

      {/* ── Order detail panel ── */}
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
                <p className="font-mono text-xs text-muted-foreground mt-0.5">
                  {detailOrder.billNo && <span className="font-semibold text-foreground/80">Bill {detailOrder.billNo} · </span>}
                  {detailOrder.orderNumber}
                </p>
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
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                  {detailOrder.shopkeeperPhone && (
                    <>
                      <span className="text-muted-foreground">Phone</span>
                      <a href={`tel:${detailOrder.shopkeeperPhone}`} className="text-primary hover:underline">{detailOrder.shopkeeperPhone}</a>
                    </>
                  )}
                  {detailOrder.shopkeeperAddress && (
                    <>
                      <span className="text-muted-foreground">Address</span>
                      <span className="text-foreground">{detailOrder.shopkeeperAddress}</span>
                    </>
                  )}
                  {detailOrder.billedAt && (
                    <>
                      <span className="text-muted-foreground">Billed</span>
                      <span className="text-foreground">{fmt(detailOrder.billedAt)}</span>
                    </>
                  )}
                  {detailOrder.packedAt && (
                    <>
                      <span className="text-muted-foreground">Packed</span>
                      <span className="text-foreground">{fmt(detailOrder.packedAt)}</span>
                    </>
                  )}
                  {packagesLabel(detailOrder.totalBundles, detailOrder.totalCartons) && (
                    <>
                      <span className="text-muted-foreground">Packages</span>
                      <span className="font-semibold tabular-nums text-foreground">{packagesLabel(detailOrder.totalBundles, detailOrder.totalCartons)}</span>
                    </>
                  )}
                  {detailOrder.status === 'dispatched' && detailOrder.deliveryAgentName && (
                    <>
                      <span className="text-muted-foreground">Driver</span>
                      <span className="text-foreground">{detailOrder.deliveryAgentName}</span>
                    </>
                  )}
                </div>
              </div>

              {/* Items: the bill's lines (what goes in the packages); an order without a bill yet shows its order lines */}
              <div className="rounded-xl border border-border bg-card overflow-hidden">
                <div className="flex items-center justify-between px-4 py-3 bg-muted/30 border-b border-border">
                  <p className="text-sm font-semibold text-foreground">{detailBillLines.length > 0 ? 'Bill items' : 'Order items'}</p>
                  {detailBillLines.length > 0 && (
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {detailBillLines.reduce((s, l) => s + l.qty, 0)} pairs
                    </p>
                  )}
                </div>
                {detailLoading && (
                  <p className="px-4 py-6 text-sm text-muted-foreground text-center">Loading items…</p>
                )}
                {detailError && (
                  <p role="alert" className="px-4 py-4 text-sm text-red-600 dark:text-red-400">{detailError}</p>
                )}
                {!detailLoading && !detailError && detailItems.length === 0 && detailBillLines.length === 0 && (
                  <p className="px-4 py-6 text-sm text-muted-foreground text-center">No items found.</p>
                )}
                {!detailLoading && detailBillLines.length > 0 && (
                  <table className="w-full text-sm border-collapse">
                    <thead className="bg-muted/20 border-b border-border">
                      <tr>
                        <th className="text-left px-4 py-2 text-xs font-medium text-muted-foreground">Article</th>
                        <th className="text-right px-3 py-2 text-xs font-medium text-muted-foreground">MRP</th>
                        <th className="text-right px-4 py-2 text-xs font-medium text-muted-foreground">Pairs</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detailBillLines.map(l => (
                        <tr key={l.id} className="border-b border-border last:border-b-0">
                          <td className="px-4 py-2 text-xs font-semibold text-foreground">{l.artNumber}</td>
                          <td className="px-3 py-2 text-right text-xs tabular-nums text-muted-foreground">₹{l.mrp.toLocaleString('en-IN')}</td>
                          <td className="px-4 py-2 text-right text-xs font-semibold tabular-nums text-foreground">{l.qty}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {!detailLoading && detailBillLines.length === 0 && detailItems.length > 0 && (
                  <table className="w-full text-sm border-collapse">
                    <thead className="bg-muted/20 border-b border-border">
                      <tr>
                        <th className="text-left px-4 py-2.5 text-xs font-medium text-muted-foreground w-24">Article</th>
                        <th className="text-left px-3 py-2.5 text-xs font-medium text-muted-foreground w-28">Color</th>
                        <th className="text-left px-3 py-2.5 text-xs font-medium text-muted-foreground">
                          Size
                          <span className="ml-1 text-[10px] font-normal text-muted-foreground/50">→</span>
                          <span className="text-[10px] font-semibold text-muted-foreground/70">ord</span>
                          <span className="mx-0.5 text-[10px] text-muted-foreground/40">→</span>
                          <span className="text-[10px] font-semibold text-green-600 dark:text-green-400">pkd</span>
                          <span className="mx-0.5 text-[10px] text-muted-foreground/40">→</span>
                          <span className="text-[10px] font-semibold text-blue-600 dark:text-blue-400">ver</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {articleGroups.map(({ artNumber, colorGroups }) =>
                        colorGroups.map(({ color, items }, ci) => {
                          const allItems = colorGroups.flatMap(cg => cg.items)
                          const allOrd   = allItems.reduce((s, i) => s + i.quantityOrdered, 0)
                          const allPkd   = allItems.reduce((s, i) => s + (i.status === 'out_of_stock' ? 0 : i.quantityPacked), 0)
                          // dispatcher always sees post-biller orders → ver always shown
                          const allVer   = allPkd
                          return (
                            <tr key={`${artNumber}-${color}`} className="border-b border-border hover:bg-muted/20">
                              {ci === 0 && (
                                <td
                                  className="px-4 py-2.5 font-semibold text-xs align-top border-r border-border"
                                  rowSpan={colorGroups.length}
                                >
                                  {artNumber}
                                  {/* ord = salesman → muted */}
                                  <span className="block font-normal text-muted-foreground tabular-nums mt-0.5">{allOrd} ord</span>
                                  {/* pkd = picker → always green */}
                                  <span className="block font-semibold tabular-nums text-green-600 dark:text-green-400">{allPkd} pkd</span>
                                  {/* ver = biller → always blue */}
                                  <span className="block font-semibold tabular-nums text-blue-600 dark:text-blue-400">{allVer} ver</span>
                                </td>
                              )}
                              <td className="px-3 py-2.5 text-xs font-medium text-foreground align-top w-28 border-r border-border">{color}</td>
                              <td className="px-3 py-2.5 align-top">
                                <div className="flex flex-wrap gap-x-2 gap-y-1">
                                  {items.map(item => {
                                    const isOOS    = item.status === 'out_of_stock'
                                    const pkd      = isOOS ? 0 : item.quantityPacked
                                    const verified = pkd
                                    return (
                                      <span
                                        key={item.id}
                                        className="inline-flex items-baseline gap-0.5 tabular-nums whitespace-nowrap"
                                      >
                                        <span className="text-xs text-muted-foreground">{sizeWithCode(item, items)}</span>
                                        <span className="text-[10px] text-muted-foreground/50 mx-px">/</span>
                                        {/* ord = salesman → always muted */}
                                        <span className="text-xs font-bold text-muted-foreground">{item.quantityOrdered}</span>
                                        <span className="text-[10px] text-muted-foreground/40">→</span>
                                        {/* pkd = picker → always green (red if OOS) */}
                                        <span className={`text-xs font-bold ${isOOS ? 'text-red-500' : 'text-green-600 dark:text-green-400'}`}>
                                          {isOOS ? 'OOS' : pkd}
                                        </span>
                                        {/* ver = biller → always blue */}
                                        {!isOOS && (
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
                          {(() => {
                            const totalOrd = detailItems.reduce((s, i) => s + i.quantityOrdered, 0)
                            const totalPkd = detailItems.reduce((s, i) => s + (i.status === 'out_of_stock' ? 0 : i.quantityPacked), 0)
                            const totalVer = totalPkd
                            return (
                              <>
                                {/* ord = salesman → muted */}
                                <span className="font-bold tabular-nums text-muted-foreground">{totalOrd}</span>
                                <span className="text-muted-foreground mx-1">ord /</span>
                                {/* pkd = picker → green */}
                                <span className="font-bold tabular-nums text-green-600 dark:text-green-400">{totalPkd}</span>
                                <span className="text-muted-foreground mx-1">pkd /</span>
                                {/* ver = biller → blue */}
                                <span className="font-bold tabular-nums text-blue-600 dark:text-blue-400">{totalVer}</span>
                                <span className="text-muted-foreground ml-1">ver</span>
                              </>
                            )
                          })()}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                )}
              </div>

              {/* Actions */}
              <div className="flex gap-3">
                {detailOrder.status === 'billed' && (
                    <button
                      type="button"
                      onClick={() => { setDetailOrder(null); openPickupModal(detailOrder) }}
                      className="flex-1 rounded-xl bg-orange-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-orange-600 transition-colors"
                    >
                      Pick Up
                    </button>
                  )}
                {detailOrder.status === 'dispatched' && (
                  <button
                    type="button"
                    disabled={isPending && activeId === detailOrder.id}
                    onClick={() => handleDeliver(detailOrder.id)}
                    className="flex-1 rounded-xl bg-green-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-50 transition-colors"
                  >
                    {isPending && activeId === detailOrder.id ? 'Saving…' : '✓ Delivered'}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Pick Up: one bill or the ticked ones, one driver */}
      {pickupBills && (
        <PickupDialog bills={pickupBills} drivers={drivers} onClose={() => setPickupBills(null)} onDone={handlePickedUp} onAreaSet={handleAreaSet} />
      )}
    </div>
  )
}
