// Pick Up (dispatch) of one or several ready bills by one driver (owner, 4 Dec 2026). Server only.
//
// One statement for any number of bills: the bills still "billed" become "dispatched" with their
// bundles and the driver; a bill another dispatcher picked up a moment earlier is left alone and
// not returned. The driver is linked to the saved delivery partner chosen (or whose name was typed,
// any case); a one-off name links to none. Open admin edits of those bills are thrown away and
// their boxes freed, like discardOpenOrderDrafts (lib/billing/admin-edit-bill.ts) does for one.

import { sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'

export const MAX_PICKUP_BILLS = 100
export const MAX_PICKUP_BUNDLES = 999

/** Bundles and cartons the driver takes for one bill (0 = none of that kind; together at least 1). */
export type PickupBill = { orderId: number; bundles: number; cartons?: number }

/** Checked bills (whole bundles / cartons 0–999, at least one of them, no repeats) or an Error with the reason. */
export function cleanPickup(bills: readonly PickupBill[], driverName: string): { bills: PickupBill[]; driverName: string } {
  const name = driverName.replace(/\s+/g, ' ').trim().slice(0, 80)
  if (!name) throw new Error('Choose or type the driver.')
  if (!bills.length) throw new Error('Choose at least one bill.')
  if (bills.length > MAX_PICKUP_BILLS) throw new Error(`At most ${MAX_PICKUP_BILLS} bills at once.`)
  const seen = new Set<number>()
  const out: PickupBill[] = []
  for (const b of bills) {
    if (!Number.isInteger(b.orderId) || b.orderId <= 0 || seen.has(b.orderId)) throw new Error('A bill is listed twice or is not valid.')
    const cartons = b.cartons ?? 0
    const whole = (n: number) => Number.isInteger(n) && n >= 0 && n <= MAX_PICKUP_BUNDLES
    if (!whole(b.bundles) || !whole(cartons)) throw new Error(`Bundles and cartons must be whole numbers up to ${MAX_PICKUP_BUNDLES}.`)
    if (b.bundles + cartons < 1) throw new Error('Enter the bundles or cartons for every bill.')
    seen.add(b.orderId)
    out.push({ orderId: b.orderId, bundles: b.bundles, cartons })
  }
  return { bills: out, driverName: name }
}

/** 1 statement. Returns the ids of the bills picked up now (others were not "billed" any more). */
export async function dispatchBills(
  db: DbOrTx,
  dispatcherId: string,
  input: { bills: readonly PickupBill[]; driverName: string; partnerId: number | null },
): Promise<number[]> {
  const { bills, driverName } = cleanPickup(input.bills, input.driverName)
  const partnerId = Number.isInteger(input.partnerId) && (input.partnerId as number) > 0 ? input.partnerId : null
  const json = JSON.stringify(bills.map((b) => ({ id: b.orderId, b: b.bundles, k: b.cartons ?? 0 })))
  const r = await db.execute<{ id: number }>(sql`
    WITH x AS (
      SELECT (e->>'id')::int AS id, (e->>'b')::int AS b, (e->>'k')::int AS k FROM json_array_elements(${json}::json) e
    ),
    p AS (
      SELECT id, name FROM delivery_partners
      WHERE id = ${partnerId}::int OR lower(name) = lower(${driverName})
      ORDER BY (id = ${partnerId}::int) DESC NULLS LAST LIMIT 1
    ),
    u AS (
      UPDATE orders o SET
        status = 'dispatched', "dispatcherId" = ${dispatcherId}, "dispatchedAt" = now(), "updatedAt" = now(),
        "totalBundles" = NULLIF(x.b, 0), "totalCartons" = NULLIF(x.k, 0),
        "deliveryAgentName" = COALESCE((SELECT name FROM p), ${driverName}),
        "deliveryPartnerId" = (SELECT id FROM p)
      FROM x WHERE o.id = x.id AND o.status = 'billed'
      RETURNING o.id
    ),
    d AS (
      UPDATE direct_bill_drafts SET status = 'discarded', "closedAt" = now(), "updatedAt" = now()
      WHERE "orderId" IN (SELECT id FROM u) AND status = 'open' RETURNING id
    ),
    s AS (
      UPDATE bill_scans SET status = 'released', "releasedAt" = now(), "releasedReason" = 'bill dispatched'
      WHERE "draftId" IN (SELECT id FROM d) AND status = 'active' AND "postedAt" IS NULL
    )
    SELECT id FROM u`)
  return r.rows.map((row) => Number(row.id))
}
