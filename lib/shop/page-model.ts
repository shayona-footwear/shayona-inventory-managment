// Shop home page made in the editor (owner, 4 Dec 2026: "change a section without coding").
// The page is Puck editor data (https://github.com/puckeditor/puck, MIT): a list of sections with
// their settings, saved as JSON in shop_pages. The shop draws it with its own small renderer
// (components/shop/store/blocks.tsx), so retailers' phones never download the editor.
// Pure and client-safe; the server checks saved pages with cleanShopPage().

import type { ShopFilter, ShopSort } from './store-model'
import { isBlobUrl } from '../photos/limits'

export interface MenuLink { label: string; filter: ShopFilter }
export interface Tile { label: string; image: string; filter: ShopFilter }

export interface BlockProps {
  Banner: { title: string; subtitle: string; image: string; buttonText: string; filter: ShopFilter; tone: 'brand' | 'dark' | 'light'; size: 'small' | 'large' }
  Tiles: { title: string; source: 'divisions' | 'segments' | 'types' | 'custom'; tiles: Tile[]; shape: 'circle' | 'square' }
  ProductRow: { title: string; subtitle: string; filter: ShopFilter; sort: ShopSort; limit: number }
  ProductGrid: { title: string; filter: ShopFilter; sort: ShopSort; limit: number }
  Notice: { text: string; tone: 'brand' | 'green' | 'amber' | 'dark' }
  Heading: { text: string; subtitle: string }
}
export type BlockType = keyof BlockProps
export const BLOCK_TYPES: BlockType[] = ['Banner', 'Tiles', 'ProductRow', 'ProductGrid', 'Notice', 'Heading']

export interface RootProps { title?: string; announcement: string; menu: MenuLink[] }
export type PageBlock = { [K in BlockType]: { type: K; props: BlockProps[K] & { id: string } } }[BlockType]
export interface ShopPageData { root: { props: RootProps }; content: PageBlock[]; zones?: Record<string, never> }

/** The page shown until staff publish their own (and the editor's starting point). */
export function defaultShopPage(): ShopPageData {
  let n = 0
  const id = (t: string) => `${t}-default-${++n}`
  return {
    root: {
      props: {
        title: 'Shop home',
        announcement: 'Order online · Shayona confirms every order before packing',
        menu: [
          { label: 'Extra discount', filter: { discount: true } },
          { label: 'Winter: PUB & PUC', filter: { codes: 'PUB, PUC' } },
          { label: 'Gents', filter: { segment: 'Gents' } },
          { label: 'Ladies', filter: { segment: 'Ladies' } },
          { label: 'Kids', filter: { segment: 'Kids' } },
          { label: 'Sparx', filter: { division: 'Sparx' } },
          { label: 'Flite PU', filter: { division: 'Flite PU' } },
          { label: 'Flite EVA', filter: { division: 'Flite EVA' } },
        ],
      },
    },
    content: [
      { type: 'Banner', props: { id: id('Banner'), title: 'New season footwear', subtitle: 'Sparx · Flite PU · Flite EVA — order by size, set or carton', image: '', buttonText: 'Shop all articles', filter: {}, tone: 'brand', size: 'large' } },
      { type: 'Tiles', props: { id: id('Tiles'), title: 'Shop by type', source: 'types', tiles: [], shape: 'circle' } },
      { type: 'ProductRow', props: { id: id('ProductRow'), title: 'Extra discount', subtitle: 'For a limited time', filter: { discount: true }, sort: 'discount', limit: 12 } },
      { type: 'ProductRow', props: { id: id('ProductRow'), title: 'Winter: PUB & PUC', subtitle: 'Flite PU — in demand this winter', filter: { codes: 'PUB, PUC' }, sort: 'featured', limit: 12 } },
      { type: 'Tiles', props: { id: id('Tiles'), title: 'Shop by division', source: 'divisions', tiles: [], shape: 'square' } },
      { type: 'Tiles', props: { id: id('Tiles'), title: 'Gents, Ladies, Kids', source: 'segments', tiles: [], shape: 'square' } },
      { type: 'ProductGrid', props: { id: id('ProductGrid'), title: 'All articles', filter: {}, sort: 'featured', limit: 24 } },
    ],
  }
}

