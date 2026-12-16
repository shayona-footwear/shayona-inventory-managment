// Printed orders (pick lists), compact (owner, 24 Nov 2026: "as space saving as possible").
//
// Layout of one order: name + Hindi name, the address below it (when known), one line per colour with
// the article named once and a tick box, then pairs · order no. · date, salesman, picked-by (order no.
// and date moved down to the total on 27 Nov 2026 — a line less per order). No box around
// orders — a rule above each. Arial 11.5 px (10 px until 27 Nov 2026), 5 mm margins. Columns: as many as fit at ≥ 90 mm
// (A5 portrait 1, A5 landscape 2, A4 portrait 2, A4 landscape 3); each line has a box to write in.
//
// Placing orders on the pages (second version, same day — measured on mixed order lengths):
//   the print window draws every order once at the column width, MEASURES its header, lines and
//   footer, then places them itself: longest orders first, each into the first column with room
//   ("first fit decreasing"); an order taller than a column continues in the next column under a
//   short "contd." header. Plain CSS columns (the first version) kept orders in sequence and lost
//   up to a page on busy days (60 orders: A5 7 → 6 pages, A4 landscape 4 → 3); this reaches the
//   minimum or one column more in every test. The same measuring + placing, run for all four paper
//   choices, tells the screen how many pages each needs BEFORE printing (estimatePickListPages).

import { noteFor, noteLabel, type ArticleNotes } from './article-notes'
import { orderTitle } from '../billing/bill-file-name'

export interface PickLine {
  artNumber: string; colorNumber: string | null; sizeNumber: string | null; quantityOrdered: number
  /** Colour code from the article master (BKOL); printed instead of the name when the preview is set to Code. */
  colourCode?: string | null
}
export interface PickOrder {
  orderNumber: string
  shopkeeperName: string
  hindiName?: string
  address?: string
  orderedAt: Date | string
  salesman?: string | null
  items: PickLine[]
  /** Master → Sets: a colour line that is exactly a set (or 2×, 3× it) prints as "6x10 - 1". */
  sets?: PrintSet[]
  /** Per-article notes (owner, 3 Dec 2026): printed on a line of their own under the article's colours. */
  notes?: ArticleNotes
}
export interface PrintSet { name: string; quantities: Record<string, number> }
export type PageSize = 'A4' | 'A5'
export type Orientation = 'portrait' | 'landscape'

const PAGE_MM: Record<PageSize, { w: number; h: number }> = { A4: { w: 210, h: 297 }, A5: { w: 148, h: 210 } }
export const MARGIN_MM = 5
// 62 mm until 27 Nov 2026; the writing box per line needs ~90 mm (A5 upright 1 column, A5 sideways
// and A4 upright 2, A4 sideways 3).
export const MIN_COLUMN_MM = 90
const GAP_MM = 4
export const FORMATS: ReadonlyArray<{ pageSize: PageSize; orientation: Orientation }> = [
  { pageSize: 'A4', orientation: 'portrait' }, { pageSize: 'A4', orientation: 'landscape' },
  { pageSize: 'A5', orientation: 'portrait' }, { pageSize: 'A5', orientation: 'landscape' },
]

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

/** Columns per page: as many as fit at MIN_COLUMN_MM each. */
export function columnsFor(pageSize: PageSize, orientation: Orientation): number {
  return geometry(pageSize, orientation).columns
}

/**
 * The @page rule. A5 is printed at the TOP of an A4 sheet (owner, 3 Dec 2026: on A4 paper the A5 page
 * came out in the middle): the paper is A4 and the margins leave exactly the A5 printable area at the
 * top, centred left to right — so the layout inside (columns, heights) is unchanged.
 */
export function pageRule(pageSize: PageSize, orientation: Orientation): string {
  if (pageSize === 'A4') return `size: A4 ${orientation}; margin: ${MARGIN_MM}mm;`
  const a5 = geometry('A5', orientation)
  const side = (210 - a5.pageW) / 2 + MARGIN_MM
  const bottom = 297 - a5.pageH + MARGIN_MM
  return `size: A4 portrait; margin: ${MARGIN_MM}mm ${side}mm ${bottom}mm ${side}mm;`
}

