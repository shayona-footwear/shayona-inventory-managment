// Delivery partners (owner, 4 Dec 2026): which tempo drivers go to a shop. A driver lists the
// areas / towns they go to; a shop matches when one of them is its area, its city, or a whole
// phrase in its address (shop areas are often blank or typed differently). Runs in the browser on
// data the Dispatcher screen already has: no query, instant. An area can have several drivers.

export type DriverLite = { id: number; name: string; phone: string; areas: string[] }
export type ShopPlace = { area: string | null; city: string | null; address: string | null }

/** "Varachha  Road," → "varachha road": lower case, punctuation to spaces, single spaces. */
export function normPlace(s: string | null | undefined): string {
  return (s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

function hasPhrase(hay: string, needle: string): boolean {
  return !!needle && !!hay && ` ${hay} `.includes(` ${needle} `)
}

/**
 * How well one of the driver's areas fits the shop: 4 = its area, 3 = a phrase of its area
 * ("Varachha" in "Varachha Road"), 2 = its city, 1 = named in its address, 0 = no. Returns the best
 * area as the driver typed it.
 */
export function placeMatch(areas: readonly string[], shop: ShopPlace): { area: string; strength: number } | null {
  const area = normPlace(shop.area), city = normPlace(shop.city), address = normPlace(shop.address)
  let best: { area: string; strength: number } | null = null
  for (const typed of areas) {
    const a = normPlace(typed)
    if (!a) continue
    const strength = a === area ? 4 : hasPhrase(area, a) ? 3 : (a === city || hasPhrase(city, a)) ? 2 : hasPhrase(address, a) ? 1 : 0
    if (strength && (!best || strength > best.strength)) best = { area: typed.trim(), strength }
  }
  return best
}

export type DriverSuggestion<D extends DriverLite = DriverLite> = {
  driver: D
  /** How many of the shops this driver goes to. */
  shops: number
  /** The driver's areas that matched, as typed. */
  areas: string[]
}

/**
 * Drivers who go to these shops (one shop for one Pick Up, several for "pick up together"), most
 * shops first, then the closest fit (area before city before address), then by name.
 */
export function suggestDrivers<D extends DriverLite>(drivers: readonly D[], shops: readonly ShopPlace[]): DriverSuggestion<D>[] {
  const out: (DriverSuggestion<D> & { score: number })[] = []
  for (const driver of drivers) {
    let count = 0, score = 0
    const areas = new Set<string>()
    for (const shop of shops) {
      const m = placeMatch(driver.areas, shop)
      if (!m) continue
      count++
      score += m.strength
      areas.add(m.area)
    }
    if (count) out.push({ driver, shops: count, areas: [...areas], score })
  }
  out.sort((a, b) => b.shops - a.shops || b.score - a.score || a.driver.name.localeCompare(b.driver.name))
  return out.map(({ score: _score, ...s }) => s)
}

/** Every area the drivers go to, once each (first spelling kept), A–Z: choices for a shop's area. */
export function driverAreas(drivers: readonly { areas: readonly string[] }[]): string[] {
  const seen = new Map<string, string>()
  for (const d of drivers) for (const a of d.areas) {
    const k = normPlace(a)
    if (k && !seen.has(k)) seen.set(k, a.trim())
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b))
}

/** Areas typed for a driver: trimmed, single spaces, no repeats (any case), at most 50. */
export function cleanAreas(areas: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of areas) {
    const a = raw.replace(/\s+/g, ' ').trim().slice(0, 60)
    const k = normPlace(a)
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(a)
  }
  return out.slice(0, 50)
}