// ── Checking a page before it is saved (server) ──

const MAX_BLOCKS = 40
const MAX_MENU = 20
const MAX_TILES = 24
const str = (v: unknown, max = 120) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const pick = <T extends string>(v: unknown, allowed: readonly T[], dflt: T): T => (allowed.includes(v as T) ? (v as T) : dflt)
const image = (v: unknown) => { const s = str(v, 500); return s && isBlobUrl(s) ? s : '' }
const SORTS: ShopSort[] = ['featured', 'mrp-asc', 'mrp-desc', 'discount', 'name']

export function cleanFilter(v: unknown): ShopFilter {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const f: ShopFilter = {}
  for (const k of ['division', 'segment', 'type', 'codes', 'q', 'size'] as const) { const s = str(o[k], 80); if (s) f[k] = s }
  if (o.discount === true || o.discount === 'true') f.discount = true
  for (const k of ['minMrp', 'maxMrp'] as const) { const n = Number(o[k]); if (o[k] !== '' && o[k] != null && Number.isFinite(n) && n >= 0) f[k] = n }
  return f
}

function cleanBlock(raw: unknown, i: number): PageBlock | null {
  const b = (raw && typeof raw === 'object' ? raw : {}) as { type?: unknown; props?: Record<string, unknown> }
  const p = b.props ?? {}
  const id = str(p.id, 80) || `block-${i}`
  const limit = Math.min(60, Math.max(1, Math.round(Number(p.limit) || 12)))
  switch (b.type) {
    case 'Banner': return { type: 'Banner', props: { id, title: str(p.title), subtitle: str(p.subtitle, 200), image: image(p.image), buttonText: str(p.buttonText, 40), filter: cleanFilter(p.filter), tone: pick(p.tone, ['brand', 'dark', 'light'] as const, 'brand'), size: pick(p.size, ['small', 'large'] as const, 'large') } }
    case 'Tiles': return { type: 'Tiles', props: { id, title: str(p.title), source: pick(p.source, ['divisions', 'segments', 'types', 'custom'] as const, 'custom'), shape: pick(p.shape, ['circle', 'square'] as const, 'square'),
      tiles: (Array.isArray(p.tiles) ? p.tiles : []).slice(0, MAX_TILES).map((t: Record<string, unknown>) => ({ label: str(t?.label, 40), image: image(t?.image), filter: cleanFilter(t?.filter) })) } }
    case 'ProductRow': return { type: 'ProductRow', props: { id, title: str(p.title), subtitle: str(p.subtitle, 200), filter: cleanFilter(p.filter), sort: pick(p.sort, SORTS, 'featured'), limit } }
    case 'ProductGrid': return { type: 'ProductGrid', props: { id, title: str(p.title), filter: cleanFilter(p.filter), sort: pick(p.sort, SORTS, 'featured'), limit } }
    case 'Notice': return { type: 'Notice', props: { id, text: str(p.text, 300), tone: pick(p.tone, ['brand', 'green', 'amber', 'dark'] as const, 'brand') } }
    case 'Heading': return { type: 'Heading', props: { id, text: str(p.text), subtitle: str(p.subtitle, 200) } }
    default: return null
  }
}

/** A page as saved: known sections only, texts trimmed, photos only from our Blob store. Throws when empty of meaning. */
export function cleanShopPage(raw: unknown): ShopPageData {
  const d = (raw && typeof raw === 'object' ? raw : {}) as { root?: { props?: Record<string, unknown> }; content?: unknown[] }
  const rp = d.root?.props ?? {}
  const content = (Array.isArray(d.content) ? d.content : []).slice(0, MAX_BLOCKS).map(cleanBlock).filter((b): b is PageBlock => b != null)
  return {
    root: {
      props: {
        title: 'Shop home',
        announcement: str(rp.announcement, 200),
        menu: (Array.isArray(rp.menu) ? rp.menu : []).slice(0, MAX_MENU)
          .map((m: Record<string, unknown>) => ({ label: str(m?.label, 40), filter: cleanFilter(m?.filter) }))
          .filter((m) => m.label),
      },
    },
    content,
    zones: {},
  }
}
