// Direct bill of an order: which scanned boxes fill which order lines (pure; screen and server).
//
// Same rule as the biller's scan window (owner, 23 Nov 2026): a box fills an order line with the
// same article and size; a line with a saved article code needs that exact code (SS0101C 11 is not
// SS0101S 11), otherwise the article name must match the box's code. Lines that share article and
// size are filled in order. A box that fits no line, or comes after its lines are full, is an
// extra: it is still billed.
// Colour (owner, 27 Nov 2026: a BLACK WHITE box was taken for a WHITE BLACK line): a line whose
// colour has a code in the article master needs a box of that colour code. A colour with no code
// yet falls back to article + size.

import { articlesMatch } from '../billing-verification'

export interface ReceiptItem { id: number; artNumber: string; artCode?: string | null; sizeNumber: string | null; quantityOrdered: number; colourCode?: string | null }
export interface ReceiptBox { articleCode: string; sizeLabel: string; colourCode?: string | null }

export interface OrderReceipt {
  /** Pairs received per order line (0 = none came). */
  received: Map<number, number>
  /** Lines with fewer pairs than ordered. */
  short: { itemId: number; artNumber: string; sizeNumber: string | null; ordered: number; got: number }[]
  /** Boxes not on the order (or more than ordered), per article + size. */
  extra: { label: string; qty: number }[]
}

const code = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')

function fits(item: ReceiptItem, box: ReceiptBox): boolean {
  if (String(item.sizeNumber ?? '').trim().toUpperCase() !== box.sizeLabel.trim().toUpperCase()) return false
  if (item.colourCode && code(item.colourCode) !== code(box.colourCode ?? '')) return false
  return item.artCode ? code(item.artCode) === code(box.articleCode) : articlesMatch(item.artNumber.toUpperCase(), box.articleCode.toUpperCase())
}

/** Same article (size and colour aside): the line's code when it has one, else its name. */
function sameArticle(item: ReceiptItem, articleCode: string): boolean {
  return item.artCode ? code(item.artCode) === code(articleCode) : articlesMatch(item.artNumber.toUpperCase(), articleCode.toUpperCase())
}
const sizeOf = (s: string | null | undefined) => String(s ?? '').trim().toUpperCase()
const colourFits = (item: ReceiptItem, box: ReceiptBox) => !item.colourCode || code(item.colourCode) === code(box.colourCode ?? '')
const boxLabel = (box: ReceiptBox) => `${box.articleCode}${box.colourCode ? ` ${box.colourCode}` : ''} size ${box.sizeLabel}`

/** Boxes into lines, in order; what fits no line (or comes after its lines are full) is an extra. */
function allocate(items: readonly ReceiptItem[], boxes: readonly ReceiptBox[]) {
  const received = new Map<number, number>(items.map((i) => [i.id, 0]))
  const extraBoxes: ReceiptBox[] = []
  for (const box of boxes) {
    const line = items.find((i) => fits(i, box) && (received.get(i.id) ?? 0) < i.quantityOrdered)
    if (line) received.set(line.id, (received.get(line.id) ?? 0) + 1)
    else extraBoxes.push(box)
  }
  return { received, extraBoxes }
}

export function matchBoxesToOrder(items: readonly ReceiptItem[], boxes: readonly ReceiptBox[]): OrderReceipt {
  const { received, extraBoxes } = allocate(items, boxes)
  const extras = new Map<string, number>()
  for (const box of extraBoxes) extras.set(boxLabel(box), (extras.get(boxLabel(box)) ?? 0) + 1)
  const short = items
    .filter((i) => (received.get(i.id) ?? 0) < i.quantityOrdered)
    .map((i) => ({ itemId: i.id, artNumber: i.artNumber, sizeNumber: i.sizeNumber, ordered: i.quantityOrdered, got: received.get(i.id) ?? 0 }))
  return { received, short, extra: [...extras].map(([label, qty]) => ({ label, qty })) }
}

// ── Order check, per article (owner, 4 Dec 2026: "confusing to check if the article was in the order") ──
//
// One card per ordered article: a row per colour, a chip per size (got / ordered). A box that is not
// on the order but is of an ordered article sits in that article's card, marked:
//   size   — its colour is ordered, this size is not ("size change")
//   colour — no ordered line of the article takes this colour ("colour change")
//   more   — article, colour and size are ordered, but those lines are already full
// Boxes of an article that is not on the order at all are listed apart (notOrdered).
// Same allocation as matchBoxesToOrder: nothing here changes what is billed or received.

export type CheckItem = ReceiptItem & { colorNumber?: string | null }
export type ExtraKind = 'size' | 'colour' | 'more'

export interface CheckSize { size: string; ordered: number; got: number; extra: number; change: ExtraKind | null }
/** ordered = false: a colour that is not on the order (its name is the box's colour code). */
export interface CheckColour { colour: string; ordered: boolean; sizes: CheckSize[] }
export interface CheckArticle {
  key: string; artNumber: string; artCode: string | null
  ordered: number; got: number
  colours: CheckColour[]
  /** Boxes of this article that are not on the order, by kind. */
  changes: Record<ExtraKind, number>
}
export interface OrderCheck {
  articles: CheckArticle[]
  /** Articles not on the order at all (label: article colour size). */
  notOrdered: { articleCode: string; label: string; qty: number }[]
}

const artKey = (i: ReceiptItem) => `${i.artNumber.trim().toUpperCase()}|${code(i.artCode ?? '')}`
const colourName = (i: CheckItem) => (i.colorNumber ?? '').trim().toUpperCase()
const numeric = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })

