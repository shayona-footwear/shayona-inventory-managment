'use client'

// Retailer shop as an online store (owner, 4 Dec 2026): header with search, cart and My orders; a
// menu staff set in the page editor; the home page sections; article lists with filters; the article
// page with its size ranges; the cart. Where the retailer is lives in the address (?v=browse&type=…,
// ?p=<article>, ?cart=1), so the phone's Back button works. Browsing makes no server calls: the
// catalogue and store data come cached with the page; only Place order and Sign out call the server.
// The cart is kept on this phone under the same key as before, so carts made earlier stay.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { Home, LogOut, Package, Search, ShoppingBag, X } from 'lucide-react'
import { shopSignOut } from '@/app/actions/shop'
import type { ShopCatalogue } from '@/lib/shop/catalogue'
import type { ShopStoreExtras } from '@/lib/shop/store'
import { defaultShopPage } from '@/lib/shop/page-model'
import {
  buildProducts, cartKey, facets, filterFromParams, filterToParams, isEmptyFilter, matchesFilter,
  type Cart, type ShopFilter, type ShopProduct, type ShopRange, type ShopSort,
} from '@/lib/shop/store-model'
import { ShopPage } from './blocks'
import { BrowseView } from './browse-view'
import { CartSheet, type CartLine } from './cart-sheet'
import { ProductSheet } from './product-sheet'
import { StoreProvider, type StoreApi } from './store-context'

