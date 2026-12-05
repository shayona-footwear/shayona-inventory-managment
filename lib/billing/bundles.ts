/**
 * Total bundles on a bill (owner, 4 Dec 2026): typed by the biller when billing, saved on the order
 * (orders."totalBundles", the column the dispatcher also fills in) and printed big on the bill for
 * the tempo driver. Optional: empty or 0 = not given, and the bill prints no bundles box.
 *
 * Cartons (owner, 5 Dec 2026; migration 0030): some bills also go out as cartons. Typed in a second
 * box next to bundles (orders."totalCartons") and shown together as "7B/2K" = 7 bundles, 2 cartons.
 */

export const MAX_BUNDLES = 999
export const MAX_CARTONS = 999

/** A whole number 1–999, or null (empty, 0, not a number). Text from an input is accepted. */
export function cleanBundles(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  const whole = Math.floor(n)
  return whole >= 1 ? Math.min(MAX_BUNDLES, whole) : null
}

/** Cartons: same rule as bundles (1–999, else null). */
export function cleanCartons(v: unknown): number | null {
  const n = cleanBundles(v)
  return n == null ? null : Math.min(MAX_CARTONS, n)
}

/** "7B/2K", "7B", "2K", or '' when neither is given. */
export function packagesLabel(bundles: unknown, cartons: unknown): string {
  const b = cleanBundles(bundles), k = cleanCartons(cartons)
  return [b ? `${b}B` : '', k ? `${k}K` : ''].filter(Boolean).join('/')
}
