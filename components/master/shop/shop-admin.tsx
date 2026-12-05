'use client'

// Master → Shop (owner, 4 Dec 2026): the retailer shop's home page (editor), extra discounts and
// article types. The tab is kept in the address (#page, #discounts, #types).

import { useMemo } from 'react'
import dynamic from 'next/dynamic'
import { ExternalLink } from 'lucide-react'
import { useHashTab } from '@/lib/use-hash-tab'
import type { ShopCatalogue } from '@/lib/shop/catalogue'
import type { ShopStoreExtras } from '@/lib/shop/store'
import type { DiscountRow, ShopPageState, TypeRow } from '@/lib/shop/store-admin'
import { buildProducts, facets } from '@/lib/shop/store-model'
import { StoreProvider, type StoreApi } from '@/components/shop/store/store-context'
import { PageHeader } from '@/app/orders/_components/shared'
import { DiscountsTab } from './discounts-tab'
import { TypesTab } from './types-tab'

// The editor is large: only loaded when its tab is open, never on the server.
const ShopPageEditor = dynamic(() => import('./page-editor').then((m) => m.ShopPageEditor), {
  ssr: false,
  loading: () => <p className="p-10 text-center text-sm text-muted-foreground">Opening the editor…</p>,
})

export function ShopAdmin({ catalogue, extras, pageState, discounts, typeRows, canEditShop, canEditTypes }: {
  catalogue: ShopCatalogue; extras: ShopStoreExtras; pageState: ShopPageState | null; discounts: DiscountRow[] | null
  typeRows: TypeRow[]; canEditShop: boolean; canEditTypes: boolean
}) {
  const tabs = canEditShop ? (['page', 'discounts', 'types'] as const) : (['types'] as const)
  const [tab, setTab] = useHashTab(tabs, tabs[0])
  const products = useMemo(() => buildProducts(catalogue.items, extras.types, extras.discounts), [catalogue.items, extras])
  const fx = useMemo(() => facets(products), [products])
  // Preview store for the editor: links do nothing there.
  const api: StoreApi = useMemo(() => ({ products, facets: fx, browse: () => {}, openProduct: () => {}, inCart: {}, preview: true }), [products, fx])
  const articles = useMemo(() => {
    const m = new Map<string, Set<string>>()
    for (const p of products) m.set(p.name, (m.get(p.name) ?? new Set()).add(p.color))
    return [...m].map(([name, c]) => ({ name, colors: [...c].sort() })).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
  }, [products])
  const label: Record<string, string> = { page: 'Home page', discounts: `Extra discount (${discounts?.length ?? 0})`, types: 'Types' }

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-[96rem] px-4 py-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <PageHeader title="Master · Shop" subtitle={`Retailer shop: ${products.length} articles (name + colour) with photos`} />
          <a href="/shop" target="_blank" rel="noreferrer" className="flex h-10 items-center gap-1.5 rounded-xl border border-border px-3 text-sm font-semibold hover:bg-muted">
            Open the shop<ExternalLink className="h-4 w-4" aria-hidden />
          </a>
        </div>
        <div role="tablist" className="mb-4 flex gap-1.5 overflow-x-auto">
          {tabs.map((t) => (
            <button key={t} role="tab" type="button" aria-selected={tab === t} onClick={() => setTab(t)}
              className={`h-10 shrink-0 rounded-full border px-4 text-sm font-semibold ${tab === t ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:bg-muted'}`}>{label[t]}</button>
          ))}
        </div>
        <StoreProvider value={api}>
          {tab === 'page' && canEditShop && pageState && (
            <ShopPageEditor initial={pageState.draft ?? pageState.published} publishedAt={pageState.publishedAt} draftAt={pageState.draftAt} />
          )}
        </StoreProvider>
        {tab === 'discounts' && canEditShop && discounts && <DiscountsTab initial={discounts} articles={articles} />}
        {tab === 'types' && <TypesTab initial={typeRows} canEdit={canEditTypes} />}
      </div>
    </div>
  )
}