const cartStorageKey = (retailerId: string) => `shayona.shop.cart.v1.${retailerId}`
function loadCart(retailerId: string): Cart {
  try { const v = JSON.parse(localStorage.getItem(cartStorageKey(retailerId)) || '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} }
}
function saveCart(retailerId: string, cart: Cart) {
  try { localStorage.setItem(cartStorageKey(retailerId), JSON.stringify(cart)) } catch { /* private window: this visit only */ }
}
const SORTS: ShopSort[] = ['featured', 'mrp-asc', 'mrp-desc', 'discount', 'name']
const sameFilter = (a: ShopFilter, b: ShopFilter) => filterToParams(a).toString() === filterToParams(b).toString()

export function Storefront({ catalogue, extras, retailerId, retailerName }: {
  catalogue: ShopCatalogue; extras: ShopStoreExtras; retailerId: string; retailerName: string
}) {
  const router = useRouter()
  const sp = useSearchParams()
  const products = useMemo(() => buildProducts(catalogue.items, extras.types, extras.discounts), [catalogue.items, extras.types, extras.discounts])
  const fx = useMemo(() => facets(products), [products])
  const page = extras.page ?? defaultShopPage()
  // Menu buttons that would open an empty list (no extra discount today, no type yet) are hidden.
  const menu = useMemo(() => page.root.props.menu.filter((m) => products.some((p) => matchesFilter(p, m.filter))), [page, products])

  // ── Where we are (from the address) ──
  const view = sp.get('v') === 'browse' ? 'browse' : 'home'
  const filter = useMemo(() => filterFromParams(new URLSearchParams(sp.toString())), [sp])
  const sortParam = sp.get('sort') as ShopSort | null
  const sort: ShopSort = sortParam && SORTS.includes(sortParam) ? sortParam : 'featured'
  const title = sp.get('t')
  const openKey = sp.get('p')
  const cartOpen = sp.get('cart') === '1'

  // Steps this screen added, so closing an article / the cart goes Back instead of adding a step.
  const pushedOverlay = useRef(false)
  const go = useCallback((p: URLSearchParams, replace = false) => {
    const qs = p.toString()
    window.history[replace ? 'replaceState' : 'pushState'](null, '', `/shop${qs ? `?${qs}` : ''}`)
  }, [])
  const browse = useCallback((f: ShopFilter, t?: string) => {
    const p = filterToParams(f); p.set('v', 'browse'); if (t) p.set('t', t.slice(0, 60))
    go(p); window.scrollTo({ top: 0 })
  }, [go])
  const goHome = () => { go(new URLSearchParams()); window.scrollTo({ top: 0 }) }
  const withParam = (k: string, v: string | null) => { const p = new URLSearchParams(sp.toString()); if (v == null) p.delete(k); else p.set(k, v); return p }
  const openProduct = useCallback((key: string) => {
    const p = new URLSearchParams(window.location.search); p.set('p', key); p.delete('cart')
    pushedOverlay.current = true; go(p)
  }, [go])
  const closeOverlay = (k: 'p' | 'cart') => {
    if (pushedOverlay.current) { pushedOverlay.current = false; window.history.back() } else go(withParam(k, null), true)
  }
  const setFilter = (f: ShopFilter) => { const p = filterToParams(f); p.set('v', 'browse'); if (sort !== 'featured') p.set('sort', sort); go(p, true) }
  const setSort = (s: ShopSort) => go(withParam('sort', s === 'featured' ? null : s), true)
  useEffect(() => {
    // Back / Forward from the phone: an overlay that is gone was not "pushed" by us any more.
    const onPop = () => { pushedOverlay.current = false }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  // ── Search (typing waits 250 ms, then the list follows) ──
  const [q, setQ] = useState(filter.q ?? '')
  useEffect(() => { setQ(filter.q ?? '') }, [filter.q])
  useEffect(() => {
    const t = setTimeout(() => {
      const want = q.trim()
      if (want === (filter.q ?? '')) return
      if (view === 'browse') setFilter({ ...filter, q: want || undefined })
      else if (want) browse({ q: want })
    }, 250)
    return () => clearTimeout(t)
  }, [q])

  // ── Cart (on this phone) ──
  const [cart, setCart] = useState<Cart>({})
  const [loaded, setLoaded] = useState(false)
  useEffect(() => { setCart(loadCart(retailerId)); setLoaded(true) }, [retailerId])
  useEffect(() => { if (loaded) saveCart(retailerId, cart) }, [cart, loaded, retailerId])
  const byItem = useMemo(() => {
    const m = new Map<number, { product: ShopProduct; range: ShopRange }>()
    for (const p of products) for (const r of p.ranges) m.set(r.item.id, { product: p, range: r })
    return m
  }, [products])
  const cartLines = useMemo(() => Object.entries(cart).map(([k, qty]) => {
    const [id, size] = k.split('|'); const hit = byItem.get(Number(id))
    return hit && qty > 0 && hit.range.item.sizes.includes(size) ? { key: k, product: hit.product, range: hit.range, size, qty } : null
  }).filter(Boolean) as CartLine[], [cart, byItem])
  const cartPairs = cartLines.reduce((t, l) => t + l.qty, 0)
  const inCart = useMemo(() => {
    const m: Record<string, number> = {}
    for (const l of cartLines) m[l.product.key] = (m[l.product.key] ?? 0) + l.qty
    return m
  }, [cartLines])

  const api: StoreApi = useMemo(() => ({ products, facets: fx, browse, openProduct, inCart }), [products, fx, browse, openProduct, inCart])
  const activeMenu = view === 'browse' ? menu.findIndex((m) => sameFilter(m.filter, { ...filter, q: undefined })) : -1

  return (
    <StoreProvider value={api}>
      <div className="min-h-dvh bg-background pb-24">
        {page.root.props.announcement && (
          <p className="bg-primary px-3 py-1.5 text-center text-xs font-semibold text-primary-foreground">{page.root.props.announcement}</p>
        )}
        <header className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur">
          <div className="mx-auto flex max-w-7xl items-center gap-2 px-3 py-2.5 sm:gap-3 sm:px-4">
            <button type="button" onClick={goHome} className="flex min-w-0 items-center gap-2 text-left" aria-label="Shop home">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary font-display text-lg font-bold text-primary-foreground">S</span>
              <span className="hidden min-w-0 sm:block">
                <span className="block truncate font-display text-base font-bold leading-tight">Shayona</span>
                <span className="block max-w-[12rem] truncate text-xs text-muted-foreground" data-no-translate>{retailerName}</span>
              </span>
            </button>
            <label className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-xl border border-border bg-card px-3 focus-within:ring-2 focus-within:ring-ring">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="sr-only">Search articles</span>
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search article, colour, code" enterKeyHint="search"
                className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground" />
              {q && <button type="button" onClick={() => setQ('')} aria-label="Clear search" className="text-muted-foreground"><X className="h-4 w-4" aria-hidden /></button>}
            </label>
            <Link href="/shop/orders" aria-label="My orders" title="My orders" className="flex h-11 items-center gap-1.5 rounded-xl border border-border px-3 text-sm font-semibold hover:bg-muted">
              <Package className="h-4 w-4" aria-hidden /><span className="hidden md:inline">My orders</span>
            </Link>
            <button type="button" onClick={() => { pushedOverlay.current = true; go(withParam('cart', '1')) }} aria-label={`Cart, ${cartPairs} pairs`}
              className="relative flex h-11 items-center gap-1.5 rounded-xl bg-primary px-3 text-sm font-bold text-primary-foreground hover:bg-primary/90">
              <ShoppingBag className="h-5 w-5" aria-hidden /><span className="hidden md:inline">Cart</span>
              {cartPairs > 0 && <span className="absolute -right-1.5 -top-1.5 min-w-5 rounded-full bg-red-600 px-1 text-center text-[11px] font-bold leading-5 text-white tabular-nums">{cartPairs > 999 ? '999+' : cartPairs}</span>}
            </button>
            <button type="button" aria-label="Sign out" title="Sign out" onClick={async () => { await shopSignOut(); router.replace('/shop/sign-in'); router.refresh() }}
              className="hidden h-11 w-11 items-center justify-center rounded-xl border border-border text-muted-foreground hover:bg-muted sm:flex"><LogOut className="h-4 w-4" aria-hidden /></button>
          </div>
          <nav aria-label="Shop menu" className="mx-auto max-w-7xl px-3 pb-2 sm:px-4">
            <div className="no-scrollbar flex gap-1.5 overflow-x-auto">
              <button type="button" onClick={goHome} aria-current={view === 'home' ? 'page' : undefined}
                className={`flex h-9 shrink-0 items-center gap-1 rounded-full border px-3 text-sm font-semibold ${view === 'home' ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:bg-muted'}`}>
                <Home className="h-3.5 w-3.5" aria-hidden />Home
              </button>
              <button type="button" onClick={() => browse({}, 'All articles')} aria-current={view === 'browse' && isEmptyFilter({ ...filter, q: undefined }) ? 'page' : undefined}
                className={`h-9 shrink-0 rounded-full border px-3 text-sm font-semibold ${view === 'browse' && isEmptyFilter({ ...filter, q: undefined }) ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:bg-muted'}`}>All</button>
              {menu.map((m, i) => (
                <button key={`${m.label}-${i}`} type="button" onClick={() => browse(m.filter, m.label)} aria-current={activeMenu === i ? 'page' : undefined}
                  className={`h-9 shrink-0 rounded-full border px-3 text-sm font-semibold ${activeMenu === i ? 'border-primary bg-primary text-primary-foreground' : m.filter.discount ? 'border-red-600/40 text-red-700 hover:bg-red-600/10 dark:text-red-300' : 'border-border hover:bg-muted'}`}>
                  {m.label}
                </button>
              ))}
            </div>
          </nav>
        </header>

        <main className="mx-auto max-w-7xl px-3 pt-4 sm:px-4">
          {products.length === 0 ? (
            <p className="py-16 text-center text-sm text-muted-foreground">No articles to show yet. Please check again soon.</p>
          ) : view === 'browse' ? (
            <BrowseView filter={filter} sort={sort} title={title} onFilter={setFilter} onSort={setSort} />
          ) : (
            <ShopPage data={page} />
          )}
        </main>

        {cartPairs > 0 && !openKey && !cartOpen && (
          <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden">
            <button type="button" onClick={() => { pushedOverlay.current = true; go(withParam('cart', '1')) }} className="mx-auto flex h-12 w-full max-w-md items-center justify-between rounded-xl bg-primary px-4 text-primary-foreground">
              <span className="flex items-center gap-2 text-sm font-bold"><ShoppingBag className="h-5 w-5" aria-hidden />{`Cart · ${cartPairs} pairs`}</span>
              <span className="text-sm font-semibold">Review order →</span>
            </button>
          </div>
        )}

        {openKey && (
          <ProductSheet
            key={openKey.split('|')[0]}
            startKey={openKey}
            products={products}
            sets={catalogue.sets}
            cartons={catalogue.cartons}
            cart={cart}
            onSwitch={(k) => go(withParam('p', k), true)}
            onClose={() => closeOverlay('p')}
            onSave={(drafts) => {
              setCart((c) => {
                const next = { ...c }
                for (const [id, qty] of Object.entries(drafts)) {
                  for (const k of Object.keys(next)) if (k.startsWith(`${id}|`)) delete next[k]
                  for (const [size, n] of Object.entries(qty)) if (n > 0) next[cartKey(Number(id), size)] = n
                }
                return next
              })
              closeOverlay('p')
            }}
          />
        )}

        {cartOpen && (
          <CartSheet
            lines={cartLines}
            onChange={(key, qty) => setCart((c) => { const n = { ...c }; if (qty > 0) n[key] = qty; else delete n[key]; return n })}
            onEdit={(k) => { go(withParam('cart', null), true); setTimeout(() => openProduct(k), 0) }}
            onClose={() => closeOverlay('cart')}
            onPlaced={() => setCart({})}
          />
        )}
      </div>
    </StoreProvider>
  )
}
