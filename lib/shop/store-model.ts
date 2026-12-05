// Retailer shop as an online store (owner, 4 Dec 2026). Pure and client-safe: turns the cached shop
// catalogue (one row per article code + colour) into store products, filters and sorts them.
//
// One product = one article NAME + colour (owner: "same article with same colour shows many
// times"). Its size ranges are the article codes of that name and colour (FL0185B Kids 1–3,
// FL0185L Ladies 4–5, FL0185G Gents 6–10 …); each keeps its own sizes and latest MRP, and the
// cart still holds pairs per code + size, so orders are written exactly as before.

import type { ShopItem } from './catalogue'
import { sizeSortOrders } from '../catalog/sizes'

/** What a menu link, tile, banner button or product row shows. Every field is optional. */
export interface ShopFilter {
  division?: string
  segment?: string
  type?: string
  /** Article code starts, comma separated: "PUB, PUC" (owner, 4 Dec 2026: Flite PU winter articles). */
  codes?: string
  /** Only articles with an extra discount. */
  discount?: boolean
  /** Words to search for. */
  q?: string
  size?: string
  minMrp?: number
  maxMrp?: number
}

export type ShopSort = 'featured' | 'mrp-asc' | 'mrp-desc' | 'discount' | 'name'
export const SHOP_SORTS: Array<{ value: ShopSort; label: string }> = [
  { value: 'featured', label: 'Featured' },
  { value: 'discount', label: 'Extra discount first' },
  { value: 'mrp-asc', label: 'MRP: low to high' },
  { value: 'mrp-desc', label: 'MRP: high to low' },
  { value: 'name', label: 'Article name' },
]

/** Extra discount (shop_discounts). color '' = every colour of the article name. */
export interface ShopDiscount { artName: string; color: string; pct: number; endsOn: string | null }

/** One size range of a product = one article code (an item of the cached catalogue). */
export interface ShopRange {
  item: ShopItem
  /** "1–3", "6–10", or one size. */
  label: string
  type: string | null
}

export interface ShopProduct {
  /** NAME|colour — stable, used in the address (?p=) and for the cart. */
  key: string
  name: string
  color: string
  ranges: ShopRange[]
  photos: string[]
  division: string | null
  segments: string[]
  types: string[]
  sizes: string[]
  mrpMin: number | null
  mrpMax: number | null
  discount: ShopDiscount | null
  /** Catalogue position (article name order). */
  order: number
  /** Lower-case letters and digits of name, codes, colour, colour codes, segment, type, division. */
  text: string
}

export const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '')
export const productKey = (name: string, color: string) => `${name.trim().toUpperCase()}|${color.trim().toLowerCase()}`
const SEGMENT_ORDER = ['Kids', 'Baby', 'Ladies', 'Gents']

/** Today in India (YYYY-MM-DD): discounts run to the end of their last day there. */
export function todayInIndia(now = Date.now()): string {
  return new Date(now + 5.5 * 3600_000).toISOString().slice(0, 10)
}

/** The discount for an article name + colour: the colour's own one first, then the all-colours one. */
export function discountFor(discounts: ShopDiscount[], name: string, color: string, today: string): ShopDiscount | null {
  const n = name.trim().toUpperCase()
  const c = color.trim().toLowerCase()
  const live = discounts.filter((d) => d.artName.trim().toUpperCase() === n && (!d.endsOn || d.endsOn >= today))
  return live.find((d) => d.color.trim().toLowerCase() === c) ?? live.find((d) => !d.color.trim()) ?? null
}

function rangeLabel(sizes: string[]): string {
  if (sizes.length === 0) return ''
  return sizes.length === 1 ? sizes[0] : `${sizes[0]}–${sizes[sizes.length - 1]}`
}

/** Where a size range starts on the 11, 12, 13, 1 … 13 scale (children's 11–13 before 1). */
function rangeStart(sizes: string[]): number {
  if (sizes.length === 0) return 999
  return sizeSortOrders(sizes).get(sizes[0]) ?? 999
}

/**
 * Store products from the catalogue: one per article name + colour, size ranges smallest first.
 * `types` = article id → shop type; discounts as stored (expired ones are ignored here).
 */
