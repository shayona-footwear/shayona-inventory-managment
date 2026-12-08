// Inventory → Overview lists, grouped the way the owner reads stock (7 Dec 2026):
// article (family name, e.g. SM-1078) → its colour (Black Gold) → size range (SX1078G · 6–10).
// Each `articles` row is one code + colour, so one row = one size range of a colour.
// Pure and client-side: the server sends the same rows as before.

/** What grouping needs from a row (old stock, cut size, made-between … rows all have it). */
export interface GroupRow { articleId: number; artName: string; artCode: string; color: string; colorCode: string; sizes: { size: string }[] }

export interface RangeLine<T> { row: T; range: string }
export interface ColourGroup<T> { key: string; colour: string; total: number; ranges: RangeLine<T>[] }
export interface ArticleGroup<T> { key: string; article: string; total: number; colours: ColourGroup<T>[] }

/** "6–10" from the sizes in their catalogue order; one size alone stays "7". */
export function sizeRange(v: Pick<GroupRow, 'sizes'>): string {
  if (!v.sizes.length) return ''
  const first = v.sizes[0].size
  const last = v.sizes[v.sizes.length - 1].size
  return first === last ? first : `${first}–${last}`
}

/**
 * Groups rows by article name, then colour name (same colour under two codes = one colour).
 * Order: first appearance (the rows' own order), or by `weight` totals, largest first, when
 * `byWeight` is set. Ranges inside a colour keep the rows' order.
 */
export function groupByArticle<T extends GroupRow>(rows: T[], weight: (r: T) => number, byWeight = false): ArticleGroup<T>[] {
  const articles = new Map<string, ArticleGroup<T>>()
  for (const row of rows) {
    const name = row.artName.trim() || row.artCode
    const aKey = name.toUpperCase()
    let a = articles.get(aKey)
    if (!a) { a = { key: aKey, article: name, total: 0, colours: [] }; articles.set(aKey, a) }
    const colour = row.color.trim() || row.colorCode || '—'
    const cKey = colour.toUpperCase()
    let c = a.colours.find((x) => x.key === cKey)
    if (!c) { c = { key: cKey, colour, total: 0, ranges: [] }; a.colours.push(c) }
    const w = weight(row)
    c.ranges.push({ row, range: sizeRange(row) })
    c.total += w
    a.total += w
  }
  const out = [...articles.values()]
  if (byWeight) {
    for (const a of out) a.colours.sort((x, y) => y.total - x.total)
    out.sort((x, y) => y.total - x.total)
  }
  return out
}
