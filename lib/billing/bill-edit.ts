// Edit a billed bill by scanning (owner, 24 Nov 2026). Pure: the server applies it when saving and the
// Edit bill screen uses it to show the new lines and total while the biller scans.
//
// A box changes the bill line with the same MRP and the same article: the line's name exactly, else
// the name the order used for that code (articlesMatch: "SF0204G" on the box is "SFG-204" on the bill).
// A box with no line gets a new line under its own code, the way Direct bills name their lines.

import { normalizeArticleValue } from '@/lib/article-utils'
import { articlesMatch } from '@/lib/billing-verification'

export interface EditLine {
  artNumber: string; mrp: number; qty: number; hsn?: string | null
  /** The row's own discount % (item-wise, owner 2 Dec 2026); absent = the bill's line discount. Kept through an edit. */
  disc?: number | null
}
export interface EditBox { dedupeKey: string; articleCode: string; mrp: number | null }

const sameMrp = (a: number, b: number) => Math.abs(a - b) < 0.005

function findLine(lines: EditLine[], box: EditBox, needQty: boolean): EditLine | undefined {
  const mrp = box.mrp ?? 0
  const ok = (l: EditLine) => sameMrp(l.mrp, mrp) && (!needQty || l.qty > 0)
  return lines.find((l) => ok(l) && normalizeArticleValue(l.artNumber) === box.articleCode)
    ?? lines.find((l) => ok(l) && articlesMatch(l.artNumber, box.articleCode))
}

/**
 * The bill lines after taking `removed` boxes off and putting `added` boxes on. Lines that reach 0 are
 * dropped. Throws when a removed box has no line left to come off (the bill would be wrong).
 */
export function applyBoxChanges(lines: EditLine[], added: EditBox[], removed: EditBox[]): EditLine[] {
  const out = lines.map((l) => ({ ...l }))
  for (const b of removed) {
    const l = findLine(out, b, true)
    if (!l) throw new Error(`No line on this bill for ${b.articleCode} at MRP ${b.mrp ?? 0} to take the box off.`)
    l.qty--
  }
  for (const b of added) {
    const l = findLine(out, b, false)
    if (l) l.qty++
    else out.push({ artNumber: b.articleCode, mrp: b.mrp ?? 0, qty: 1, hsn: null })
  }
  return out.filter((l) => l.qty > 0)
}

// ── Admin edit on the Direct Billing screen (owner, 1 Dec 2026) ──────────────────

/**
 * What is on the bill that no box accounts for: pairs added by hand. Each box comes off the line it
 * belongs to (same rule as above); a box with no line left is ignored, never an error.
 */
export function handRemainder(lines: EditLine[], boxes: EditBox[]): EditLine[] {
  const out = lines.map((l) => ({ ...l }))
  for (const b of boxes) {
    const l = findLine(out, b, true)
    if (l) l.qty--
  }
  return out.filter((l) => l.qty > 0)
}

/**
 * The bill lines after an admin edit: the old lines' names (and HSN) are kept as templates, the pairs
 * added by hand go on the line with the same name and MRP, then every box on the bill goes on its line
 * (a box with no line gets one under its own code). Lines left at 0 are dropped.
 */
export function rebuildBillLines(templates: EditLine[], hand: { artNumber: string; mrp: number; qty: number }[], boxes: EditBox[]): EditLine[] {
  const out: EditLine[] = templates.map((l) => ({ artNumber: l.artNumber, mrp: l.mrp, qty: 0, hsn: l.hsn ?? null }))
  for (const h of hand) {
    if (!(h.qty > 0)) continue
    const name = normalizeArticleValue(h.artNumber)
    const l = out.find((x) => sameMrp(x.mrp, h.mrp) && normalizeArticleValue(x.artNumber) === name)
    if (l) l.qty += h.qty
    else out.push({ artNumber: h.artNumber, mrp: h.mrp, qty: h.qty, hsn: null })
  }
  for (const b of boxes) {
    const l = findLine(out, b, false)
    if (l) l.qty++
    else out.push({ artNumber: b.articleCode, mrp: b.mrp ?? 0, qty: 1, hsn: null })
  }
  return out.filter((l) => l.qty > 0)
}

/**
 * Money already set against the old bill, set against the edited bill again: oldest first, up to the
 * new total; what does not fit stays as advance. Input in the order to use (oldest first).
 */
export function reattachAmounts(credits: { id: number; amountPaise: number }[], newTotalPaise: number): { id: number; amountPaise: number }[] {
  let left = Math.max(0, newTotalPaise)
  const out: { id: number; amountPaise: number }[] = []
  for (const c of credits) {
    if (left <= 0) break
    const take = Math.min(c.amountPaise, left)
    if (take > 0) { out.push({ id: c.id, amountPaise: take }); left -= take }
  }
  return out
}
