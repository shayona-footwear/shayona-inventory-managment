// Split bills (owner, 11–15 Dec 2026): other brands never go on a Shayona Shoe Palace GST bill.
// Pure module (no server imports): shared by the billing screens and the server.
//
// Rule for one bill line:
//   - a scanned box (QR label)                       → Relaxo → Shayona bill (only Relaxo boxes have QR labels)
//   - else the brand the biller chose, else the article master's division, else the brand this
//     article was billed as last time
//   - Sparx, Flite EVA, Flite PU, Bahamas (Relaxo)  → Shayona bill
//   - any other brand / division (OD, ALORA, RUB, OXFORD, Other …) → Sai bill (no GST)
//   - nothing known                                  → the biller must choose (the bill is refused until then)
// Only a Shayona GST party bill is split. A Sai or Cash (walk-in) bill takes everything as it is.
// A bill marked Shayona whose lines are all other brands becomes one Sai bill.

/** Relaxo's divisions (the article master's division). Everything else is another company. */
export const RELAXO_DIVISIONS = ['Sparx', 'Flite EVA', 'Flite PU', 'Bahamas'] as const
/** The word the biller picks for a Relaxo article added by hand when its division is not known. */
export const RELAXO_BRAND = 'Relaxo'
/** Brands offered first (owner, 11 Dec 2026); "+ New brand" types any other. */
export const COMMON_OTHER_BRANDS = ['OD', 'ALORA', 'RUB', 'OXFORD'] as const

export type BillSide = 'shayona' | 'sai'

/** "  od " → "OD"; '' when blank. Brands are kept in capitals (like article names). */
export function cleanBrand(v: unknown): string {
  return String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase().slice(0, 40)
}

/** Relaxo division or the word Relaxo (any case) → true; another brand → false; blank → null. */
export function isRelaxoBrand(brandOrDivision: string | null | undefined): boolean | null {
  const b = cleanBrand(brandOrDivision)
  if (!b) return null
  return b === RELAXO_BRAND.toUpperCase() || RELAXO_DIVISIONS.some((d) => d.toUpperCase() === b)
}

/** Which bill a brand / division goes on; null = not known (ask). */
export function sideOfBrand(brandOrDivision: string | null | undefined): BillSide | null {
  const r = isRelaxoBrand(brandOrDivision)
  return r == null ? null : r ? 'shayona' : 'sai'
}

/**
 * The brand a line is billed as: a box with a QR is Relaxo; else the biller's choice, else the
 * article master's division, else the brand it was billed as last time. '' = not known.
 */
export function lineBrand(l: { boxed: boolean; chosen?: string | null; master?: string | null; last?: string | null }): string {
  if (l.boxed) return RELAXO_BRAND
  const master = cleanBrand(l.master)
  // The master's plain "Other" says less than the brand it was billed as last time (OD, ALORA …).
  if (master === 'OTHER') return cleanBrand(l.chosen) || (sideOfBrand(l.last) === 'sai' ? cleanBrand(l.last) : '') || master
  return cleanBrand(l.chosen) || master || cleanBrand(l.last)
}

/** Article name as the brand lookup keys it ("od-1 " → "OD-1"). */
export function brandKey(artNumber: string): string {
  return String(artNumber ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
}

/** Should this bill be split? Only a GST party bill (not Sai, not walk-in). */
export function splitsBill(p: { taxType: 'intra_state' | 'inter_state' | 'untaxed'; walkIn: boolean }): boolean {
  return !p.walkIn && p.taxType !== 'untaxed'
}

/**
 * Put each line on its bill. `brandOf` gives the brand ('' = not known). Unknown lines are listed so
 * the screen (or the error) can name them. Pure.
 */
export function splitLines<T extends { artNumber: string }>(lines: T[], brandOf: (l: T) => string): {
  shayona: (T & { brand: string })[]; sai: (T & { brand: string })[]; unknown: string[]
} {
  const shayona: (T & { brand: string })[] = []
  const sai: (T & { brand: string })[] = []
  const unknown = new Set<string>()
  for (const l of lines) {
    const brand = brandOf(l)
    const side = sideOfBrand(brand)
    if (side === 'shayona') shayona.push({ ...l, brand })
    else if (side === 'sai') sai.push({ ...l, brand })
    else unknown.add(l.artNumber)
  }
  return { shayona, sai, unknown: [...unknown] }
}

export function unknownBrandMessage(arts: string[]): string {
  const list = arts.slice(0, 5).join(', ') + (arts.length > 5 ? ` and ${arts.length - 5} more` : '')
  return `Choose the brand of ${list} (Relaxo, OD, Alora …) — other brands go on a Sai bill.`
}
