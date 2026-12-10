// Two or more pickers on one bill (owner, 10 Dec 2026; migration 0037). The biller names the main
// picker (orders.pickerId) and adds each helper with the pairs he wrote on his boxes. The main picker
// gets the rest of the bill's pairs, worked out when the report is read (lib/reports/pickers.ts), so
// an edited bill still adds up. Server only, except the pure helpers at the top.

import { eq, sql } from 'drizzle-orm'
import { orderPickerSplits } from '@/lib/db/schema'
import type { DbOrTx, Tx } from '@/lib/db/types'
import { assertPickerChoices } from './pickers'

export interface PickerHelper { pickerId: string; pairs: number }

export const MAX_HELPERS = 5

/**
 * Cleans the helpers typed on the bill screen. Refuses a helper with no picker or no pairs, the main
 * picker again, a picker twice, or helpers taking all of the bill's pairs (the main picker must keep
 * some). Pure.
 */
export function cleanHelpers(input: unknown, mainPickerId: string, billPairs: number): PickerHelper[] {
  if (input == null) return []
  if (!Array.isArray(input)) throw new Error('Helpers not understood. Reload and try again.')
  if (input.length > MAX_HELPERS) throw new Error(`At most ${MAX_HELPERS} helpers on one bill.`)
  const out: PickerHelper[] = []
  const seen = new Set<string>([mainPickerId])
  for (const raw of input) {
    const r = (raw ?? {}) as { pickerId?: unknown; pairs?: unknown }
    const pickerId = typeof r.pickerId === 'string' ? r.pickerId.trim() : ''
    const pairs = Number(r.pairs)
    if (!pickerId) throw new Error('Choose who helped, or take the helper off.')
    if (!Number.isInteger(pairs) || pairs <= 0) throw new Error('Type the pairs each helper picked (a whole number above 0).')
    if (seen.has(pickerId)) throw new Error(pickerId === mainPickerId ? 'The main picker cannot also be a helper.' : 'The same helper is added twice.')
    seen.add(pickerId)
    out.push({ pickerId, pairs })
  }
  const helped = out.reduce((s, h) => s + h.pairs, 0)
  if (out.length && helped >= billPairs) {
    throw new Error(`Helpers have ${helped} pairs but the bill has ${billPairs}. The main picker must keep some pairs — or choose a helper as the main picker.`)
  }
  return out
}

/** The main picker's pairs: what the helpers did not pick (never below 0). Pure. */
export function mainPickerPairs(billPairs: number, helpers: readonly { pairs: number }[]): number {
  return Math.max(0, billPairs - helpers.reduce((s, h) => s + Number(h.pairs), 0))
}

/**
 * Saves an order's helpers in the caller's transaction, replacing any before. `replace` false skips
 * the delete for a brand-new order. 0 statements for a new order with no helpers; otherwise 1–3.
 */
export async function saveHelpers(tx: Tx, orderId: number, helpers: readonly PickerHelper[], opts: { replace: boolean }): Promise<void> {
  if (opts.replace) await tx.delete(orderPickerSplits).where(eq(orderPickerSplits.orderId, orderId))
  if (!helpers.length) return
  await assertPickerChoices(tx, helpers.map((h) => h.pickerId))
  await tx.insert(orderPickerSplits).values(helpers.map((h) => ({ orderId, pickerId: h.pickerId, pairs: h.pairs })))
}

/** An order's helpers, for the bill editor. 1 query. */
export async function helpersOf(db: DbOrTx, orderId: number): Promise<PickerHelper[]> {
  const rows = await db.select({ pickerId: orderPickerSplits.pickerId, pairs: orderPickerSplits.pairs }).from(orderPickerSplits)
    .where(sql`${orderPickerSplits.orderId} = ${orderId} AND ${orderPickerSplits.pickerId} IS NOT NULL`).orderBy(orderPickerSplits.id)
  return rows.map((r) => ({ pickerId: r.pickerId!, pairs: Number(r.pairs) }))
}