export function buildProducts(items: ShopItem[], types: Record<number, string>, discounts: ShopDiscount[], today = todayInIndia()): ShopProduct[] {
  const groups = new Map<string, ShopItem[]>()
  for (const i of items) {
    const k = productKey(i.name, i.color)
    const g = groups.get(k)
    if (g) g.push(i)
    else groups.set(k, [i])
  }
  let order = 0
  const out: ShopProduct[] = []
  for (const [key, group] of groups) {
    const ranges: ShopRange[] = group
      .map((item) => ({ item, label: rangeLabel(item.sizes), type: types[item.id] ?? null }))
      .sort((a, b) => rangeStart(a.item.sizes) - rangeStart(b.item.sizes) || a.item.code.localeCompare(b.item.code))
    const first = ranges[0].item
    const mrps = ranges.map((r) => r.item.mrp).filter((m): m is number => m != null)
    const segments = [...new Set(ranges.map((r) => r.item.segment).filter((s): s is string => !!s))]
      .sort((a, b) => (SEGMENT_ORDER.indexOf(a) + 1 || 99) - (SEGMENT_ORDER.indexOf(b) + 1 || 99))
    const typeList = [...new Set(ranges.map((r) => r.type).filter((t): t is string => !!t))]
    const sizes: string[] = []
    for (const r of ranges) for (const s of r.item.sizes) if (!sizes.includes(s)) sizes.push(s)
    // Photos: the range with the most photos leads (the gents and kids photo are often the same shoe).
    const photoRange = [...ranges].sort((a, b) => b.item.photos.length - a.item.photos.length)[0]
    const photos = [...new Set([...photoRange.item.photos, ...ranges.flatMap((r) => r.item.photos)])]
    out.push({
      key, name: first.name, color: first.color, ranges, photos,
      division: ranges.find((r) => r.item.division)?.item.division ?? null,
      segments, types: typeList, sizes,
      mrpMin: mrps.length ? Math.min(...mrps) : null,
      mrpMax: mrps.length ? Math.max(...mrps) : null,
      discount: discountFor(discounts, first.name, first.color, today),
      order: order++,
      text: norm([first.name, first.color, ...ranges.flatMap((r) => [r.item.code, r.item.colorCode, r.item.segment ?? '', r.type ?? '']), first.division ?? ''].join(' ')),
    })
  }
  return out
}

/** Code starts from "PUB, puc ;X" → ["PUB", "PUC", "X"]. */
export function codePrefixes(codes: string | undefined): string[] {
  return (codes ?? '').split(/[,;\s]+/).map((c) => c.trim().toUpperCase()).filter(Boolean)
}

export function matchesFilter(p: ShopProduct, f: ShopFilter): boolean {
  if (f.division && p.division !== f.division && !p.ranges.some((r) => r.item.division === f.division)) return false
  if (f.segment && !p.segments.includes(f.segment)) return false
  if (f.type && !p.types.includes(f.type)) return false
  if (f.discount && !p.discount) return false
  if (f.size && !p.sizes.includes(f.size)) return false
  const prefixes = codePrefixes(f.codes)
  if (prefixes.length && !p.ranges.some((r) => prefixes.some((x) => r.item.code.toUpperCase().startsWith(x)))) return false
  if (f.minMrp != null && (p.mrpMax == null || p.mrpMax < f.minMrp)) return false
  if (f.maxMrp != null && (p.mrpMin == null || p.mrpMin > f.maxMrp)) return false
  if (f.q) {
    // Every word must appear (in any order): "flite black 6" finds FL-… Black with size 6.
    const words = f.q.toLowerCase().split(/\s+/).map(norm).filter(Boolean)
    if (!words.every((w) => p.text.includes(w) || p.sizes.includes(w))) return false
  }
  return true
}

