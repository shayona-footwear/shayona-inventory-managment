'use client'

// The retailer's cart (kept on this phone) and Place order. Lines are pairs per article code + size;
// they are shown per article and colour, with the size range they belong to. Placing the order is
// unchanged (app/actions/shop.ts → to_confirm); the server adds any extra discount as an article note.

import { useEffect, useMemo, useState, useTransition } from 'react'
import Link from 'next/link'
import { ChevronLeft, Minus, Plus, Tag } from 'lucide-react'
import { placeShopOrder } from '@/app/actions/shop'
import { inr, type ShopProduct, type ShopRange } from '@/lib/shop/store-model'
import { useBackdropClose } from '@/lib/use-backdrop-close'

export interface CartLine { key: string; product: ShopProduct; range: ShopRange; size: string; qty: number }

function Stepper({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <button type="button" aria-label={`One less, ${label}`} onClick={() => onChange(Math.max(0, value - 1))}
        className="flex h-10 w-10 items-center justify-center rounded-xl border border-border hover:bg-muted"><Minus className="h-4 w-4" aria-hidden /></button>
      <input aria-label={label} value={value || ''} placeholder="0" inputMode="numeric"
        onChange={(e) => onChange(Math.min(999, Math.max(0, parseInt(e.target.value.replace(/\D/g, '') || '0', 10))))}
        className="h-10 w-14 rounded-xl border border-input bg-background text-center text-base font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-ring" />
      <button type="button" aria-label={`One more, ${label}`} onClick={() => onChange(Math.min(999, value + 1))}
        className="flex h-10 w-10 items-center justify-center rounded-xl border border-border hover:bg-muted"><Plus className="h-4 w-4" aria-hidden /></button>
    </div>
  )
}

export function CartSheet({ lines, onChange, onEdit, onClose, onPlaced }: {
  lines: CartLine[]
  onChange: (key: string, qty: number) => void
  onEdit: (productKey: string) => void
  onClose: () => void
  onPlaced: () => void
}) {
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [placed, setPlaced] = useState<{ orderNumber: string; pairs: number } | null>(null)
  const [busy, start] = useTransition()
  const backdrop = useBackdropClose(() => { if (!busy) onClose() })
  const groups = useMemo(() => {
    const m = new Map<string, { product: ShopProduct; lines: CartLine[] }>()
    for (const l of lines) { const g = m.get(l.product.key) ?? { product: l.product, lines: [] }; g.lines.push(l); m.set(l.product.key, g) }
    // Sizes as on the article: smallest range first, then size order within it.
    const at = (l: CartLine) => l.product.ranges.indexOf(l.range) * 1000 + l.range.item.sizes.indexOf(l.size)
    for (const g of m.values()) g.lines.sort((a, b) => at(a) - at(b))
    return [...m.values()]
  }, [lines])
  const pairs = lines.reduce((t, l) => t + l.qty, 0)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = '' }
  }, [onClose, busy])

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60" {...backdrop}>
      <section role="dialog" aria-modal="true" aria-labelledby="cart-h" onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-lg flex-col bg-background shadow-2xl sm:border-l sm:border-border">
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <button type="button" onClick={onClose} disabled={busy} aria-label="Back" className="flex h-10 w-10 items-center justify-center rounded-xl hover:bg-muted"><ChevronLeft className="h-5 w-5" aria-hidden /></button>
          <h2 id="cart-h" className="flex-1 text-base font-bold">{placed ? 'Order placed' : `Your order · ${pairs} pairs`}</h2>
        </div>

        {placed ? (
          <div className="space-y-4 p-5 text-center">
            <p className="text-lg font-bold">Thank you!</p>
            <p className="text-sm text-muted-foreground">{`Order ${placed.orderNumber} (${placed.pairs} pairs) is sent. Shayona will check it and confirm.`}</p>
            <Link href="/shop/orders" className="mx-auto flex h-12 max-w-xs items-center justify-center rounded-xl border border-border text-sm font-bold hover:bg-muted">See my orders</Link>
            <button type="button" onClick={onClose} className="mx-auto block h-12 w-full max-w-xs rounded-xl bg-primary text-sm font-bold text-primary-foreground">Continue shopping</button>
          </div>
        ) : (
          <>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
              {groups.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">The cart is empty.</p>}
              {groups.map((g) => (
                <div key={g.product.key} className="rounded-2xl border border-border">
                  <div className="flex items-center gap-3 border-b border-border p-2.5">
                    {/* eslint-disable-next-line @next/next/no-img-element -- thumbnail */}
                    <img src={g.product.photos[0]} alt="" className="h-14 w-14 rounded-lg bg-white object-contain" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold" data-no-translate>{g.product.name}</p>
                      <p className="truncate text-xs text-muted-foreground">{g.product.color}</p>
                      {g.product.discount && <p className="flex items-center gap-1 text-xs font-semibold text-red-700 dark:text-red-300"><Tag className="h-3 w-3" aria-hidden />{`Extra ${g.product.discount.pct}% discount`}</p>}
                    </div>
                    <button type="button" onClick={() => onEdit(g.product.key)} className="shrink-0 rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold hover:bg-muted">Change</button>
                  </div>
                  <ul className="divide-y divide-border">
                    {g.lines.map((l) => (
                      <li key={l.key} className="flex items-center justify-between gap-2 px-3 py-1.5">
                        <span className="min-w-0 text-sm">
                          <span className="font-semibold">{`Size ${l.size}`}</span>
                          <span className="block truncate text-[11px] text-muted-foreground">{`${l.range.item.code}${l.range.item.mrp != null ? ` · MRP ${inr(l.range.item.mrp)}` : ''}`}</span>
                        </span>
                        <Stepper value={l.qty} onChange={(n) => onChange(l.key, n)} label={`${g.product.name} size ${l.size}`} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {groups.length > 0 && (
                <label className="block text-sm font-medium">Note for Shayona (optional)
                  <textarea value={notes} onChange={(e) => setNotes(e.target.value.slice(0, 500))} rows={2} placeholder="e.g. send by Monday"
                    className="mt-1 w-full rounded-xl border border-input bg-background px-3 py-2 text-base focus:outline-none focus:ring-2 focus:ring-ring" />
                </label>
              )}
              {error && <p role="alert" className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-700 dark:text-red-300">{error}</p>}
            </div>
            <div className="border-t border-border p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <button type="button" disabled={busy || pairs === 0}
                onClick={() => start(async () => {
                  setError(null)
                  try {
                    const r = await placeShopOrder({ lines: lines.map((l) => ({ itemId: l.range.item.id, size: l.size, qty: l.qty })), notes })
                    setPlaced(r); onPlaced()
                  } catch (e) { setError(e instanceof Error ? e.message : 'Order not sent. Try again.') }
                })}
                className="h-12 w-full rounded-xl bg-primary text-base font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
                {busy ? 'Sending…' : `Place order · ${pairs} pairs`}
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
