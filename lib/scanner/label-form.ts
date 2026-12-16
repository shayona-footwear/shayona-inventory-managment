// What a label photo fills into "Type a box by hand" (Warehouse Scanner → Scan from a photo).
// Pure, so the phone and the tests use the same rules. A wrong value is worse than a blank one,
// because the person may not notice it. So:
//  - article only when the master has it (checked on the server: lib/scanner/label-articles.ts);
//  - colour only when its code, or exactly one colour name, is printed (never guessed);
//  - MRP only when it is one of that article's known MRPs (OCR misreads prices: 144.50 → 44.50);
//  - size only when it sits right after "SIZE" (parseLabelText).

import { pickColour, type LabelGuess } from './label-text'
import type { LabelArticleMatch } from './label-articles'

export interface LabelFormFill {
  art: string
  colour: string
  size: string
  mrp: string
  mfgMonth: string
  mfgYear: string
  /** Other master articles the label could be (tap to use). */
  otherArticles: string[]
  /** What was not read, in words. */
  message: string
}

/** `matches`: the server's answer; null when it could not be asked (no internet, error). Null result: nothing worth showing. */
export function labelFormFill(guess: LabelGuess, text: string, matches: LabelArticleMatch[] | null): LabelFormFill | null {
  const [first, ...rest] = matches ?? []
  const art = first?.artCode ?? ''
  const colour = first ? pickColour(guess, text, first.colours) ?? '' : ''
  const mrp = first && guess.mrp != null && first.mrps.some((m) => Math.abs(m - guess.mrp!) < 0.005) ? guess.mrp : null
  if (!art && !guess.size) return null
  const missing = [!art && 'article code', !colour && 'colour', !guess.size && 'size', mrp == null && 'MRP'].filter(Boolean)
  const message = [
    missing.length ? `Not read: ${missing.join(', ')}.` : '',
    !art && guess.articleCandidates.length ? (matches ? 'No article code on the label matches the master.' : 'Article code not checked (no internet).') : '',
  ].filter(Boolean).join(' ')
  return {
    art, colour, size: guess.size ?? '', mrp: mrp != null ? mrp.toFixed(2) : '',
    mfgMonth: guess.mfgMonth ? String(guess.mfgMonth) : '', mfgYear: guess.mfgYear ? String(guess.mfgYear) : '',
    otherArticles: rest.slice(0, 4).map((m) => m.artCode),
    message,
  }
}
