// Reports → Old ERP check: the production bills to compare. One query. Server only.

import { sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import type { TaxType } from '@/lib/billing/bill-totals'
import type { ProdBill } from './compare'

/** A month is a few hundred bills; a year at most a few thousand. */
export const MAX_BILLS = 6000

type Raw = {
  id: number; billNo: string; billDate: string; party: string | null; partyCode: string | null; walkIn: boolean
  taxType: TaxType; discountPct: string; grossPaise: string; discountPaise: string; cgstPaise: string; sgstPaise: string; igstPaise: string
  roundOffPaise: number; grandTotalPaise: string; lines: Array<{ a: string; m: string; q: number; d: string }>
}

/** Active bills dated from–to (inclusive), with their lines. Cancelled bills are left out. */
export async function billsForOldErpCheck(db: DbOrTx, from: string, to: string): Promise<ProdBill[]> {
  const r = await db.execute<Raw>(sql`
    SELECT sb.id, sb."billNo", sb."billDate", COALESCE(r."partyName", sb."customerName") AS party, r."partyCode",
           sb."retailerId" IS NULL AS "walkIn", sb."taxType", sb."discountPct", sb."grossPaise", sb."discountPaise",
           sb."cgstPaise", sb."sgstPaise", sb."igstPaise", sb."roundOffPaise", sb."grandTotalPaise",
           COALESCE((SELECT json_agg(json_build_object('a', b."artNumber", 'm', b.mrp, 'q', b.qty, 'd', b."lineDiscPct") ORDER BY b.id)
                     FROM bill_lines b WHERE b."orderId" = sb."orderId"), '[]') AS lines
    FROM sale_bills sb
    LEFT JOIN retailers r ON r.id = sb."retailerId"
    WHERE sb.status = 'active' AND sb."billDate" BETWEEN ${from} AND ${to}
    ORDER BY sb."billDate", sb.id
    LIMIT ${MAX_BILLS + 1}`)
  if (r.rows.length > MAX_BILLS) throw new Error(`More than ${MAX_BILLS} bills in this period. Export a shorter period from the old software.`)
  return r.rows.map((b) => ({
    id: Number(b.id), billNo: b.billNo, billDate: b.billDate, party: b.party ?? '', partyCode: b.partyCode ?? '', walkIn: b.walkIn,
    taxType: b.taxType, discountPct: Number(b.discountPct),
    grossPaise: Number(b.grossPaise), discountPaise: Number(b.discountPaise), cgstPaise: Number(b.cgstPaise), sgstPaise: Number(b.sgstPaise),
    igstPaise: Number(b.igstPaise), roundOffPaise: Number(b.roundOffPaise), totalPaise: Number(b.grandTotalPaise),
    lines: b.lines.map((l) => ({ art: l.a, mrp: Number(l.m), qty: Number(l.q), disc: Number(l.d) })),
  }))
}
