'use client'

// One article in the shop (owner, 4 Dec 2026): photos, its colours, and for each size range (article
// code: Kids 1–3, Ladies 4–5, Gents 6–10 …) its MRP, set / carton buttons and the size matrix.
// Pairs typed for any colour or range stay while switching colours; one button puts them all in
// the cart (pairs per article code + size, as orders have always been written).

import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, Layers, Package, Tag, X } from 'lucide-react'
import { ShopSizeMatrix } from '@/components/shop/shop-size-matrix'
import type { ShopCarton, ShopSet } from '@/lib/shop/catalogue'
import { cartonsFor, pairsOf, sameQty, setPairs, setsFor } from '@/lib/shop/fill'
import { cartKey, inr, mrpText, type Cart, type ShopProduct, type ShopRange } from '@/lib/shop/store-model'
import { useBackdropClose } from '@/lib/use-backdrop-close'

type Drafts = Record<number, Record<string, number>> // article code+colour id → size → pairs

function fromCart(cart: Cart, r: ShopRange) {
  const out: Record<string, number> = {}
  for (const s of r.item.sizes) { const n = cart[cartKey(r.item.id, s)] ?? 0; if (n > 0) out[s] = n }
  return out
}

function RangeCard({ range, qty, onChange, sets, cartons }: {
  range: ShopRange; qty: Record<string, number>; onChange: (q: Record<string, number>) => void; sets: ShopSet[]; cartons: ShopCarton[]
}) {
  const fitSets = useMemo(() => setsFor(range.item, sets), [range.item, sets])
  const fitCartons = useMemo(() => cartonsFor(range.item, cartons), [range.item, cartons])
  const add = (more: Record<string, number>) => { const n = { ...qty }; for (const [s, v] of Object.entries(more)) n[s] = Math.min(999, (n[s] ?? 0) + v); onChange(n) }
  const it = range.item
  return (
    <div className="space-y-3 rounded-2xl border border-border p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <p className="text-sm font-bold">{`${it.segment ?? 'Sizes'} ${range.label}`}<span className="ml-1.5 font-normal text-muted-foreground">{it.code}</span></p>
        <p className="text-sm font-bold">{it.mrp != null ? `MRP ${inr(it.mrp)}` : <span className="font-normal text-muted-foreground">MRP on request</span>}</p>
      </div>
      {(fitSets.length > 0 || fitCartons.length > 0) && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Sets and cartons">
          {fitSets.map((s) => {
            const used = setPairs(s)
            const pairs = pairsOf(used)
            const on = sameQty(used, qty)
            return (
              <button key={`s${s.id}`} type="button" aria-pressed={on} onClick={() => onChange(used)}
                className={`rounded-lg border px-2.5 py-1.5 text-left text-xs ${on ? 'border-green-500 bg-green-500/15 ring-1 ring-green-500' : 'border-primary/40 bg-primary/5 active:bg-primary/10'}`}>
                <span className="flex items-center gap-1.5 text-sm font-semibold"><Layers className={`h-3.5 w-3.5 ${on ? 'text-green-500' : 'text-primary'}`} aria-hidden />
                  {s.name}{!new RegExp(`\\s${pairs}$`).test(s.name.trim()) && <span className="font-normal text-muted-foreground tabular-nums">{`· ${pairs}`}</span>}</span>
                <span className="text-muted-foreground">{Object.entries(used).map(([z, n]) => `${z}×${n}`).join('  ')}</span>
              </button>
            )
          })}
          {fitCartons.map((c) => (
            <button key={`c${c.id}`} type="button" onClick={() => add(Object.fromEntries(c.sizes.map((z) => [z.size, z.pairs])))}
              className="rounded-lg border border-border px-2.5 py-1.5 text-left text-xs active:bg-muted">
              <span className="flex items-center gap-1.5 text-sm font-semibold"><Package className="h-3.5 w-3.5" aria-hidden />{`+ Carton (${c.pairs} pairs)`}</span>
              <span className="text-muted-foreground">{c.sizes.map((z) => `${z.size}×${z.pairs}`).join('  ')}</span>
            </button>
          ))}
        </div>
      )}
      <ShopSizeMatrix key={it.id} sizes={it.sizes} quantities={qty} onChange={onChange} />
      {pairsOf(qty) > 0 && <button type="button" onClick={() => onChange({})} className="text-xs font-semibold text-muted-foreground underline">{`Clear ${range.label}`}</button>}
    </div>
  )
}

