// Stock by MADE month (owner, 8 Dec 2026): which pairs in stock were made when.
//
//   • Boxes scanned into stock (not on a live bill): the month on the box label (MMYY).
//   • Sealed cartons (received in Purchases or counted at stocktake, not undone): the carton label
//     date (DDMMYYYY, the owner's "MFG DATE"); a manual carton (label damaged, one box scanned
//     instead) uses that box's month.
//   • Hand counts / old imports have no label: "age unknown".
//
// Each lot is capped by what is still in stock of its own kind (box stock for boxes, carton stock
// for cartons), dropping the NEWEST first — sold or corrected pairs are not known one by one, and
// keeping the older ones keeps old stock visible. Since 9 Dec 2026 a box scan never takes a pair off
// carton stock (the app cannot tell an opened carton's box from a loose one), so each counts by its own label.
//
// Used by Inventory → Overview (Old stock) and Inventory → Stock (Made from / up to), so both
// count the same pairs. Computed in SQL from the ledger each time; nothing stored.

import { sql, type SQL } from 'drizzle-orm'

// Mirrors lib/qr/parser.ts (checked against it on the label samples in tests/db/inventory-screen.test.ts).
/** Carton label: the 8-digit date follows the MRP ("649.00" + "03102026"). Groups: month, year. */
const CARTON_DATE_RE = '[0-9]\\.[0-9]{2}[0-9]{2}(0[1-9]|1[0-2])(20[0-9]{2})'
/** Box label (manual carton): third field starts MMYY ("A1PUG105G-BRBR0007-0726R10…"). Groups: month, year. */
const BOX_MFG_RE = '^A1[A-Z0-9]+-[A-Z0-9]+-(0[1-9]|1[0-2])([0-9]{2})'

/** First day of the made month read from a stored label (carton or box), or NULL. */
export const LABEL_MONTH = (raw: SQL) => sql`(
  SELECT CASE WHEN z.c IS NOT NULL THEN make_date(z.c[2]::int, z.c[1]::int, 1)
              WHEN z.b IS NOT NULL THEN make_date(2000 + z.b[2]::int, z.b[1]::int, 1) END
  FROM (SELECT regexp_match(y.p, ${CARTON_DATE_RE}) AS c, regexp_match(y.p, ${BOX_MFG_RE}) AS b
        FROM (SELECT upper(regexp_replace(regexp_replace(${raw}, '^[A-Za-z][A-Za-z0-9+.-]*://', ''), '\\s', '', 'g')) AS p) y) z)`

/**
 * CTEs ending in `dated_stock("skuId", mfg date, n int)`: pairs in stock per SKU and made month
 * (mfg = 1st of the month; n > 0). Use as `WITH ${DATED_STOCK}, …`.
 */
export const DATED_STOCK = sql`
  billed AS (
    SELECT b."dedupeKey" FROM bill_scans b
    WHERE EXISTS (SELECT 1 FROM stock_movements m WHERE m."sourceType" = 'bill_scan' AND m."sourceId" = b.id::text AND m."movementType" = 'dispatch'
                    AND NOT EXISTS (SELECT 1 FROM stock_movements r WHERE r."reversalOfId" = m.id))
  ),
  lots AS (
    SELECT e."skuId", 'scanned'::text AS prov, make_date(e."mfgYear", e."mfgMonth", 1) AS mfg, count(*)::int AS n
    FROM scan_events e
    WHERE e.status = 'active' AND e.resolution = 'resolved' AND e."skuId" IS NOT NULL AND e."mfgYear" IS NOT NULL AND e."mfgMonth" BETWEEN 1 AND 12
      AND NOT EXISTS (SELECT 1 FROM billed WHERE billed."dedupeKey" = e."dedupeKey")
    GROUP BY 1, 3
    UNION ALL
    SELECT m."skuId", 'carton'::text, cl.mfg, sum(m.quantity)::int
    FROM carton_receipts cr
    CROSS JOIN LATERAL (SELECT ${LABEL_MONTH(sql`cr."rawInput"`)} AS mfg) cl
    JOIN stock_movements m ON m."sourceType" = 'carton_receipt' AND m."sourceId" = cr.id::text AND m."movementType" IN ('receipt', 'stocktake_carton')
    WHERE cr.status = 'active' AND cl.mfg IS NOT NULL
    GROUP BY 1, 3
  ),
  prov_bal AS (SELECT "skuId", provenance, greatest(sum(quantity), 0)::int AS q FROM stock_balances GROUP BY 1, 2),
  ranked AS (
    SELECT l."skuId", l.mfg, l.n,
           greatest(0, sum(l.n) OVER (PARTITION BY l."skuId", l.prov) - coalesce(pb.q, 0)) AS excess,
           coalesce(sum(l.n) OVER (PARTITION BY l."skuId", l.prov ORDER BY l.mfg DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS newer
    FROM lots l LEFT JOIN prov_bal pb ON pb."skuId" = l."skuId" AND pb.provenance = l.prov
    WHERE l.n > 0
  ),
  dated_stock AS (
    SELECT "skuId", mfg, sum(n - least(n, greatest(0, excess - newer)))::int AS n
    FROM ranked GROUP BY 1, 2
    HAVING sum(n - least(n, greatest(0, excess - newer))) > 0
  )`

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

/** 'YYYY-MM' or null; anything else is refused. From after To is swapped. */
export function madeRange(from: string | null | undefined, to: string | null | undefined): { from: string | null; to: string | null } {
  const f = from?.trim() || null
  const t = to?.trim() || null
  if ((f && !MONTH.test(f)) || (t && !MONTH.test(t))) throw new Error('Pick a month (YYYY-MM).')
  return f && t && f > t ? { from: t, to: f } : { from: f, to: t }
}
