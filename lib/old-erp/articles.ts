// Old-software item names → the article they are (Reports → Old ERP check). Client-safe.
// The old software writes short names, sometimes with its old MRP after them: "pug190", "sfg204 300",
// "PU BELLY 38 370", "sm1072", "FL512(184)", "CUSHION 25". Production writes article codes: PUG190G,
// SF0204G, PUB038L, SX1072G, FL0512G, CU0025G. Both are reduced to a family + number key.

/** Family + number: PUG190, SF204, PUB38, S1072, FL512, CU25. */
export function articleKey(raw: string): string {
  const t = String(raw).toUpperCase().trim()
  if (/^PU\s*BELLY/.test(t)) return 'PUB' + Number(t.match(/\d+/)?.[0] ?? 0)
  if (/^CUSHION/.test(t)) return 'CU' + Number(t.match(/\d+/)?.[0] ?? 0)
  if (/^TF\s*\d+/.test(t)) return 'TF' + Number(t.match(/\d+/)?.[0] ?? 0)
  const w = t.split(/[\s(]+/)[0]
  const m = w.match(/^([A-Z]+)-?0*([A-Z]*)-?0*(\d+)/)
  if (!m) return w
  const L = m[1]
  // PU and PF families keep three letters (PUG / PUL / PUC / PUB / PFG / PFL); Sparx shoes are SF / SS;
  // other S codes (SX, SM, SL, SD) are one family; everything else keeps two letters (FL, BH, CU, OD …).
  const fam = L[0] === 'P' ? L.slice(0, 3) : L.startsWith('SF') ? 'SF' : L.startsWith('SS') ? 'SS' : L[0] === 'S' ? 'S' : L.slice(0, 2)
  return fam + Number(m[3])
}

const numberOf = (k: string) => k.match(/\d+$/)?.[0] ?? ''

/**
 * An old key that is not on the production bill but shares its number with exactly one production key
 * that the old bill does not have is taken to be that article (a slip in the letters, e.g. PFL3 on one
 * side and PUC3 on the other). Returns old key → production key for the renamed ones.
 */
export function aliasKeys(prodKeys: Iterable<string>, oldKeys: Iterable<string>): Map<string, string> {
  const prod = new Set(prodKeys)
  const old = new Set(oldKeys)
  const used = new Set<string>()
  const out = new Map<string, string>()
  for (const ok of old) {
    if (prod.has(ok) || !numberOf(ok)) continue
    const hit = [...prod].filter((pk) => !old.has(pk) && !used.has(pk) && numberOf(pk) === numberOf(ok))
    if (hit.length === 1) { out.set(ok, hit[0]); used.add(hit[0]) }
  }
  return out
}
