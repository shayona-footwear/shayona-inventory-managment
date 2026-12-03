/**
 * Party (retailer) names are stored in capitals so "shree footwear" and "SHREE FOOTWEAR" are one
 * party and print the same everywhere (owner, 2 Dec 2026). Also trims and collapses spaces.
 * Safe to import from client components.
 */
export function normalizePartyName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toUpperCase()
}
