/**
 * Box label text → field guesses (Warehouse Scanner → Scan from a photo, when the photo has no
 * readable QR). The text comes from on-phone OCR (components/scanner/label-ocr.ts), so letters and
 * digits are often swapped (O/0, I/1, S/5, B/8 …). Nothing here is trusted: the guesses only fill
 * the "Type a box by hand" form, and a person checks them before saving.
 *
 * Article codes are confirmed against the master on the server by their "shape" (labelSkeleton),
 * so PUG1958 or SFO2O4G still find PUG195G / SF0204G.
 *
 * Dependency-free: runs in the browser, on the server and in tests.
 */

export interface LabelGuess {
  /** Possible article codes, most likely first (upper case, no spaces). Confirmed on the server. */
  articleCandidates: string[]
  /** Possible 4-letter colour codes, most likely first. */
  colourCandidates: string[]
  size: string | null
  mrp: number | null
  mfgMonth: number | null
  mfgYear: number | null
  /** True when the small printed box code (A1…) was found; it only fills what the big print did not give. */
  fromCode: boolean
}

// Characters OCR mixes up, mapped to one representative. Used the same way in SQL
// (app/actions/label-match.ts), so keep the two strings in step.
export const SKELETON_FROM = 'OQDILZSGB'
export const SKELETON_TO = '000112568'

/** One shape for a code and all its likely misreadings ("SFO2O4G" and "SF0204G" → "5F02046"). */
export function labelSkeleton(code: string): string {
  let out = ''
  for (const ch of code.toUpperCase()) {
    const i = SKELETON_FROM.indexOf(ch)
    out += i >= 0 ? SKELETON_TO[i] : ch
  }
  return out
}

const LETTER_FIX: Record<string, string> = { '0': 'O', '1': 'I', '2': 'Z', '5': 'S', '6': 'G', '8': 'B' }
const DIGIT_FIX: Record<string, string> = { O: '0', Q: '0', D: '0', I: '1', L: '1', '|': '1', Z: '2', S: '5', G: '6', B: '8', T: '7' }
const toDigits = (s: string) => s.toUpperCase().split('').map((c) => DIGIT_FIX[c] ?? c).join('')
const toLetters = (s: string) => s.toUpperCase().split('').map((c) => LETTER_FIX[c] ?? c).join('')

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
/** Words printed on labels that look like codes but never are. */
const NOT_CODES = new Set(['RELAXO', 'FLITE', 'SPARX', 'BAHAMAS', 'FOOTWEAR', 'FOOTWEARS', 'LIMITED', 'INCLUSIVE', 'INCLUDING', 'TAXES', 'MARKETED', 'MANUFACTURED', 'CUSTOMER', 'CARE', 'QUANTITY', 'COLOUR', 'COLOR', 'ARTICLE', 'MONTH', 'YEAR', 'PAIR', 'GENTS', 'LADIES', 'SIZE', 'NET', 'QTY'])

function year4(y: string): number | null {
  const n = Number.parseInt(toDigits(y), 10)
  if (!Number.isFinite(n)) return null
  const full = n < 100 ? 2000 + n : n
  return full >= 2010 && full <= 2099 ? full : null
}
function month(m: string): number | null {
  const n = Number.parseInt(toDigits(m), 10)
  return n >= 1 && n <= 12 ? n : null
}
function sizeOf(s: string): string | null {
  const n = Number.parseInt(toDigits(s), 10)
  return Number.isFinite(n) && n >= 1 && n <= 13 ? String(n) : null
}
function mrpOf(s: string): number | null {
  const t = toDigits(s).replace(/,/g, '')
  const m = t.match(/^(\d{2,5})(?:[.,](\d{1,2}))?$/)
  if (!m) return null
  const v = Number(`${m[1]}.${m[2] ?? '0'}`)
  return v >= 20 && v <= 20000 ? v : null
}
const push = (list: string[], v: string | null | undefined) => { if (v && !list.includes(v)) list.push(v) }

