'use client'

// Shop home page sections (owner, 4 Dec 2026). Staff place and set them in Master → Shop → Home page
// (Puck editor); this file draws them for retailers and inside the editor. Each section reads the
// products from the store context, so a row like "Extra discount" fills itself.

import { useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import { filterProducts, filterTitle, type ShopFilter } from '@/lib/shop/store-model'
import type { BlockProps, PageBlock, ShopPageData, Tile } from '@/lib/shop/page-model'
import { ProductCard } from './product-card'
import { useStore } from './store-context'

function SectionHead({ title, subtitle, count, onAll }: { title: string; subtitle?: string; count?: number; onAll?: () => void }) {
  if (!title && !onAll) return null
  return (
    <div className="mb-3 flex items-end justify-between gap-3">
      <div className="min-w-0">
        {title && <h2 className="font-display text-lg font-bold leading-tight sm:text-xl">{title}</h2>}
        {subtitle && <p className="text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {onAll && (
        <button type="button" onClick={onAll} className="flex shrink-0 items-center gap-0.5 text-sm font-semibold text-primary hover:underline">
          {count != null ? `See all ${count}` : 'See all'}<ChevronRight className="h-4 w-4" aria-hidden />
        </button>
      )}
    </div>
  )
}

/** Shown in the editor only, where a section has nothing to show yet. */
function EmptyInEditor({ text }: { text: string }) {
  const { preview } = useStore()
  return preview ? <p className="rounded-xl border border-dashed border-border p-4 text-center text-sm text-muted-foreground">{text}</p> : null
}

export function BannerBlock({ title, subtitle, image, buttonText, filter, tone, size }: BlockProps['Banner']) {
  const { browse } = useStore()
  const toneCls = tone === 'light' ? 'bg-muted text-foreground' : tone === 'dark' ? 'bg-zinc-900 text-white' : 'bg-gradient-to-br from-primary via-primary to-blue-900 text-primary-foreground'
  return (
    <section className={`relative overflow-hidden rounded-3xl ${toneCls} ${size === 'small' ? 'min-h-[9rem]' : 'min-h-[13rem] sm:min-h-[18rem]'}`}>
      {image && (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element -- Blob picture, already small */}
          <img src={image} alt="" className="absolute inset-0 h-full w-full object-cover" />
          <div className="absolute inset-0 bg-gradient-to-r from-black/70 via-black/35 to-transparent" />
        </>
      )}
      <div className={`relative flex h-full flex-col justify-center gap-2 p-5 sm:p-10 ${image ? 'text-white' : ''} ${size === 'small' ? 'min-h-[9rem]' : 'min-h-[13rem] sm:min-h-[18rem]'}`}>
        {title && <h2 className="max-w-xl font-display text-2xl font-bold leading-tight sm:text-4xl">{title}</h2>}
        {subtitle && <p className="max-w-xl text-sm opacity-90 sm:text-base">{subtitle}</p>}
        {buttonText && (
          <button type="button" onClick={() => browse(filter ?? {}, title || buttonText)}
            className="mt-2 w-fit rounded-xl bg-white px-5 py-2.5 text-sm font-bold text-zinc-900 shadow hover:bg-white/90">{buttonText}</button>
        )}
      </div>
    </section>
  )
}

function TileButton({ tile, shape }: { tile: Tile & { count: number }; shape: 'circle' | 'square' }) {
  const { browse } = useStore()
  return (
    <button type="button" onClick={() => browse(tile.filter, tile.label)}
      className="group flex w-24 shrink-0 flex-col items-center gap-1.5 text-center sm:w-32">
      <span className={`block aspect-square w-full overflow-hidden border border-border bg-white transition group-hover:border-primary group-hover:shadow-md ${shape === 'circle' ? 'rounded-full' : 'rounded-2xl'}`}>
        {tile.image && (
          // eslint-disable-next-line @next/next/no-img-element -- Blob picture
          <img src={tile.image} alt="" loading="lazy" className={`h-full w-full ${shape === 'circle' ? 'object-cover p-1' : 'object-contain'}`} />
        )}
      </span>
      <span className="text-sm font-semibold leading-tight">{tile.label}</span>
      <span className="text-[11px] text-muted-foreground">{`${tile.count} articles`}</span>
    </button>
  )
}

