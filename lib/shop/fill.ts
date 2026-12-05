// Quick fill for one size range of a shop product: Master sets whose sizes all exist, and carton
// assortments (same division, sizes exist, the best per pairs + size code by the receiving rule).
// Same rules as the first shop screen (components/shop/shop-app.tsx). Pure, client-safe.

import { rankAssortments } from '../catalog/assortments'
import type { ShopCarton, ShopItem, ShopSet } from './catalogue'

export function setsFor(item: ShopItem, sets: ShopSet[]): ShopSet[] {
  return sets.filter((s) => {
    const k = Object.keys(s.quantities).filter((z) => s.quantities[z] > 0)
    return k.length > 0 && k.every((z) => item.sizes.includes(z))
  })
}

export function cartonsFor(item: ShopItem, cartons: ShopCarton[]): ShopCarton[] {
  if (!item.division || !item.segment) return []
  const d = item.division.toLowerCase()
  const fit = cartons.filter((c) => c.division.toLowerCase() === d && c.sizes.every((z) => item.sizes.includes(z.size)))
  const groups = new Map<string, ShopCarton[]>()
  for (const c of fit) groups.set(`${c.pairs}|${c.code}`, [...(groups.get(`${c.pairs}|${c.code}`) ?? []), c])
  return [...groups.values()].flatMap((g) => rankAssortments(g, { code: item.code, segment: item.segment }).best)
}

/** Pairs of a set that are more than 0. */
export const setPairs = (s: ShopSet) => Object.fromEntries(Object.entries(s.quantities).filter(([, n]) => n > 0))
export const sameQty = (a: Record<string, number>, b: Record<string, number>) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => (a[k] ?? 0) === (b[k] ?? 0))
export const pairsOf = (q: Record<string, number> | undefined) => Object.values(q ?? {}).reduce((t, n) => t + (n > 0 ? n : 0), 0)