/** Page content size, columns, column width and height (mm). */
export function geometry(pageSize: PageSize, orientation: Orientation) {
  const p = PAGE_MM[pageSize]
  const pageW = orientation === 'landscape' ? p.h : p.w
  const pageH = orientation === 'landscape' ? p.w : p.h
  const contentW = pageW - MARGIN_MM * 2
  // 1 mm spare so rounding never pushes the last line onto a blank page.
  const columnH = pageH - MARGIN_MM * 2 - 1
  const columns = Math.max(1, Math.floor((contentW + GAP_MM) / (MIN_COLUMN_MM + GAP_MM)))
  const columnW = (contentW - GAP_MM * (columns - 1)) / columns
  return { pageW, pageH, contentW, columnH, columns, columnW }
}

const sizeOrder = (a: string, b: string) => Number(a) - Number(b) || a.localeCompare(b)

/**
 * Print only (owner, 27 Nov 2026): a colour line whose sizes are exactly a set from Master → Sets,
 * or a whole multiple of it, is printed as "<set> - <how many>" (6/1 7/1 8/2 9/1 10/1 → "6x10 - 1").
 * Same sizes, every size the same multiple; nothing extra. When two sets fit, the bigger set wins
 * (fewer of them). The order itself keeps the sizes; only the paper is shorter.
 */
export function setLabel(sizes: Map<string, number>, sets: readonly PrintSet[] | undefined): string | null {
  if (!sets?.length || sizes.size === 0) return null
  let best: { name: string; k: number; pairs: number } | null = null
  for (const set of sets) {
    const want = Object.entries(set.quantities).map(([sz, q]) => [sz.trim(), Number(q)] as const).filter(([, q]) => q > 0)
    if (want.length === 0 || want.length !== sizes.size) continue
    let k = 0
    let ok = true
    for (const [sz, q] of want) {
      const have = sizes.get(sz)
      if (!have || have % q !== 0) { ok = false; break }
      const m = have / q
      if (k === 0) k = m
      else if (m !== k) { ok = false; break }
    }
    if (!ok || k < 1) continue
    const pairs = want.reduce((t, [, q]) => t + q, 0)
    if (!best || pairs > best.pairs) best = { name: set.name, k, pairs }
  }
  return best ? `${best.name} - ${best.k}` : null
}

/**
 * How a colour is printed (owner, 1 Dec 2026: a Name / Code toggle in the preview, never both).
 * 'code' prints the master's colour code; a colour without one ("code pending") prints its name.
 */
export type ColourMode = 'name' | 'code'

/** One order as HTML (head = .h + .m, one <tr> per colour, foot = .f). */
function orderBlock(o: PickOrder, i: number, mode: ColourMode = 'name'): string {
  const arts = new Map<string, Map<string, Map<string, number>>>()
  const codes = new Map<string, string>() // "art|colour" → code
  if (mode === 'code') for (const it of o.items) {
    const cc = it.colourCode?.trim()
    if (cc && !codes.has(`${it.artNumber}|${it.colorNumber ?? ''}`)) codes.set(`${it.artNumber}|${it.colorNumber ?? ''}`, cc)
  }
  for (const it of o.items) {
    const colours = arts.get(it.artNumber) ?? new Map<string, Map<string, number>>()
    const sizes = colours.get(it.colorNumber ?? '') ?? new Map<string, number>()
    const sz = (it.sizeNumber ?? '?').trim()
    sizes.set(sz, (sizes.get(sz) ?? 0) + it.quantityOrdered)
    colours.set(it.colorNumber ?? '', sizes)
    arts.set(it.artNumber, colours)
  }
  const total = o.items.reduce((s, x) => s + x.quantityOrdered, 0)
  const when = new Date(o.orderedAt)
  const date = `${String(when.getDate()).padStart(2, '0')}/${String(when.getMonth() + 1).padStart(2, '0')} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`
  let rows = ''
  let n = 0 // line numbers 1, 2, 3 … through the whole order (owner, 24 Nov 2026); they carry on after "contd."
  for (const [art, colours] of arts) {
    let first = true
    for (const [colour, sizes] of colours) {
      const set = setLabel(sizes, o.sets)
      const s = set ? esc(set) : [...sizes].sort(([a], [b]) => sizeOrder(a, b)).map(([sz, q]) => `${esc(sz)}/${q}`).join(' ')
      rows += `<tr><td class="n">${++n}</td><td class="a">${first ? esc(art) : ''}</td><td class="c">${esc(codes.get(`${art}|${colour}`) ?? (colour || '—'))}</td><td class="s">${s}</td><td class="w"></td><td class="t"></td></tr>`
      first = false
    }
    // The article's note ("MRP ₹499 only", "Mix", words): no tick box, it is not a line to pick.
    const note = noteLabel(noteFor(o.notes, art))
    if (note) rows += `<tr class="x"><td class="n"></td><td colspan="5">Note: ${esc(note)}</td></tr>`
  }
  return `<section class="o" data-i="${i}" data-name="${esc(o.shopkeeperName)}" data-no="${esc(o.orderNumber)}">
<div class="h"><b>${esc(o.shopkeeperName)}</b>${o.hindiName && o.hindiName !== o.shopkeeperName ? `<span class="hi">${esc(o.hindiName)}</span>` : ''}</div>
${o.address ? `<div class="m">${esc(o.address)}</div>` : ''}
<table>${rows}</table>
<div class="f"><span><b>${total} pairs</b> · ${esc(o.orderNumber)} · ${date}</span><span>SM: ${esc(o.salesman || '—')}</span><span>Picked: ____</span></div>
</section>`
}