export function TilesBlock({ title, source, tiles, shape }: BlockProps['Tiles']) {
  const { products, facets } = useStore()
  const list = useMemo(() => {
    const base: Tile[] = source === 'custom' ? tiles ?? []
      : (source === 'divisions' ? facets.divisions.map((v) => ({ label: v, image: '', filter: { division: v } }))
        : source === 'segments' ? facets.segments.map((v) => ({ label: v, image: '', filter: { segment: v } }))
          : facets.types.map((v) => ({ label: v, image: '', filter: { type: v } })))
    // A tile without its own picture shows the first article it opens.
    return base.map((t) => {
      const found = filterProducts(products, t.filter ?? {})
      return { ...t, label: t.label || filterTitle(t.filter ?? {}), image: t.image || found[0]?.photos[0] || '', count: found.length }
    }).filter((t) => t.count > 0)
  }, [source, tiles, facets, products])
  if (list.length === 0) return <EmptyInEditor text={source === 'types' ? 'No article has a type yet. Add types in Master → Shop → Types.' : 'No tiles with articles yet.'} />
  return (
    <section>
      <SectionHead title={title} />
      <div className="no-scrollbar -mx-3 flex gap-3 overflow-x-auto px-3 pb-1 sm:mx-0 sm:flex-wrap sm:gap-5 sm:px-0">
        {list.map((t, i) => <TileButton key={`${t.label}-${i}`} tile={t} shape={shape} />)}
      </div>
    </section>
  )
}

function useRowProducts(filter: ShopFilter | undefined, sort: BlockProps['ProductRow']['sort'], limit: number) {
  const { products } = useStore()
  return useMemo(() => {
    const all = filterProducts(products, filter ?? {}, sort)
    return { shown: all.slice(0, Math.max(1, limit || 12)), total: all.length }
  }, [products, filter, sort, limit])
}

export function ProductRowBlock({ title, subtitle, filter, sort, limit }: BlockProps['ProductRow']) {
  const { browse } = useStore()
  const { shown, total } = useRowProducts(filter, sort, limit)
  if (total === 0) return <EmptyInEditor text={`“${title || filterTitle(filter ?? {})}”: no articles match yet.`} />
  return (
    <section>
      <SectionHead title={title} subtitle={subtitle} count={total} onAll={() => browse(filter ?? {}, title)} />
      <div className="no-scrollbar -mx-3 flex snap-x gap-3 overflow-x-auto px-3 pb-2 sm:mx-0 sm:px-0">
        {shown.map((p) => <div key={p.key} className="w-40 shrink-0 snap-start sm:w-52"><ProductCard product={p} className="h-full" /></div>)}
      </div>
    </section>
  )
}

export function ProductGridBlock({ title, filter, sort, limit }: BlockProps['ProductGrid']) {
  const { browse } = useStore()
  const { shown, total } = useRowProducts(filter, sort, limit)
  if (total === 0) return <EmptyInEditor text={`“${title || filterTitle(filter ?? {})}”: no articles match yet.`} />
  return (
    <section>
      <SectionHead title={title} count={total} onAll={() => browse(filter ?? {}, title)} />
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {shown.map((p) => <li key={p.key}><ProductCard product={p} className="h-full" /></li>)}
      </ul>
      {total > shown.length && (
        <button type="button" onClick={() => browse(filter ?? {}, title)} className="mx-auto mt-4 block h-11 rounded-xl border border-border px-6 text-sm font-semibold hover:bg-muted">
          {`See all ${total} articles`}
        </button>
      )}
    </section>
  )
}

export function NoticeBlock({ text, tone }: BlockProps['Notice']) {
  if (!text) return <EmptyInEditor text="Type the notice text." />
  const cls = tone === 'green' ? 'bg-green-600 text-white' : tone === 'amber' ? 'bg-amber-400 text-zinc-900' : tone === 'dark' ? 'bg-zinc-900 text-white' : 'bg-primary text-primary-foreground'
  return <p className={`rounded-2xl px-4 py-3 text-center text-sm font-semibold ${cls}`}>{text}</p>
}

export function HeadingBlock({ text, subtitle }: BlockProps['Heading']) {
  if (!text && !subtitle) return <EmptyInEditor text="Type a heading." />
  return (
    <div className="pt-2">
      {text && <h2 className="font-display text-xl font-bold sm:text-2xl">{text}</h2>}
      {subtitle && <p className="text-sm text-muted-foreground">{subtitle}</p>}
    </div>
  )
}

export function renderBlock(b: PageBlock) {
  switch (b.type) {
    case 'Banner': return <BannerBlock {...b.props} />
    case 'Tiles': return <TilesBlock {...b.props} />
    case 'ProductRow': return <ProductRowBlock {...b.props} />
    case 'ProductGrid': return <ProductGridBlock {...b.props} />
    case 'Notice': return <NoticeBlock {...b.props} />
    case 'Heading': return <HeadingBlock {...b.props} />
    default: return null
  }
}

/** The home page for retailers (no editor code is loaded). */
export function ShopPage({ data }: { data: ShopPageData }) {
  return (
    <div className="space-y-8">
      {data.content.map((b) => <div key={b.props.id}>{renderBlock(b)}</div>)}
    </div>
  )
}
