// Walk-in customers remembered from past walk-in bills (owner, 15 Dec 2026): typing a name suggests
// them with their phone. Pure helpers shared by the server query and the billing screen.

export interface WalkInCustomer {
  name: string
  /** '' = no phone given on any of their bills. */
  phone: string
}

const key = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()
/** Digits only, Indian numbers compared on their last 10 digits (+91 / 0 in front). */
export function phoneKey(phone: string): string {
  const d = String(phone ?? '').replace(/\D/g, '')
  return d.length > 10 ? d.slice(-10) : d
}

/**
 * One row per person: the same name with different phones are different people; a name's row without
 * a phone is dropped when that name also has a phone. Order kept (newest first).
 */
export function tidyWalkIns(rows: WalkInCustomer[]): WalkInCustomer[] {
  const withPhone = new Set(rows.filter((r) => phoneKey(r.phone)).map((r) => key(r.name)))
  const seen = new Set<string>()
  const out: WalkInCustomer[] = []
  for (const r of rows) {
    const name = r.name.trim().replace(/\s+/g, ' ')
    if (!name) continue
    const p = phoneKey(r.phone)
    if (!p && withPhone.has(key(name))) continue
    const k = `${key(name)}|${p}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ name, phone: p ? r.phone.trim() : '' })
  }
  return out
}

/** A bill just made: the customer goes to the top of the list (no query). */
export function rememberWalkIn(list: WalkInCustomer[], c: WalkInCustomer): WalkInCustomer[] {
  return tidyWalkIns([{ name: c.name, phone: c.phone ?? '' }, ...list])
}

/** The customer with exactly this phone (one only), else null. */
export function walkInByPhone(list: WalkInCustomer[], phone: string): WalkInCustomer | null {
  const p = phoneKey(phone)
  if (p.length < 10) return null
  const hits = list.filter((c) => phoneKey(c.phone) === p)
  return hits.length === 1 ? hits[0] : null
}

/** Names starting with the typed words first, then containing them; max `limit`. */
export function matchWalkIns(list: WalkInCustomer[], typed: string, limit = 8): WalkInCustomer[] {
  const q = key(typed)
  if (!q) return []
  const words = q.split(' ')
  const starts: WalkInCustomer[] = [], has: WalkInCustomer[] = []
  for (const c of list) {
    const n = key(c.name)
    if (n === q && !c.phone) continue // already typed in full, nothing to fill
    if (n.startsWith(q)) starts.push(c)
    else if (words.every((w) => n.includes(w)) || (phoneKey(q) && phoneKey(c.phone).includes(phoneKey(q)))) has.push(c)
    if (starts.length >= limit) break
  }
  return [...starts, ...has].slice(0, limit)
}
