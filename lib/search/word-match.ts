// "Whole word" matching for search ranking: typing 204 should rank SS-204 above SS-2040.
// A match is a whole word when the characters on each side are not the same kind (digit / letter)
// as the typed text's edge: "204" is a word in "SS-204", "SS204" and "SS204L", but not in "SS-2040"
// or "SS0204". Shared by the in-browser ranking (lib/fuzzy.ts) and the SQL searches (Postgres regex).

type Kind = 'digit' | 'letter' | 'other'

function kind(c: string | undefined): Kind {
  if (!c) return 'other'
  if (/\p{N}/u.test(c)) return 'digit'
  if (/\p{L}/u.test(c)) return 'letter'
  return 'other'
}

/** True when the match ends at a word edge: `outside` is the next character (undefined = end of text). */
function edge(outside: string | undefined, inside: string): boolean {
  if (outside === undefined) return true
  const k = kind(inside)
  return k === 'other' || kind(outside) !== k
}

/**
 * How `q` sits inside `h` (both already lower-cased): 'word' = a whole word somewhere,
 * 'start' = h starts with q, 'wordStart' = a word starts with q, 'inside' = only mid-word, null = absent.
 */
export function wordMatch(h: string, q: string): 'word' | 'start' | 'wordStart' | 'inside' | null {
  if (!q) return null
  let best: 'word' | 'start' | 'wordStart' | 'inside' | null = null
  const rank = { word: 0, start: 1, wordStart: 2, inside: 3 } as const
  for (let i = h.indexOf(q); i !== -1; i = h.indexOf(q, i + 1)) {
    const left = i === 0 || edge(h[i - 1], q[0])
    const right = edge(h[i + q.length], q[q.length - 1])
    const m = left && right ? 'word' : i === 0 ? 'start' : left ? 'wordStart' : 'inside'
    if (best === null || rank[m] < rank[best]) best = m
    if (best === 'word') break
  }
  return best
}

/** Character class (Postgres regex) that may stand next to `c` at a word edge. */
function pgEdge(c: string): string {
  const k = kind(c)
  return k === 'digit' ? '[^0-9]' : k === 'letter' ? '[^[:alpha:]]' : '.'
}

/**
 * Postgres regex (use with ~*) that is true when `q` is a whole word of the column, by the same
 * rule as wordMatch. Pass it as a bound parameter. Empty q → a pattern that never matches.
 */
export function pgWordPattern(q: string): string {
  const t = q.trim()
  if (!t) return 'a^'
  const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return `(^|${pgEdge(t[0])})${esc}($|${pgEdge(t[t.length - 1])})`
}