/** The full box code printed under some QRs: A1PUG195G-BKBK0010-0726R10MA0-479.50-…  (small print: OCR often reads "A1" as "AL"). */
function fromPrintedCode(compact: string): Omit<LabelGuess, 'fromCode'> | null {
  const m = compact.match(/A[1IL|]([A-Z0-9]{5,8})-([A-Z0-9]{4})([0-9OQDILZSGB]{4})(?:-([0-9OQDILZSGB]{2})([0-9OQDILZSGB]{2})R[0-9A-Z]*)?(?:-([0-9OQDILZSGB]{2,5}[.,][0-9OQDILZSGB]{2}))?/)
  if (!m) return null
  return {
    articleCandidates: [m[1]],
    colourCandidates: [toLetters(m[2])],
    size: sizeOf(m[3]),
    mrp: m[6] ? mrpOf(m[6]) : null,
    mfgMonth: m[4] ? month(m[4]) : null,
    mfgYear: m[5] ? year4(m[5]) : null,
  }
}

/** Words that start with a printed field name are that field, not an article ("SIZE8", "QTY1PAIR"). */
const FIELD_WORD = /^(?:SIZE|QTY|MFD|MFG|MRP|NO|ART|COL|UK|RS|PAIR|INCL|NET)/

/** The price after "MRP" / "₹" / "Rs": a number with paise first ("479.50", "479. 50"), else a whole number. ₹ is often read as Z, F or 2. */
function findMrp(flat: string): number | null {
  const at = flat.search(/M\s?\.?\s?R\s?\.?\s?P|₹|\bRS\b/)
  if (at < 0) return null
  const after = flat.slice(at, at + 40).replace(/^(?:M\s?\.?\s?R\s?\.?\s?P\.?|₹|RS\.?)\s*(?:RS\.?|₹|[ZF?%]\s)?\s*[:.-]?\s*/, '')
  const dec = after.match(/(?:^|[^0-9])(\d{2,5})\s?[.,]\s?(\d{2})(?!\d)/)
  if (dec) return mrpOf(`${dec[1]}.${dec[2]}`)
  const whole = after.match(/(?:^|[^0-9])(\d{2,5})(?![0-9.,])/)
  return whole ? mrpOf(whole[1]) : null
}

/**
 * Reads what it can from OCR text. Big printed fields (ART NO, SIZE, MRP …) win over the small
 * printed box code, which is read worse (8 → S, 1 → L); the code only fills what is missing.
 */
