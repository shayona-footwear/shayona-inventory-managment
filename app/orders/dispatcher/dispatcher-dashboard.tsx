'use client'

import { sizeWithCode } from '@/lib/orders/size-label'
import { useRef, useState, useTransition } from 'react'
import { useListKeys } from '@/lib/shortcuts/list'
import { StatusPill, fmt, PageHeader, StatCard } from '../_components/shared'
import { markDelivered, getOrderWithItems } from '@/app/actions/orders'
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

  // Order detail panel state
  const [detailOrder, setDetailOrder] = useState<DispatchOrder | null>(null)
  const [detailItems, setDetailItems] = useState<DetailItem[]>([])
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')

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
    setDetailError('')
    setDetailLoading(true)
    try {
      const { items } = await getOrderWithItems(order.id)
      setDetailItems(items as DetailItem[])
    } catch (e: unknown) {
      setDetailError(e instanceof Error ? e.message : 'Failed to load order details.')
    } finally {
      setDetailLoading(false)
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

  return (
    <div className={embedded ? '' : 'min-h-screen bg-background'}>
      <div className={embedded ? '' : 'max-w-2xl mx-auto px-4 py-6'}>
        {!embedded && (
        <div className="flex items-center justify-between mb-6">
          <PageHeader title="Dispatch Queue" subtitle="Packed orders ready for delivery" />
          <PageNav />
        </div>
        )}

        <div className="grid grid-cols-4 gap-3 mb-6">
          <StatCard label="Active" value={counts.active} />
          <StatCard label="Ready" value={counts.billed} color="text-blue-600 dark:text-blue-400" />
          <StatCard label="Out for Delivery" value={counts.dispatched} color="text-orange-600 dark:text-orange-400" />
          <StatCard label="My Bundles" value={counts.myBundlesOut} color="text-orange-600 dark:text-orange-400" />
        </div>

        {notice && <p role="status" className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">{notice}</p>}

        {/* Several ready bills, one driver: tick them, then Pick up together */}
        {readyIds.length > 1 && (
          <div className={`mb-3 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs ${tickedReady.length ? 'sticky top-2 z-20 border-orange-500/50 bg-background shadow-md' : 'border-border'}`}>
            <span className="text-muted-foreground">
              {tickedReady.length ? `${tickedReady.length} bill${tickedReady.length === 1 ? '' : 's'} ticked${tickedPackages ? ` · ${tickedPackages}` : ''}` : 'Tick bills to give them to one driver'}
            </span>
            {tickedReady.length > 0 && (
              <button type="button" onClick={() => setTicked(new Set())} className="rounded-lg px-2 py-1 font-medium text-muted-foreground hover:bg-muted">Clear</button>
            )}
            {tickedReady.length < readyIds.length && (
              <button type="button" onClick={() => setTicked(new Set(readyIds))} className="rounded-lg px-2 py-1 font-medium text-muted-foreground hover:bg-muted">Tick all ready</button>
            )}
            <button type="button" onClick={openPickupTogether} disabled={tickedReady.length === 0}
              className="ml-auto rounded-lg bg-orange-500 px-3 py-1.5 font-semibold text-white hover:bg-orange-600 disabled:opacity-40">
              Pick up together
            </button>
          </div>
        )}

        <div ref={listRef} className="space-y-3">
          {orders.length === 0 && (
            <div className="text-center py-12 text-muted-foreground text-sm">No orders to dispatch 🎉</div>
          )}
          {orders.map(order => (
            <div
              key={order.id}
              data-list-row
              onClick={() => handleViewOrder(order)}
              className="w-full text-left rounded-xl border border-border bg-card p-4 hover:bg-muted/30 transition-colors cursor-pointer"
            >
              <div className="flex items-start justify-between gap-2 mb-3">
                <div className="flex items-start gap-3 min-w-0">
                  {order.status === 'billed' && readyIds.length > 1 && (
                    <input type="checkbox" checked={ticked.has(order.id)} onChange={() => toggleTick(order.id)} onClick={e => e.stopPropagation()}
                      aria-label={`Tick ${order.shopkeeperName} to pick up together`}
                      className="mt-0.5 h-5 w-5 shrink-0 cursor-pointer rounded border-border accent-orange-500" />
                  )}
                  <div className="min-w-0">
                    <button type="button" data-row-open onClick={e => { e.stopPropagation(); handleViewOrder(order) }} className="rounded text-left font-medium text-sm hover:underline">{order.shopkeeperName}</button>
                    {order.shopkeeperPhone && (
                      <span className="ml-2 text-xs text-primary">{order.shopkeeperPhone}</span>
                    )}
                    {order.shopkeeperAddress && <p className="text-xs text-muted-foreground mt-0.5">{order.shopkeeperAddress}</p>}
                    {order.area && <p className="mt-1 flex w-fit rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground">{order.area}</p>}
                    {order.status === 'billed' && packagesLabel(order.totalBundles, order.totalCartons) ? (
                      <p className="mt-0.5 text-xs font-semibold tabular-nums text-foreground">{packagesLabel(order.totalBundles, order.totalCartons)}</p>
                    ) : null}
                    {order.status === 'dispatched' && order.deliveryAgentName && (
                      <p className="mt-0.5 text-xs text-muted-foreground">Driver: <span className="text-foreground">{order.deliveryAgentName}</span>{packagesLabel(order.totalBundles, order.totalCartons) ? ` · ${packagesLabel(order.totalBundles, order.totalCartons)}` : ''}</p>
                    )}
                  </div>
                </div>
                <StatusPill status={order.status} />
              </div>

              <div className="flex items-center justify-between">
                <div>
                  <p className="font-mono text-xs text-muted-foreground">{order.orderNumber}</p>
                  <p className="text-xs text-muted-foreground">Packed: {fmt(order.packedAt)}</p>
                </div>
                <div className="flex gap-2" onClick={e => e.stopPropagation()}>
                  {order.status === 'billed' && (
                    <button
                      type="button"
                      onClick={() => openPickupModal(order)}
                      disabled={isPending && activeId === order.id}
                      className="rounded-lg bg-orange-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-orange-600 disabled:opacity-50 transition-colors"
                    >
                      {isPending && activeId === order.id ? '…' : 'Pick Up'}
                    </button>
                  )}
                  {order.status === 'dispatched' && (
                    <button
                      type="button"
                      onClick={() => handleDeliver(order.id)}
                      disabled={isPending && activeId === order.id}
                      className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50 transition-colors"
                    >
                      {isPending && activeId === order.id ? '…' : '✓ Delivered'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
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
                  <span className="text-muted-foreground">Packed</span>
                  <span className="text-foreground">{fmt(detailOrder.packedAt)}</span>
                </div>
              </div>

              {/* Order Items */}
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
                {!detailLoading && detailItems.length > 0 && (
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
