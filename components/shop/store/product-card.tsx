'use client'

import { mrpText, type ShopProduct } from '@/lib/shop/store-model'
import { useStore } from './store-context'

/** One article name + colour: photo, extra discount, size ranges, MRP. */
export function ProductCard({ product: p, className = '' }: { product: ShopProduct; className?: string }) {
  const { openProduct, inCart } = useStore()
  const pairs = inCart[p.key] ?? 0
  const mrp = mrpText(p)
  return (
    <button type="button" onClick={() => openProduct(p.key)}
      className={`group flex w-full flex-col overflow-hidden rounded-2xl border border-border bg-card text-left transition hover:border-primary/60 hover:shadow-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${className}`}>
      <div className="relative aspect-square w-full overflow-hidden bg-white">
        {p.photos[0] && (
          // eslint-disable-next-line @next/next/no-img-element -- photos already small (Blob), no image optimiser
          <img src={p.photos[0]} alt={`${p.name} ${p.color}`} loading="lazy" className="h-full w-full object-contain transition duration-300 group-hover:scale-105" />
        )}
        {p.discount && (
          <span className="absolute left-2 top-2 rounded-md bg-red-600 px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white shadow">{`Extra ${p.discount.pct}% off`}</span>
        )}
        {pairs > 0 && <span className="absolute right-2 top-2 rounded-full bg-primary px-2 py-0.5 text-[11px] font-bold text-primary-foreground shadow">{`${pairs} in cart`}</span>}
      </div>
      <div className="flex flex-1 flex-col gap-0.5 p-2.5">
        <p className="truncate text-sm font-bold" data-no-translate>{p.name}</p>
        <p className="truncate text-xs text-muted-foreground">{p.color}</p>
        <p className="truncate text-[11px] text-muted-foreground">
          {p.ranges.map((r) => `${r.item.segment ? `${r.item.segment} ` : ''}${r.label}`).join(' · ')}
        </p>
        <p className="mt-auto pt-1 text-sm font-bold">{mrp ? `MRP ${mrp}` : <span className="font-medium text-muted-foreground">MRP on request</span>}</p>
      </div>
    </button>
  )
}
