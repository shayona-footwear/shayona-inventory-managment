// "MIX" colour in New Order (owner, 4 Dec 2026): some parties take an article in any colours. The
// salesman picks MIX (first in the colour row) and types sizes and pairs only; the order line's
// colour is "MIX" and the picker packs whatever colours are in stock. Billing already accepts any
// colour on such a line: a colour with no code in the master falls back to article + size
// (lib/billing/order-receipt.ts).
//
// Screen only (pure, no database): the article as the catalogue gives it, plus a MIX colour whose
// sizes are every size of the article (all colours, all codes). Only for articles with 2+ colours.

import type { ArticleDetail } from '../catalog/order-catalogue'

export const MIX_COLOUR = 'MIX'
/** Colour id of MIX (catalogue ids are positive); also the "articleId" its sizes are filed under. */
export const MIX_ID = -1

export const isMixColour = (colour: string | null | undefined) => (colour ?? '').trim().toUpperCase() === MIX_COLOUR

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toUpperCase()

export function withMixColour(a: ArticleDetail): ArticleDetail {
  if (a.colors.length < 2 || a.colors.some((c) => c.id === MIX_ID || isMixColour(c.colorName))) return a
  // Every size of every colour, once per code + size.
  const seen = new Set<string>()
  const rows: { sizeLabel: string; sortOrder: number; artCode: string }[] = []
  for (const s of a.sizes) {
    const k = `${s.artCode}|${norm(s.sizeLabel)}`
    if (seen.has(k)) continue
    seen.add(k)
    rows.push({ sizeLabel: s.sizeLabel, sortOrder: s.sortOrder, artCode: s.artCode })
  }
  if (rows.length === 0) return a
  const multi = new Set(rows.map((r) => r.artCode)).size > 1
  // Same order as the catalogue: children's codes (sizes 1–5) first, then by smallest size; sizes in chart order.
  const rank = new Map<string, number>()
  for (const code of new Set(rows.map((r) => r.artCode))) {
    const nums = rows.filter((r) => r.artCode === code).map((r) => Number(r.sizeLabel)).filter((n) => Number.isFinite(n))
    rank.set(code, (nums.some((n) => n >= 1 && n <= 5) ? 0 : 1000) + (nums.length ? Math.min(...nums) : 999))
  }
  rows.sort((x, y) => (multi ? (rank.get(x.artCode)! - rank.get(y.artCode)!) || x.artCode.localeCompare(y.artCode) : 0)
    || x.sortOrder - y.sortOrder || x.sizeLabel.localeCompare(y.sizeLabel, undefined, { numeric: true }))
  // Without codes, one size label once (two codes of the same size never happen when not multi).
  const sizes = rows.map((r, i) => ({
    id: -1000 - i, articleId: MIX_ID, sizeLabel: r.sizeLabel, sortOrder: i, artCode: r.artCode,
    key: multi ? `${r.artCode}:${r.sizeLabel}` : r.sizeLabel,
  }))
  return {
    ...a,
    colors: [{ id: MIX_ID, articleId: MIX_ID, colorName: MIX_COLOUR, colorHex: null, colorCode: '' }, ...a.colors],
    sizes: [...a.sizes, ...sizes],
  }
}