// Text about 15 % bigger than the first version (owner, 27 Nov 2026: "slightly increase the size").
// Pickers pick from the paper: they tick each line and write the pairs and MRP beside it ("4-290").
// So every line has an empty writing box (td.w, a fifth of the column, at least 18 mm) before the tick, and rows are ~6 mm tall —
// room for handwriting without running into the next line.
const STYLE = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { background: #fff; color: #000; }
  body { font: 11.5px/1.25 Arial, Helvetica, sans-serif; }
  .o { border-top: 1.2px solid #000; padding: 2px 0 4px; }
  .h { display: flex; justify-content: space-between; gap: 6px; font-size: 12.5px; line-height: 1.2; }
  .h b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hi { font-family: 'Noto Sans Devanagari', Mangal, Arial, sans-serif; font-size: 12px; white-space: nowrap; }
  .k .h .km { font-size: 9.5px; color: #333; white-space: nowrap; }
  .m { font-size: 9.5px; color: #333; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-bottom: 1px; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 4px 3px 4px 0; vertical-align: top; }
  td.n { width: 1%; padding-right: 2px; text-align: right; color: #555; font-size: 9.5px; font-variant-numeric: tabular-nums; }
  td.a { font-weight: bold; white-space: nowrap; width: 1%; }
  td.c { white-space: nowrap; width: 1%; }
  td.s { font-weight: bold; font-variant-numeric: tabular-nums; }
  td.w { width: 20%; min-width: 18mm; padding: 0; border-left: 0.6px solid #999; border-right: 0.6px solid #999; }
  td.t { width: 15px; padding: 0 0 0 4px; vertical-align: middle; }
  td.t::after { content: ''; display: block; width: 10px; height: 10px; border: 1px solid #000; }
  tr + tr td { border-top: 0.5px dotted #999; }
  tr.x td { padding: 1px 3px 3px 0; font-weight: bold; font-style: italic; border-top: 0; }
  tr + tr td.w { border-top: 0.6px solid #999; }
  .f { display: flex; justify-content: space-between; gap: 6px; font-size: 10.5px; border-top: 0.5px solid #888; margin-top: 1px; padding-top: 1px; }
  .f b { font-size: 11.5px; }
`
const FONT_LINK = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;700&display=swap"/>'

export interface MeasuredBlock { head: number; rows: number[]; foot: number; contdHead: number }
export interface Piece { i: number; from: number; to: number; first: boolean; last: boolean }

/**
 * Place measured orders into columns of height H (mm): longest first, each into the first column with
 * room; an order taller than a column is split by its lines into fresh columns (a "contd." header on
 * the later parts). Returns the columns in order (page = column index ÷ columns per page).
 * Self-contained on purpose (plain loops, no outside names): its source is also run in the print window.
 */
export function packColumns(blocks: MeasuredBlock[], H: number): Piece[][] {
  const cols: { free: number; items: Piece[] }[] = []
  const order: number[] = []
  const totals: number[] = []
  for (let i = 0; i < blocks.length; i++) {
    let t = blocks[i].head + blocks[i].foot
    for (let r = 0; r < blocks[i].rows.length; r++) t += blocks[i].rows[r]
    totals.push(t)
    order.push(i)
  }
  order.sort(function (a, b) { return totals[b] - totals[a] || a - b })
  for (let k = 0; k < order.length; k++) {
    const b = order[k], blk = blocks[b]
    if (totals[b] <= H) {
      let placed = false
      for (let c = 0; c < cols.length; c++) {
        if (cols[c].free >= totals[b]) { cols[c].free -= totals[b]; cols[c].items.push({ i: b, from: 0, to: blk.rows.length, first: true, last: true }); placed = true; break }
      }
      if (!placed) cols.push({ free: H - totals[b], items: [{ i: b, from: 0, to: blk.rows.length, first: true, last: true }] })
      continue
    }
    // Taller than a column: split by lines, each part in a fresh column.
    let from = 0, used = blk.head, first = true
    for (let r2 = 0; r2 < blk.rows.length; r2++) {
      const isLast = r2 === blk.rows.length - 1
      const need = blk.rows[r2] + (isLast ? blk.foot : 0)
      if (used + need > H && r2 > from) {
        cols.push({ free: 0, items: [{ i: b, from: from, to: r2, first: first, last: false }] })
        from = r2; used = blk.contdHead; first = false
      }
      used += blk.rows[r2]
    }
    used += blk.foot
    cols.push({ free: Math.max(0, H - used), items: [{ i: b, from: from, to: blk.rows.length, first: first, last: true }] })
  }
  const out: Piece[][] = []
  for (let q = 0; q < cols.length; q++) out.push(cols[q].items)
  return out
}

/**
 * Measure the order blocks inside `root` (mm). Self-contained (its source also runs in the print
 * window). `sample` is a "contd." block used to measure that shorter header.
 */
export function measureBlocks(root: ParentNode, sample: Element): MeasuredBlock[] {
  const PX = 25.4 / 96
  const sr = sample.getBoundingClientRect(), st = sample.querySelector('table')!.getBoundingClientRect()
  const contdHead = (st.top - sr.top) * PX
  const secs = root.querySelectorAll('section.o:not(.k)')
  const out: MeasuredBlock[] = []
  for (let i = 0; i < secs.length; i++) {
    const s = secs[i].getBoundingClientRect(), tb = secs[i].querySelector('table')!.getBoundingClientRect()
    const trs = secs[i].querySelectorAll('tr'), rows: number[] = []
    for (let r = 0; r < trs.length; r++) rows.push(trs[r].getBoundingClientRect().height * PX)
    out.push({ head: (tb.top - s.top) * PX, rows: rows, foot: (s.bottom - tb.bottom) * PX, contdHead: contdHead })
  }
  return out
}

const sampleContd = (w: number) =>
  `<section class="o k" id="kc" style="width:${w}mm"><div class="h"><b>SAMPLE</b><span class="km">ORD-1 · contd.</span></div><table><tr><td class="a">X</td></tr></table></section>`

/** The whole print window: draws, measures, places, then prints itself. */
/** The order print's title and PDF name: party name and order no., like the bills. */
export function printTitle(orders: Pick<PickOrder, 'orderNumber' | 'shopkeeperName'>[]): string {
  return orderTitle(orders.map((o) => ({ no: o.orderNumber, party: o.shopkeeperName })))
}

export function pickListHtml(orders: PickOrder[], pageSize: PageSize, orientation: Orientation, opts: { autoPrint?: boolean; colour?: ColourMode } = {}): string {
  const g = geometry(pageSize, orientation)
  // "Om Shoes - Order ORD-12" (owner, 15 Dec 2026): Save as PDF names the file from the title.
  const title = printTitle(orders)
  const script = `
(function () {
  var pack = ${packColumns.toString()};
  var measure = ${measureBlocks.toString()};
  function layout() {
    var src = document.getElementById('src'), sample = document.getElementById('kc');
    var secs = src.querySelectorAll('section.o');
    var cols = pack(measure(src, sample), ${g.columnH});
    var out = document.getElementById('out');
    var page = null;
    for (var c = 0; c < cols.length; c++) {
      if (c % ${g.columns} === 0) { page = document.createElement('div'); page.className = 'page'; out.appendChild(page); }
      var col = document.createElement('div'); col.className = 'col'; page.appendChild(col);
      for (var p = 0; p < cols[c].length; p++) {
        var it = cols[c][p], node = secs[it.i].cloneNode(true);
        var trs = node.querySelectorAll('tr');
        for (var r = trs.length - 1; r >= 0; r--) if (r < it.from || r >= it.to) trs[r].parentNode.removeChild(trs[r]);
        if (!it.last) node.removeChild(node.querySelector('.f'));
        if (!it.first) {
          node.className += ' k';
          var m = node.querySelector('.m'); if (m) node.removeChild(m);
          var h = node.querySelector('.h'); var hi = h.querySelector('.hi'); if (hi) h.removeChild(hi);
          var km = document.createElement('span'); km.className = 'km'; km.textContent = node.getAttribute('data-no') + ' · contd.'; h.appendChild(km);
        }
        col.appendChild(node);
      }
    }
    src.parentNode.removeChild(src); sample.parentNode.removeChild(sample);
    var pages = Math.ceil(cols.length / ${g.columns});
    fit(); window.addEventListener('resize', fit);
    // In the preview frame: tell the screen the pages are placed (Print is enabled then).
    if (window.parent !== window) window.parent.postMessage({ pickList: 'ready', pages: pages }, '*');
    ${opts.autoPrint === false ? '' : 'window.print();'}
  }
  // Screen only: shrink the sheets to the window width (phones). Print is never zoomed.
  function fit() {
    var out = document.getElementById('out'); if (!out || !out.firstChild) return;
    var w = out.firstChild.offsetWidth + 24;
    document.documentElement.style.setProperty('--fit', String(Math.min(1, window.innerWidth / w)));
  }
  var done = false; function go() { if (!done) { done = true; layout(); } }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(go);
  setTimeout(go, 2500);
})();`
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"/><title>${esc(title)}</title>
${FONT_LINK}
<style>
  @page { ${pageRule(pageSize, orientation)} }
  ${STYLE}
  #src { position: absolute; left: -10000px; top: 0; width: ${g.columnW}mm; }
  .page { display: flex; gap: ${GAP_MM}mm; width: ${g.contentW}mm; height: ${g.columnH}mm; overflow: hidden; break-after: page; }
  .page:last-child { break-after: auto; }
  .col { width: ${g.columnW}mm; flex: none; }
  @media screen {
    html, body { background: #d4d4d4; }
    #out { zoom: var(--fit, 1); padding: 12px 0; }
    .page { box-sizing: content-box; width: ${g.contentW}mm; height: ${g.pageH - MARGIN_MM * 2}mm; padding: ${MARGIN_MM}mm; margin: 0 auto 12px; background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.25); }
  }
</style></head><body>
<div id="src">${orders.map((o, i) => orderBlock(o, i, opts.colour)).join('\n')}</div>
${sampleContd(g.columnW)}
<div id="out"></div>
<script>${script}</script>
</body></html>`
}

export interface FormatEstimate { pageSize: PageSize; orientation: Orientation; pages: number; columns: number; a4Sheets: number }

/**
 * Before printing (browser only): pages each paper choice needs, by drawing the orders off-screen at
 * every column width and placing them as the print does. Best = least paper (an A5 page is half an
 * A4 sheet), then fewer pages. One hidden frame; no network or database.
 */
export async function estimatePickListPages(orders: PickOrder[], colour: ColourMode = 'name'): Promise<FormatEstimate[]> {
  if (!orders.length) return []
  const geos = FORMATS.map((f) => ({ ...f, g: geometry(f.pageSize, f.orientation) }))
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1600px;height:1200px;border:0;visibility:hidden'
  frame.srcdoc = `<!DOCTYPE html><html><head><meta charset="UTF-8"/>${FONT_LINK}<style>${STYLE} .w{position:absolute;left:0;top:0}</style></head><body>${
    geos.map((x, n) => `<div class="w" id="w${n}" style="width:${x.g.columnW}mm">${orders.map((o, i) => orderBlock(o, i, colour)).join('')}${sampleContd(x.g.columnW).replace('id="kc"', `id="kc${n}"`)}</div>`).join('')
  }</body></html>`
  document.body.appendChild(frame)
  try {
    await new Promise<void>((resolve) => { frame.onload = () => resolve() })
    const doc = frame.contentDocument!
    await Promise.race([doc.fonts?.ready, new Promise((r) => setTimeout(r, 2000))])
    return geos.map((x, n) => {
      const cols = packColumns(measureBlocks(doc.getElementById(`w${n}`)!, doc.getElementById(`kc${n}`)!), x.g.columnH).length
      const pages = Math.ceil(cols / x.g.columns)
      return { pageSize: x.pageSize, orientation: x.orientation, pages, columns: cols, a4Sheets: x.pageSize === 'A5' ? pages / 2 : pages }
    }).sort((a, b) => a.a4Sheets - b.a4Sheets || a.pages - b.pages)
  } finally {
    frame.remove()
  }
}
