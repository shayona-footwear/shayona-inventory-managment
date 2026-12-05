// An order's lines with the colour code of each line's colour (server only). Used to match the
// boxes on a bill to the order (lib/billing/order-receipt.ts): ⚡ Direct bill of an order
// (bill-stock.ts), an order matched to a Direct bill afterwards (order-match.ts) and the biller's
// scan window (getOrderForScan: a box of a colour that was not ordered is caught, owner 5 Dec 2026).

import { sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import type { ReceiptItem } from './order-receipt'

export type OrderLineWithColour = ReceiptItem & { colorNumber: string | null; colourCode: string | null }
/** The same line with what the picker packed (the biller's scan window counts against packed pairs). */
export type OrderLineForScan = OrderLineWithColour & { quantityPacked: number; status: string }

/**
 * The colour code comes from the article master: same article code, or same name when the line has
 * no code; same colour name. None when the colour has no code yet. One query.
 */
export async function orderLinesWithColour(db: DbOrTx, orderId: number): Promise<OrderLineForScan[]> {
  const r = await db.execute<{ id: number; artNumber: string; artCode: string | null; colorNumber: string | null; sizeNumber: string | null; quantityOrdered: number; quantityPacked: number; status: string; colourCode: string | null }>(sql`
    SELECT i.id, i."artNumber", i."artCode", i."colorNumber", i."sizeNumber", i."quantityOrdered", i."quantityPacked", i.status,
      (SELECT nullif(btrim(a."colorCode"), '') FROM articles a
        WHERE (CASE WHEN nullif(btrim(i."artCode"), '') IS NOT NULL THEN upper(a."artCode") = upper(btrim(i."artCode"))
                    ELSE upper(a."artName") = upper(btrim(i."artNumber")) END)
          AND upper(btrim(a.color)) = upper(btrim(i."colorNumber")) AND btrim(a."colorCode") <> ''
        ORDER BY a.active DESC, a.id LIMIT 1) AS "colourCode"
    FROM order_items i WHERE i."orderId" = ${orderId} ORDER BY i.id`)
  return r.rows.map((x) => ({ ...x, id: Number(x.id), quantityOrdered: Number(x.quantityOrdered), quantityPacked: Number(x.quantityPacked) }))
}