/** Why a box is not on the order; null = no ordered line is of its article. */
function extraKind(items: readonly CheckItem[], box: ReceiptBox): { kind: ExtraKind; line: CheckItem } | null {
  const lines = items.filter((i) => sameArticle(i, box.articleCode))
  if (!lines.length) return null
  const exact = lines.find((i) => colourFits(i, box) && sizeOf(i.sizeNumber) === sizeOf(box.sizeLabel))
  if (exact) return { kind: 'more', line: exact }
  const colour = lines.find((i) => colourFits(i, box))
  return colour ? { kind: 'size', line: colour } : { kind: 'colour', line: lines[0] }
}

export function orderCheck(items: readonly CheckItem[], boxes: readonly ReceiptBox[]): OrderCheck {
  const { received, extraBoxes } = allocate(items, boxes)
  const articles = new Map<string, CheckArticle>()
  const rowFor = (a: CheckArticle, colour: string, ordered: boolean) => {
    let row = a.colours.find((c) => c.colour === colour && c.ordered === ordered)
    if (!row) { row = { colour, ordered, sizes: [] }; a.colours.push(row) }
    return row
  }
  const cellFor = (row: CheckColour, size: string) => {
    let cell = row.sizes.find((s) => s.size === size)
    if (!cell) { cell = { size, ordered: 0, got: 0, extra: 0, change: null }; row.sizes.push(cell) }
    return cell
  }
  for (const i of items) {
    const k = artKey(i)
    let a = articles.get(k)
    if (!a) { a = { key: k, artNumber: i.artNumber, artCode: i.artCode ?? null, ordered: 0, got: 0, colours: [], changes: { size: 0, colour: 0, more: 0 } }; articles.set(k, a) }
    const got = received.get(i.id) ?? 0
    a.ordered += i.quantityOrdered; a.got += got
    const cell = cellFor(rowFor(a, colourName(i), true), sizeOf(i.sizeNumber))
    cell.ordered += i.quantityOrdered; cell.got += got
  }
  const notOrdered = new Map<string, { articleCode: string; label: string; qty: number }>()
  for (const box of extraBoxes) {
    const why = extraKind(items, box)
    if (!why) {
      const label = boxLabel(box)
      const e = notOrdered.get(label) ?? { articleCode: box.articleCode, label, qty: 0 }
      e.qty += 1; notOrdered.set(label, e)
      continue
    }
    const a = articles.get(artKey(why.line))!
    a.changes[why.kind] += 1
    // A colour change gets its own row, named by the box's colour code.
    const row = why.kind === 'colour'
      ? rowFor(a, (box.colourCode ?? '').trim().toUpperCase() || '?', false)
      : rowFor(a, colourName(why.line), true)
    const cell = cellFor(row, sizeOf(box.sizeLabel))
    cell.extra += 1
    cell.change ??= why.kind
  }
  for (const a of articles.values()) for (const c of a.colours) c.sizes.sort((x, y) => numeric(x.size, y.size))
  return { articles: [...articles.values()], notOrdered: [...notOrdered.values()] }
}

/** What one more box means for the order: the line shown right after the scan. */
export type BoxVerdict =
  | { kind: 'ok'; colour: string; got: number; ordered: number }
  | { kind: 'more'; colour: string; ordered: number }
  | { kind: 'size'; colour: string; orderedSizes: string[] }
  | { kind: 'colour'; orderedColours: string[] }
  | { kind: 'notOrdered' }

export function checkBox(items: readonly CheckItem[], before: readonly ReceiptBox[], box: ReceiptBox): BoxVerdict {
  const { received } = allocate(items, before)
  // Got / ordered over every line of this article, colour and size (an order may repeat a line).
  const same = (i: CheckItem, l: CheckItem) => artKey(i) === artKey(l) && colourName(i) === colourName(l) && sizeOf(i.sizeNumber) === sizeOf(l.sizeNumber)
  const line = items.find((i) => fits(i, box) && (received.get(i.id) ?? 0) < i.quantityOrdered)
  if (line) {
    const all = items.filter((i) => same(i, line))
    return { kind: 'ok', colour: colourName(line), got: all.reduce((t, i) => t + (received.get(i.id) ?? 0), 0) + 1, ordered: all.reduce((t, i) => t + i.quantityOrdered, 0) }
  }
  const why = extraKind(items, box)
  if (!why) return { kind: 'notOrdered' }
  const article = items.filter((i) => artKey(i) === artKey(why.line))
  if (why.kind === 'more') return { kind: 'more', colour: colourName(why.line), ordered: article.filter((i) => same(i, why.line)).reduce((t, i) => t + i.quantityOrdered, 0) }
  if (why.kind === 'size') {
    const sizes = new Set(article.filter((i) => colourName(i) === colourName(why.line)).map((i) => sizeOf(i.sizeNumber)))
    return { kind: 'size', colour: colourName(why.line), orderedSizes: [...sizes].sort(numeric) }
  }
  return { kind: 'colour', orderedColours: [...new Set(article.map(colourName))] }
}

/** Is this article on the order at all (any colour, any size)? */
export function articleOnOrder(items: readonly ReceiptItem[], articleCode: string): boolean {
  return items.some((i) => sameArticle(i, articleCode))
}

/** The order-check card (CheckArticle.key) of a scanned article code; null when it is not on the order. */
export function checkKeyOf(items: readonly ReceiptItem[], articleCode: string): string | null {
  const line = items.find((i) => sameArticle(i, articleCode))
  return line ? artKey(line) : null
}
