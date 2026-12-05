// Lines and saved amounts of bills, for printing / preview and the Orders detail panel. Server only.

import { sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { SALE_BILL_AMOUNT_COLUMNS, amountsFromRow, type BillAmounts, type SaleBillAmountRow } from '@/lib/billing/bill-amounts'

export interface PrintableBill {
  /** disc: the row's own discount % (item-wise, 2 Dec 2026). */
  lines: { artNumber: string; mrp: number; qty: number; hsn: string | null; disc: number }[]
  /** The bill's line discount (sale_bills; else the first row's for old bills). */
  lineDiscPct: number | null
  /** Saved amounts (sale_bills); null for a bill made before migration 0017 that is not backfilled yet. */
  amounts: BillAmounts | null
  /** Still unpaid on the bill (payments); 0 = paid; null = no saved bill. */
  unpaidPaise: number | null
  /** Total bundles (orders."totalBundles"), printed big for the tempo driver; null = none given. */
  bundles: number | null
  /** Cartons (orders."totalCartons", migration 0030), printed with the bundles as "7B/2K"; null = none. */
  cartons: number | null
  /** The party's GSTIN (retailers.gst, today's value), printed on GST bills; '' = none / walk-in. */
  partyGstin: string
}

/**
 * Up to 100 bills in ONE query whatever the number of bills.
 *
 * `cancelled: true` (Orders detail, owner 3 Dec 2026): a cancelled order shows its cancelled bill — the
 * bill lines (kept on cancel) and the amounts of its last sale_bills row. Unpaid stays null (the bill's
 * ledger entry was reversed). Printing never passes it, so a cancelled bill is never printed as live.
 */
export async function loadBillsForPrint(db: DbOrTx, orderIds: number[], opts: { cancelled?: boolean } = {}): Promise<Record<number, PrintableBill>> {
  const ids = [...new Set((Array.isArray(orderIds) ? orderIds : []).filter((x) => Number.isInteger(x) && x > 0))].slice(0, 100)
  if (!ids.length) return {}
  // The active bill; with `cancelled`, a cancelled order's last bill instead.
  const pick = opts.cancelled === true
    ? sql`(sb.status = 'active' OR o.status = 'cancelled') ORDER BY (sb.status = 'active') DESC, sb.id DESC`
    : sql`sb.status = 'active'`
  const rows = (await db.execute<{ id: number; lines: Array<{ artNumber: string; mrp: string; qty: number; disc: string; hsn: string | null }>; amounts: SaleBillAmountRow | null; unpaid: string | null; billDisc: string | null; bundles: number | null; cartons: number | null; partyGstin: string | null }>(sql`
    SELECT o.id, o."totalBundles" AS bundles, o."totalCartons" AS cartons,
      (SELECT r.gst FROM retailers r WHERE r.id = o."retailerId") AS "partyGstin",
      (SELECT sb."lineDiscPct" FROM sale_bills sb WHERE sb."orderId" = o.id AND ${pick} LIMIT 1) AS "billDisc",
      coalesce((SELECT json_agg(json_build_object('artNumber', b."artNumber", 'mrp', b.mrp, 'qty', b.qty, 'disc', b."lineDiscPct",
          'hsn', coalesce(b.hsn, (SELECT a.hsn FROM articles a WHERE a.hsn <> '' AND upper(btrim(a."artCode")) = upper(btrim(b."artNumber")) LIMIT 1))) ORDER BY b.id)
        FROM bill_lines b WHERE b."orderId" = o.id), '[]') AS lines,
      (SELECT row_to_json(x) FROM (SELECT ${sql.raw(SALE_BILL_AMOUNT_COLUMNS)} FROM sale_bills sb WHERE sb."orderId" = o.id AND ${pick} LIMIT 1) x) AS amounts,
      (SELECT CASE WHEN sb."retailerId" IS NULL THEN 0 ELSE e."amountPaise" - coalesce((SELECT sum(a."amountPaise") FROM party_allocations a WHERE a."debitEntryId" = e.id), 0) END
       FROM sale_bills sb LEFT JOIN party_ledger_entries e ON e."saleBillId" = sb.id AND e.kind = 'bill'
       WHERE sb."orderId" = o.id AND sb.status = 'active' LIMIT 1) AS unpaid
    FROM orders o WHERE o.id IN (SELECT (x)::int FROM json_array_elements_text(${JSON.stringify(ids)}::json) x)`)).rows
  const out: Record<number, PrintableBill> = {}
  for (const r of rows) {
    out[Number(r.id)] = {
      lines: r.lines.map((l) => ({ artNumber: l.artNumber, mrp: Number(l.mrp), qty: Number(l.qty), hsn: l.hsn || null, disc: Number(l.disc) })),
      lineDiscPct: r.billDisc != null ? Number(r.billDisc) : r.lines[0] ? Number(r.lines[0].disc) : null,
      amounts: r.amounts ? amountsFromRow(r.amounts) : null,
      unpaidPaise: r.unpaid == null ? null : Number(r.unpaid),
      bundles: r.bundles == null ? null : Number(r.bundles),
      cartons: r.cartons == null ? null : Number(r.cartons),
      partyGstin: (r.partyGstin ?? '').trim(),
    }
  }
  return out
}
