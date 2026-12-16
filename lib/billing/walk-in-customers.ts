// Walk-in customers from past walk-in bills (sale_bills without a retailer). Server only. One query.

import { sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { tidyWalkIns, type WalkInCustomer } from './walk-in-list'

export const WALK_IN_LIMIT = 1500

/**
 * Each walk-in name with each phone it was billed with, newest first (cancelled bills count: the
 * customer was real). Names without a phone are dropped when the same name has one (tidyWalkIns).
 */
export async function loadWalkInCustomers(db: DbOrTx): Promise<WalkInCustomer[]> {
  const r = await db.execute<{ name: string; phone: string }>(sql`
    SELECT (array_agg(btrim("customerName") ORDER BY "createdAt" DESC))[1] AS name, btrim("customerPhone") AS phone
    FROM sale_bills
    WHERE "retailerId" IS NULL AND btrim("customerName") <> ''
    GROUP BY lower(regexp_replace(btrim("customerName"), '\\s+', ' ', 'g')), btrim("customerPhone")
    ORDER BY max("createdAt") DESC
    LIMIT ${WALK_IN_LIMIT}`)
  return tidyWalkIns(r.rows.map((x) => ({ name: String(x.name ?? ''), phone: String(x.phone ?? '') })))
}
