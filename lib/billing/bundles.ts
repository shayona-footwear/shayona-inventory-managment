/**
 * Total bundles on a bill (owner, 4 Dec 2026): typed by the biller when billing, saved on the order
 * (orders."totalBundles", the column the dispatcher also fills in) and printed big on the bill for
 * the tempo driver. Optional: empty or 0 = not given, and the bill prints no bundles box.
 */

export const MAX_BUNDLES = 999

/** A whole number 1–999, or null (empty, 0, not a number). Text from an input is accepted. */
export function cleanBundles(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  const whole = Math.floor(n)
  return whole >= 1 ? Math.min(MAX_BUNDLES, whole) : null
}