export function sortProducts(list: ShopProduct[], sort: ShopSort): ShopProduct[] {
  const out = [...list]
  const mrp = (p: ShopProduct, hi: boolean) => (hi ? p.mrpMax : p.mrpMin)
  switch (sort) {
    case 'mrp-asc': return out.sort((a, b) => (mrp(a, false) ?? Infinity) - (mrp(b, false) ?? Infinity) || a.order - b.order)
    case 'mrp-desc': return out.sort((a, b) => (mrp(b, true) ?? -Infinity) - (mrp(a, true) ?? -Infinity) || a.order - b.order)
    case 'discount': return out.sort((a, b) => (b.discount?.pct ?? 0) - (a.discount?.pct ?? 0) || a.order - b.order)
    case 'name': return out.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }) || a.color.localeCompare(b.color))
    default: return out
  }
}

export function filterProducts(list: ShopProduct[], f: ShopFilter, sort: ShopSort = 'featured'): ShopProduct[] {
  return sortProducts(list.filter((p) => matchesFilter(p, f)), sort)
}

/** Values present in the products, for menus and filter lists. */
export function facets(list: ShopProduct[]) {
  const div = new Set<string>(); const seg = new Set<string>(); const typ = new Set<string>(); const siz = new Set<string>()
  for (const p of list) {
    for (const r of p.ranges) if (r.item.division) div.add(r.item.division)
    p.segments.forEach((s) => seg.add(s)); p.types.forEach((t) => typ.add(t)); p.sizes.forEach((s) => siz.add(s))
  }
  const segments = [...seg].sort((a, b) => (SEGMENT_ORDER.indexOf(a) + 1 || 99) - (SEGMENT_ORDER.indexOf(b) + 1 || 99))
  const sizeOrder = sizeSortOrders([...siz])
  return {
    divisions: [...div].sort(),
    segments,
    types: [...typ].sort(),
    sizes: [...siz].sort((a, b) => {
      // Children's 11–13 first, then 1 … 13 as on the size charts.
      const na = Number(a); const nb = Number(b)
      if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb
      return (sizeOrder.get(a) ?? 0) - (sizeOrder.get(b) ?? 0)
    }),
    discounts: list.filter((p) => p.discount).length,
  }
}

// ── Filter ⇄ address (?division=…&segment=…) so Back works and a link can be shared ──

const FILTER_KEYS = ['division', 'segment', 'type', 'codes', 'q', 'size'] as const

export function filterToParams(f: ShopFilter, p = new URLSearchParams()): URLSearchParams {
  for (const k of FILTER_KEYS) { const v = f[k]; if (v) p.set(k, String(v)) }
  if (f.discount) p.set('discount', '1')
  if (f.minMrp != null) p.set('min', String(f.minMrp))
  if (f.maxMrp != null) p.set('max', String(f.maxMrp))
  return p
}

export function filterFromParams(p: URLSearchParams): ShopFilter {
  const f: ShopFilter = {}
  for (const k of FILTER_KEYS) { const v = p.get(k)?.trim(); if (v) f[k] = v.slice(0, 80) }
  if (p.get('discount') === '1') f.discount = true
  const min = Number(p.get('min')); const max = Number(p.get('max'))
  if (p.get('min') && Number.isFinite(min)) f.minMrp = min
  if (p.get('max') && Number.isFinite(max)) f.maxMrp = max
  return f
}

/** A short title for a filter: "Gents · Sandal", "Extra discount", "PUB, PUC". */
export function filterTitle(f: ShopFilter): string {
  const parts = [f.discount ? 'Extra discount' : '', f.division ?? '', f.segment ?? '', f.type ?? '', codePrefixes(f.codes).join(', '), f.size ? `Size ${f.size}` : '', f.q ? `“${f.q}”` : '']
  return parts.filter(Boolean).join(' · ') || 'All articles'
}

export const isEmptyFilter = (f: ShopFilter) => filterToParams(f).toString() === ''

/** Pairs per size typed for one article code; the cart key stays "itemId|size" (unchanged). */
export type Cart = Record<string, number>
export const cartKey = (itemId: number, size: string) => `${itemId}|${size}`

export const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`

/** "₹299" or "₹249 – ₹399". */
export function mrpText(p: { mrpMin: number | null; mrpMax: number | null }): string | null {
  if (p.mrpMin == null || p.mrpMax == null) return null
  return p.mrpMin === p.mrpMax ? inr(p.mrpMin) : `${inr(p.mrpMin)} – ${inr(p.mrpMax)}`
}