export function parseLabelText(text: string): LabelGuess {
  const upper = (text ?? '').toUpperCase().replace(/[“”"'`]/g, '')
  const flat = upper.replace(/\s+/g, ' ')
  const coded = fromPrintedCode(upper.replace(/\s+/g, ''))
  const guess: LabelGuess = { articleCandidates: [], colourCandidates: [], size: null, mrp: null, mfgMonth: null, mfgYear: null, fromCode: Boolean(coded) }

  // Labelled fields: "ART NO: PUG 195G", "COLOUR: BKBK", "SIZE: 8", "MRP ₹ 479.50", "MFD 07/2026".
  const art = flat.match(/\bART(?:ICLE)?\.?\s*(?:NO|CODE)?\.?\s*[:.-]?\s*([A-Z0-9]{2,5})\s?([A-Z0-9]{2,5})?/)
  if (art) {
    push(guess.articleCandidates, art[1] + (art[2] ?? ''))
    push(guess.articleCandidates, art[1])
  }
  if (coded) push(guess.articleCandidates, coded.articleCandidates[0])
  const col = flat.match(/\bCOL(?:OU?R)?\.?\s*(?:CODE)?\s*[:.-]?\s*([A-Z0-9]{4})\b/)
  if (col) push(guess.colourCandidates, toLetters(col[1]))
  if (coded) push(guess.colourCandidates, coded.colourCandidates[0])
  // Only a number right after "SIZE" / "UK". On the owner's 12 real labels (10 Dec 2026) OCR never read
  // the big size digit right, and a looser rule took stray digits ("SIZE IRISH 1 CREAM" → 1): a blank
  // size the person types beats a wrong one. "26.20 cm" is never taken (a number followed by "." or ",").
  const size = flat.match(/\b(?:S?[I1|]ZE|UK)\b\s?(?:NO)?\.?\s?[:.-]?\s?([0-9]{1,2})(?![0-9.,])/)
  guess.size = (size ? sizeOf(size[1]) : null) ?? coded?.size ?? null
  guess.mrp = findMrp(flat) ?? coded?.mrp ?? null
  const mfg = flat.match(/\b(?:MFG|MFD|MANUFACTURED|MANUFACTURE|PKD|PACKED|MONTH)[A-Z .&/]*?[:-]?\s*([A-Z]{3}|[0-9OI]{1,2})\s*[/. -]\s*([0-9OIZS]{2,4})\b/)
  if (mfg) {
    const mi = MONTHS.indexOf(mfg[1].slice(0, 3))
    const m = mi >= 0 ? mi + 1 : month(mfg[1]), y = year4(mfg[2])
    if (m != null && y != null) { guess.mfgMonth = m; guess.mfgYear = y }
  }
  // "Month/Year of Mfg. 10/2026": the only MM/YYYY on a Relaxo label.
  const mmyyyy = guess.mfgMonth == null ? flat.match(/(?:^|[^0-9])([01]?[0-9])\s?\/\s?(20[1-3][0-9])(?![0-9])/) : null
  if (mmyyyy && month(mmyyyy[1]) != null) { guess.mfgMonth = month(mmyyyy[1]); guess.mfgYear = year4(mmyyyy[2]) }
  if (guess.mfgMonth == null && coded?.mfgMonth && coded.mfgYear) { guess.mfgMonth = coded.mfgMonth; guess.mfgYear = coded.mfgYear }

  // Any code-shaped word (letters and digits, 5–9 long) may be the article: the server decides.
  const words = flat.split(/[^A-Z0-9]+/).filter(Boolean)
  const codeLike = (w: string) => w.length >= 5 && w.length <= 9 && /[A-Z]/.test(w) && /[0-9]/.test(w) && !NOT_CODES.has(w) && !FIELD_WORD.test(w)
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (codeLike(w)) push(guess.articleCandidates, w)
    // OCR splits "PUG 195G" in two.
    const joined = w + (words[i + 1] ?? '')
    if (words[i + 1] && w.length <= 5 && codeLike(joined)) push(guess.articleCandidates, joined)
  }
  // Colour codes are four letters (BKBK, NBOR). Words of a printed sentence are left out by the master check.
  for (const w of words) {
    if (w.length === 4 && /[A-Z]{2}/.test(w) && !NOT_CODES.has(w) && !FIELD_WORD.test(w)) push(guess.colourCandidates, toLetters(w))
  }
  guess.articleCandidates = guess.articleCandidates.slice(0, 40)
  guess.colourCandidates = guess.colourCandidates.slice(0, 40)
  return guess
}

/** Picks the colour: a 4-letter word on the label that is one of the article's colour codes, or exactly one colour name printed on it. */
export function pickColour(guess: LabelGuess, text: string, colours: Array<{ code: string; name: string }>): string | null {
  for (const c of guess.colourCandidates) {
    const hit = colours.find((x) => x.code === c) ?? colours.find((x) => labelSkeleton(x.code) === labelSkeleton(c))
    if (hit) return hit.code
  }
  // Relaxo labels print the colour name only ("BLACK RED", "IRISH CREAM/HONEY").
  const words = (s: string) => s.toUpperCase().replace(/[^A-Z]+/g, ' ').trim()
  const upper = ` ${words(text ?? '')} `
  const named = colours.filter((x) => words(x.name) && upper.includes(` ${words(x.name)} `))
  // "BLACK RED" also contains "BLACK": the longer printed name wins.
  const longest = named.filter((x) => !named.some((y) => y !== x && ` ${words(y.name)} `.includes(` ${words(x.name)} `)))
  // Never a guess between colours, and never "the article's only colour" (the box may be a new one).
  return longest.length === 1 ? longest[0].code : null
}