export function ProductSheet({ startKey, products, sets, cartons, cart, onSwitch, onClose, onSave }: {
  startKey: string
  products: ShopProduct[]
  sets: ShopSet[]
  cartons: ShopCarton[]
  cart: Cart
  /** Another colour was chosen (the address follows, without a new history step). */
  onSwitch: (key: string) => void
  onClose: () => void
  onSave: (drafts: Drafts) => void
}) {
  const start = products.find((p) => p.key === startKey)
  // Colours = products with the same article name.
  const colours = useMemo(() => (start ? products.filter((p) => p.name === start.name) : []), [products, start])
  const [key, setKey] = useState(startKey)
  const product = colours.find((c) => c.key === key) ?? start
  const [drafts, setDrafts] = useState<Drafts>(() => Object.fromEntries(colours.flatMap((c) => c.ranges.map((r) => [r.item.id, fromCart(cart, r)]))))
  const [photo, setPhoto] = useState(0)
  useEffect(() => { setPhoto(0) }, [key])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = '' }
  }, [onClose])
  const backdrop = useBackdropClose(onClose)

  if (!product) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" {...backdrop}>
        <div className="rounded-2xl bg-background p-6 text-center" onClick={(e) => e.stopPropagation()}>
          <p className="font-semibold">This article is not in the shop any more.</p>
          <button type="button" onClick={onClose} className="mt-4 h-11 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground">Back to the shop</button>
        </div>
      </div>
    )
  }

  const pairsOfProduct = (p: ShopProduct) => p.ranges.reduce((t, r) => t + pairsOf(drafts[r.item.id]), 0)
  const total = colours.reduce((t, c) => t + pairsOfProduct(c), 0)
  const colourCount = colours.filter((c) => pairsOfProduct(c) > 0).length
  const hadCart = colours.some((c) => c.ranges.some((r) => pairsOf(fromCart(cart, r)) > 0))
  const label = total === 0 ? (hadCart ? 'Remove from cart' : 'Choose sizes')
    : `${hadCart ? 'Update cart' : 'Add to cart'} · ${total} pairs${colourCount > 1 ? ` · ${colourCount} colours` : ''}`
  const mrp = mrpText(product)
  const pick = (k: string) => { setKey(k); onSwitch(k) }

  return (
    <div className="fixed inset-0 z-50 flex justify-center bg-black/60 sm:items-center sm:p-4" {...backdrop}>
      <section role="dialog" aria-modal="true" aria-label={`${product.name} ${product.color}`} onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-5xl flex-col bg-background sm:h-auto sm:max-h-[94vh] sm:rounded-3xl sm:border sm:border-border sm:shadow-2xl">
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5 sm:hidden">
          <button type="button" onClick={onClose} aria-label="Back" className="flex h-10 w-10 items-center justify-center rounded-xl hover:bg-muted"><ChevronLeft className="h-5 w-5" aria-hidden /></button>
          <p className="min-w-0 flex-1 truncate text-base font-bold" data-no-translate>{product.name}</p>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto sm:grid sm:grid-cols-2 sm:overflow-hidden">
          {/* Photos */}
          <div className="sm:flex sm:min-h-0 sm:flex-col sm:overflow-y-auto sm:border-r sm:border-border">
            <div className="relative bg-white">
              {/* eslint-disable-next-line @next/next/no-img-element -- photos already small (Blob) */}
              <img src={product.photos[photo] ?? product.photos[0]} alt={`${product.name} ${product.color} photo ${photo + 1}`} className="mx-auto aspect-square max-h-[42vh] w-full object-contain sm:max-h-none" />
              {product.discount && <span className="absolute left-3 top-3 rounded-md bg-red-600 px-2 py-1 text-xs font-bold uppercase text-white shadow">{`Extra ${product.discount.pct}% off`}</span>}
            </div>
            {product.photos.length > 1 && (
              <div className="no-scrollbar flex gap-2 overflow-x-auto px-3 py-2">
                {product.photos.map((src, i) => (
                  <button key={src} type="button" onClick={() => setPhoto(i)} aria-label={`Photo ${i + 1}`} aria-pressed={photo === i}
                    className={`h-14 w-14 shrink-0 overflow-hidden rounded-lg border-2 bg-white ${photo === i ? 'border-primary' : 'border-transparent'}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- thumbnail */}
                    <img src={src} alt="" className="h-full w-full object-contain" />
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Details + sizes */}
          <div className="space-y-4 p-3 sm:min-h-0 sm:overflow-y-auto sm:p-5">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <h2 className="font-display text-2xl font-bold leading-tight" data-no-translate>{product.name}</h2>
                <p className="text-sm text-muted-foreground">{[product.color, product.division, ...product.types].filter(Boolean).join(' · ')}</p>
              </div>
              <button type="button" onClick={onClose} aria-label="Close" className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl hover:bg-muted sm:flex"><X className="h-5 w-5" aria-hidden /></button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xl font-bold">{mrp ? `MRP ${mrp}` : <span className="text-base font-medium text-muted-foreground">MRP on request</span>}</p>
              {product.discount && (
                <span className="flex items-center gap-1 rounded-lg bg-red-600/10 px-2 py-1 text-sm font-bold text-red-700 dark:text-red-300">
                  <Tag className="h-4 w-4" aria-hidden />{`Extra ${product.discount.pct}% discount${product.discount.endsOn ? ` till ${new Date(`${product.discount.endsOn}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : ''}`}
                </span>
              )}
            </div>

            {colours.length > 1 && (
              <div>
                <p className="mb-0.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{`Colours (${colours.length})`}</p>
                <div className="no-scrollbar flex gap-2 overflow-x-auto pr-1 pt-1.5">
                  {colours.map((c) => {
                    const n = pairsOfProduct(c)
                    return (
                      <button key={c.key} type="button" onClick={() => pick(c.key)} aria-pressed={c.key === product.key} aria-label={`${c.color}${n ? `, ${n} pairs` : ''}`}
                        className={`relative flex shrink-0 items-center gap-2 rounded-xl border p-1.5 pr-3 text-left ${c.key === product.key ? 'border-primary bg-primary/10 ring-1 ring-primary' : n > 0 ? 'border-green-500' : 'border-border'}`}>
                        {/* eslint-disable-next-line @next/next/no-img-element -- thumbnail */}
                        <img src={c.photos[0]} alt="" className="h-10 w-10 rounded-lg bg-white object-contain" />
                        <span className="text-xs font-semibold">{c.color}</span>
                        {n > 0 && <span className="absolute -right-1 -top-1 rounded-full bg-green-600 px-1.5 text-[11px] font-bold tabular-nums text-white">{n}</span>}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{product.ranges.length > 1 ? `Size ranges (${product.ranges.length})` : 'Pairs per size'}</p>
              {product.ranges.map((r) => (
                <RangeCard key={r.item.id} range={r} qty={drafts[r.item.id] ?? {}} sets={sets} cartons={cartons}
                  onChange={(q) => setDrafts((d) => ({ ...d, [r.item.id]: q }))} />
              ))}
            </div>
          </div>
        </div>

        <div className="border-t border-border p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button type="button" onClick={() => onSave(drafts)} disabled={total === 0 && !hadCart}
            className="h-12 w-full rounded-xl bg-primary text-base font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">{label}</button>
        </div>
      </section>
    </div>
  )
}
