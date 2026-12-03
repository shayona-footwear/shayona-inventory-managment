// A note per article on an order (owner, 3 Dec 2026): some parties want a specific MRP of an
// article ("MRP 499 only") or a mix of MRPs, and sometimes something else in words. The salesman
// sets it in New Order; the picker's screen, the printed pick list and the biller / admin order
// views show it. When the note asks for one MRP, billing warns on a box (or a hand-typed line) of
// another MRP for that article — a warning only, the box is still taken.
//
// Stored on the order row: orders."articleNotes" jsonb { "<ARTICLE NAME>": { mrp?, mix?, text? } }
// (migration 0025), keyed like order_items."artNumber" (upper case). Pure — screen and server.

import { articlesMatch } from '../billing-verification'

export interface ArticleNote {
  /** The party wants only this MRP. */
  mrp?: number
  /** The party wants a mix of MRPs. Never together with `mrp`. */
  mix?: true
  /** Anything else, in words. */
  text?: string
}
export type ArticleNotes = Record<string, ArticleNote>

export const NOTE_TEXT_MAX = 120
const MRP_MAX = 100000

export const noteKey = (artNumber: string) => artNumber.trim().toUpperCase()

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** One note, cleaned; null when nothing is left in it. MRP wins over Mix if both came. */
export function cleanNote(raw: unknown): ArticleNote | null {
  if (!isObj(raw)) return null
  const out: ArticleNote = {}
  const mrp = typeof raw.mrp === 'number' ? raw.mrp : typeof raw.mrp === 'string' ? Number(raw.mrp) : NaN
  if (Number.isFinite(mrp) && mrp > 0 && mrp <= MRP_MAX) out.mrp = Math.round(mrp * 100) / 100
  else if (raw.mix === true) out.mix = true
  const text = typeof raw.text === 'string' ? raw.text.replace(/\s+/g, ' ').trim().slice(0, NOTE_TEXT_MAX) : ''
  if (text) out.text = text
  return out.mrp != null || out.mix || out.text ? out : null
}

/**
 * Notes as saved: only articles that are on the order (when `artNumbers` is given), keys in upper
 * case, empty notes dropped. Anything that is not a note is ignored.
 */
export function cleanArticleNotes(raw: unknown, artNumbers?: Iterable<string>): ArticleNotes {
  if (!isObj(raw)) return {}
  const allowed = artNumbers ? new Set([...artNumbers].map(noteKey)) : null
  const out: ArticleNotes = {}
  for (const [k, v] of Object.entries(raw)) {
    const key = noteKey(k)
    if (!key || (allowed && !allowed.has(key))) continue
    const note = cleanNote(v)
    if (note) out[key] = note
  }
  return out
}

/** The note of an article on the order (any case). */
export function noteFor(notes: ArticleNotes | null | undefined, artNumber: string): ArticleNote | null {
  if (!notes) return null
  return notes[noteKey(artNumber)] ?? null
}

export const formatMrp = (mrp: number) => `₹${Number.isInteger(mrp) ? mrp : mrp.toFixed(2)}`

/** How the note reads everywhere: "MRP ₹499 only · new stock", "Mix", "new stock". */
export function noteLabel(note: ArticleNote | null | undefined): string {
  if (!note) return ''
  const head = note.mrp != null ? `MRP ${formatMrp(note.mrp)} only` : note.mix ? 'Mix' : ''
  return [head, note.text ?? ''].filter(Boolean).join(' · ')
}

const code = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')

/**
 * The order article a box's article code belongs to — same rule as filling order lines
 * (lib/billing/order-receipt.ts): a line with a saved article code needs that exact code,
 * otherwise the article name must match the box's code.
 */
export function orderArticleFor(items: readonly { artNumber: string; artCode?: string | null }[], articleCode: string): string | null {
  if (!articleCode) return null
  const hit = items.find((i) => (i.artCode ? code(i.artCode) === code(articleCode) : articlesMatch(i.artNumber.toUpperCase(), articleCode.toUpperCase())))
  return hit ? hit.artNumber : null
}

/**
 * Warning text when the order's note for this article asks for one MRP and the box (or typed line)
 * has another; null when fine or there is no such note. `articleCode` is the box's code (or the
 * typed article); `mrp` 0 / unknown → no warning.
 */
export function mrpWarning(
  notes: ArticleNotes | null | undefined,
  items: readonly { artNumber: string; artCode?: string | null }[],
  articleCode: string,
  mrp: number | null | undefined,
): string | null {
  if (!notes || !mrp || !(mrp > 0)) return null
  const art = noteFor(notes, articleCode) ? articleCode : orderArticleFor(items, articleCode)
  const note = art ? noteFor(notes, art) : null
  if (!note || note.mrp == null) return null
  if (Math.round(note.mrp * 100) === Math.round(mrp * 100)) return null
  return `${noteKey(art!)}: party wants MRP ${formatMrp(note.mrp)} only — this is ${formatMrp(mrp)}.`
}
