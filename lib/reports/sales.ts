// Reports → Sales (owner, 27 Nov 2026; design: the redesign canvas, "Reports → Sales"). Server only.
// docs/architecture/reports.md.
//
// Every amount is the grand total SAVED on the bill (sale_bills, frozen when billed): after
// discount, with GST, rounded — the number printed on the bill. Nothing is re-priced.
//   • Active bills only. A cancelled bill whose number was issued again (edited / billed again)
//     is not a cancellation; one whose number is gone is listed under "Cancelled".
//   • Split by division / article: each bill's total is shared over its lines by MRP × pairs
//     (line and bill discounts are the same % on every line, so this is exact); the last line
//     takes the rounding, so the lines of a bill add up to the bill to the paisa.
//   • Who: walk-in (no party) → retailer shop order → the order's salesman → direct bill → none.
// ONE query per screen load (both periods, all cards); a second one only for "all retailers".

import { sql, type SQL } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import type { PeriodRange } from './periods'

const TODAY = sql`(now() AT TIME ZONE 'Asia/Kolkata')::date`

export const WHO_FIXED = { shop: 'Retailer shop', direct: 'Direct bills', walkin: 'Walk-in', none: 'No salesman' } as const
export const OTHER_DIVISION = '__other'

/** Day / region filter value for parties with none set. */
export const NOT_SET = '__none'
/** Day / region key of walk-in bills (no party, so no day or region). */
export const WALKIN_KEY = '__walkin'

export interface SalesFilters {
  /** '' = everyone; 'u:<user id>' = that salesman; or one of WHO_FIXED's keys. */
  who?: string
  /** '' = all; a division name; OTHER_DIVISION = articles without a division. */
  division?: string
  /** '' = all; the party's visit day (Monday…); NOT_SET = parties with no day. */
  day?: string
  /** '' = all; the party's area (= region, owner 3 Dec 2026), any case; NOT_SET = no area. */
  region?: string
}

export function cleanFilters(f: { who?: string | null; division?: string | null; day?: string | null; region?: string | null }): Required<SalesFilters> {
  const who = String(f.who ?? '').trim().slice(0, 120)
  const division = String(f.division ?? '').trim().slice(0, 60)
  const day = String(f.day ?? '').trim().slice(0, 20)
  const region = String(f.region ?? '').trim().slice(0, 80)
  return { who: who === '' || who in WHO_FIXED || /^u:[\w-]+$/.test(who) ? who : '', division, day, region }
}

/** The party's day and region as the report groups them (any case / spaces in the master). */
const PARTY_DAY = sql`initcap(lower(btrim(coalesce(rr.day, ''))))`
const PARTY_REGION_KEY = sql`lower(btrim(coalesce(rr.area, '')))`
/** True when party `rr` matches the day / region filters (walk-in, rr NULL, matches only "all"). */
function partyFilter(f: Required<SalesFilters>): SQL {
  return sql`(${f.day} = '' OR (rr.id IS NOT NULL AND (CASE WHEN ${f.day} = ${NOT_SET} THEN ${PARTY_DAY} = '' ELSE ${PARTY_DAY} = initcap(lower(btrim(${f.day}))) END)))
    AND (${f.region} = '' OR (rr.id IS NOT NULL AND (CASE WHEN ${f.region} = ${NOT_SET} THEN ${PARTY_REGION_KEY} = '' ELSE ${PARTY_REGION_KEY} = lower(btrim(${f.region})) END)))`
}

export interface Totals { amt: number; bills: number; pairs: number; retailers: number }
export interface SalesReport {
  cur: Totals
  prev: Totals
  days: Array<{ day: string; amt: number; bills: number }>
  kinds: Array<{ kind: 'intra_state' | 'inter_state' | 'untaxed' | 'walkin'; amt: number; bills: number }>
  divisions: Array<{ division: string; amt: number; pairs: number }>
  /** By the party's visit day: key = day name, '' = not set, WALKIN_KEY = walk-in bills. */
  visitDays: GroupRow[]
  /** By the party's area (region): key = lower-case area, label as typed in the master. */
  regions: GroupRow[]
  who: Array<{ who: string; name: string; amt: number; bills: number; pairs: number; prevAmt: number }>
  articles: Array<{ code: string; division: string; amt: number; pairs: number }>
  retailers: RetailerRow[]
  lapsed: { count: number; rows: Array<{ retailerId: string; name: string; area: string; prevAmt: number }> }
  cancelled: { count: number; amt: number; rows: Array<{ billNo: string; billDate: string; party: string; amt: number; reason: string; by: string }> }
  /** Credit notes dated in the period (amount with GST). null when a division is chosen: notes have no division. */
  creditNotes: { count: number; amt: number } | null
}
export interface GroupRow { key: string; label: string; amt: number; bills: number; pairs: number; retailers: number; prevAmt: number }
export interface RetailerRow {
  retailerId: string; name: string; area: string; city: string; day: string
  bills: number; pairs: number; amt: number; prevAmt: number
  owesPaise: number; over90Paise: number; oldestDays: number | null
}

const num = (v: unknown) => Number(v ?? 0) || 0

/** The bills and lines both periods read (CTE list, no leading WITH). */
function base(r: PeriodRange, f: Required<SalesFilters>): SQL {
  return sql`
    s AS (
      SELECT s.id, s."orderId", s."billDate", s."retailerId", s."grandTotalPaise" AS total, s."totalQty" AS qty,
        CASE WHEN s."retailerId" IS NULL THEN 'walkin' ELSE s."taxType" END AS kind,
        (s."billDate" BETWEEN ${r.from}::date AND ${r.to}::date) AS cur,
        CASE WHEN s."retailerId" IS NULL THEN 'walkin' WHEN o.source = 'retailer' THEN 'shop'
             WHEN o."salesmanId" IS NOT NULL THEN 'u:' || o."salesmanId" WHEN s.source = 'direct' THEN 'direct' ELSE 'none' END AS who,
        CASE WHEN rr.id IS NULL THEN ${WALKIN_KEY} ELSE ${PARTY_DAY} END AS pday,
        CASE WHEN rr.id IS NULL THEN ${WALKIN_KEY} ELSE ${PARTY_REGION_KEY} END AS pregion,
        btrim(coalesce(rr.area, '')) AS "regionLabel"
      FROM sale_bills s JOIN orders o ON o.id = s."orderId" LEFT JOIN retailers rr ON rr.id = s."retailerId"
      WHERE s.status = 'active'
        AND (s."billDate" BETWEEN ${r.from}::date AND ${r.to}::date OR s."billDate" BETWEEN ${r.prevFrom}::date AND ${r.prevTo}::date)
        AND ${partyFilter(f)}
    ), sw AS (
      SELECT * FROM s WHERE ${f.who} = '' OR who = ${f.who}
    ), l0 AS (
      SELECT sw.id AS bill, l.id AS lid, upper(btrim(l."artNumber")) AS code, l.qty, (l.mrp * l.qty) AS wt, sw.total
      FROM sw JOIN bill_lines l ON l."orderId" = sw."orderId" WHERE l.qty > 0
    ), l1 AS (
      SELECT *, sum(wt) OVER (PARTITION BY bill) AS tw,
        row_number() OVER (PARTITION BY bill ORDER BY lid) AS rn, count(*) OVER (PARTITION BY bill) AS cnt
      FROM l0
    ), l2 AS (
      SELECT *, CASE WHEN tw > 0 THEN round(total * wt / tw)::bigint ELSE 0 END AS ra FROM l1
    ), ln AS (
      SELECT bill, code, qty,
        (CASE WHEN rn = cnt THEN total - coalesce(sum(ra) OVER (PARTITION BY bill ORDER BY rn ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)
              ELSE ra END)::bigint AS amt
      FROM l2
      UNION ALL -- a bill without lines (should not happen) still counts, as one line with no article
      SELECT sw.id, '', sw.qty, sw.total::bigint FROM sw WHERE NOT EXISTS (SELECT 1 FROM l0 WHERE l0.bill = sw.id)
    ), dv AS (
      SELECT x.code, coalesce((
        SELECT coalesce(nullif(a.division, ''), initcap(c.brand)) FROM articles a LEFT JOIN catalog_articles c ON c.id = a."catalogArticleId"
        WHERE upper(btrim(a."artCode")) = x.code
        ORDER BY (coalesce(nullif(a.division, ''), c.brand) IS NULL), a.active DESC, a.id LIMIT 1), '') AS division
      FROM (SELECT DISTINCT code FROM ln) x
    ), lf AS (
      SELECT ln.bill, ln.code, ln.qty, ln.amt, dv.division, sw.cur, sw.who, sw.kind, sw."retailerId", sw."billDate", sw.pday, sw.pregion, sw."regionLabel"
      FROM ln JOIN sw ON sw.id = ln.bill JOIN dv ON dv.code = ln.code
      WHERE ${f.division} = '' OR (${f.division} = ${OTHER_DIVISION} AND dv.division = '') OR dv.division = ${f.division}
    ), bf AS (
      SELECT bill, cur, who, kind, "retailerId", "billDate", pday, pregion, "regionLabel", sum(amt)::bigint AS amt, sum(qty)::int AS qty
      FROM lf GROUP BY bill, cur, who, kind, "retailerId", "billDate", pday, pregion, "regionLabel"
    ), rt AS (
      SELECT "retailerId",
        coalesce(sum(amt) FILTER (WHERE cur), 0) AS amt, coalesce(sum(amt) FILTER (WHERE NOT cur), 0) AS "prevAmt",
        count(*) FILTER (WHERE cur) AS bills, coalesce(sum(qty) FILTER (WHERE cur), 0) AS pairs
      FROM bf WHERE "retailerId" IS NOT NULL GROUP BY "retailerId"
    )`
}

/** One retailer row as JSON (name, area, what they owe now, how much is over 90 days). */
const RETAILER_JSON = sql`json_build_object(
  'retailerId', rt."retailerId", 'name', r."partyName", 'area', btrim(coalesce(r.area, '')), 'city', btrim(coalesce(r.city, '')),
  'day', initcap(lower(btrim(coalesce(r.day, '')))),
  'bills', rt.bills, 'pairs', rt.pairs, 'amt', rt.amt, 'prevAmt', rt."prevAmt",
  'owesPaise', coalesce(b."balancePaise", 0),
  'over90Paise', (SELECT coalesce(sum(oi."openPaise"), 0) FROM party_open_items oi WHERE oi."retailerId" = rt."retailerId" AND oi.side = 'debit' AND ${TODAY} - oi."entryDate" > 90),
  'oldestDays', (SELECT ${TODAY} - min(oi."entryDate") FROM party_open_items oi WHERE oi."retailerId" = rt."retailerId" AND oi.side = 'debit'))`

/** The whole Sales tab for a period and its comparison period. 1 query. */
export async function salesReport(db: DbOrTx, r: PeriodRange, filters: SalesFilters = {}): Promise<SalesReport> {
  const f = cleanFilters(filters)
  const row = (await db.execute<{ j: Record<string, unknown> }>(sql`
    WITH ${base(r, f)},
    cx AS ( -- cancelled bills of the period whose number was not issued again
      SELECT s."billNo", s."billDate", coalesce(rr."partyName", nullif(s."customerName", ''), 'Walk-in') AS party, s."grandTotalPaise" AS amt,
        coalesce(s."cancelReason", '') AS reason, coalesce(u.name, '') AS "by"
      FROM sale_bills s JOIN orders o ON o.id = s."orderId"
      LEFT JOIN retailers rr ON rr.id = s."retailerId" LEFT JOIN "user" u ON u.id = s."cancelledBy"
      WHERE s.status = 'cancelled' AND s."billDate" BETWEEN ${r.from}::date AND ${r.to}::date
        AND NOT EXISTS (SELECT 1 FROM sale_bills a WHERE a."billNo" = s."billNo" AND a.status = 'active')
        AND (${f.who} = '' OR ${f.who} = CASE WHEN s."retailerId" IS NULL THEN 'walkin' WHEN o.source = 'retailer' THEN 'shop'
             WHEN o."salesmanId" IS NOT NULL THEN 'u:' || o."salesmanId" WHEN s.source = 'direct' THEN 'direct' ELSE 'none' END)
        AND ${partyFilter(f)}
    ), grp AS ( -- by visit day and by region, both periods
      SELECT 'day' AS dim, pday AS key, '' AS label, amt, qty, cur, "retailerId" FROM bf
      UNION ALL
      SELECT 'region', pregion, "regionLabel", amt, qty, cur, "retailerId" FROM bf
    ), grp2 AS (
      SELECT dim, key, max(label) AS label,
        coalesce(sum(amt) FILTER (WHERE cur), 0) AS amt, count(*) FILTER (WHERE cur) AS bills, coalesce(sum(qty) FILTER (WHERE cur), 0) AS pairs,
        count(DISTINCT "retailerId") FILTER (WHERE cur) AS retailers, coalesce(sum(amt) FILTER (WHERE NOT cur), 0) AS "prevAmt"
      FROM grp GROUP BY dim, key
    )
    SELECT json_build_object(
      'cur',  (SELECT json_build_object('amt', coalesce(sum(amt), 0), 'bills', count(*), 'pairs', coalesce(sum(qty), 0), 'retailers', count(DISTINCT "retailerId")) FROM bf WHERE cur),
      'prev', (SELECT json_build_object('amt', coalesce(sum(amt), 0), 'bills', count(*), 'pairs', coalesce(sum(qty), 0), 'retailers', count(DISTINCT "retailerId")) FROM bf WHERE NOT cur),
      'days', (SELECT coalesce(json_agg(d ORDER BY d.day), '[]') FROM (
                SELECT "billDate"::text AS day, sum(amt) AS amt, count(*) AS bills FROM bf WHERE cur GROUP BY "billDate") d),
      'kinds', (SELECT coalesce(json_agg(k ORDER BY k.amt DESC), '[]') FROM (
                SELECT kind, sum(amt) AS amt, count(*) AS bills FROM bf WHERE cur GROUP BY kind) k),
      'divisions', (SELECT coalesce(json_agg(d ORDER BY d.amt DESC), '[]') FROM (
                SELECT division, sum(amt) AS amt, sum(qty) AS pairs FROM lf WHERE cur GROUP BY division) d),
      'visitDays', (SELECT coalesce(json_agg(g), '[]') FROM grp2 g WHERE g.dim = 'day'),
      'regions', (SELECT coalesce(json_agg(g ORDER BY g.amt DESC, g."prevAmt" DESC), '[]') FROM grp2 g WHERE g.dim = 'region'),
      'who', (SELECT coalesce(json_agg(w ORDER BY w.amt DESC), '[]') FROM (
                SELECT bf.who, coalesce(u.name, '') AS name,
                  coalesce(sum(amt) FILTER (WHERE cur), 0) AS amt, count(*) FILTER (WHERE cur) AS bills,
                  coalesce(sum(qty) FILTER (WHERE cur), 0) AS pairs, coalesce(sum(amt) FILTER (WHERE NOT cur), 0) AS "prevAmt"
                FROM bf LEFT JOIN "user" u ON bf.who = 'u:' || u.id GROUP BY bf.who, u.name) w),
      'articles', (SELECT coalesce(json_agg(a ORDER BY a.amt DESC), '[]') FROM (
                SELECT code, division, sum(amt) AS amt, sum(qty) AS pairs FROM lf WHERE cur AND code <> '' GROUP BY code, division ORDER BY sum(amt) DESC LIMIT 10) a),
      'retailers', (SELECT coalesce(json_agg(${RETAILER_JSON} ORDER BY rt.amt DESC, r."partyName"), '[]') FROM (
                SELECT * FROM rt WHERE amt > 0 ORDER BY amt DESC LIMIT 10) rt
                JOIN retailers r ON r.id = rt."retailerId" LEFT JOIN party_balances b ON b."retailerId" = rt."retailerId"),
      'lapsed', json_build_object(
                'count', (SELECT count(*) FROM rt WHERE amt = 0 AND "prevAmt" > 0),
                'rows', (SELECT coalesce(json_agg(json_build_object('retailerId', x."retailerId", 'name', r."partyName",
                          'area', coalesce(nullif(btrim(r.area), ''), r.city, ''), 'prevAmt', x."prevAmt") ORDER BY x."prevAmt" DESC), '[]')
                        FROM (SELECT * FROM rt WHERE amt = 0 AND "prevAmt" > 0 ORDER BY "prevAmt" DESC LIMIT 50) x JOIN retailers r ON r.id = x."retailerId")),
      'cancelled', json_build_object(
                'count', (SELECT count(*) FROM cx), 'amt', (SELECT coalesce(sum(amt), 0) FROM cx),
                'rows', (SELECT coalesce(json_agg(json_build_object('billNo', c."billNo", 'billDate', c."billDate"::text, 'party', c.party,
                          'amt', c.amt, 'reason', c.reason, 'by', c."by") ORDER BY c."billDate" DESC, c."billNo" DESC), '[]')
                        FROM (SELECT * FROM cx ORDER BY "billDate" DESC LIMIT 50) c)),
      'creditNotes', CASE WHEN ${f.division} <> '' THEN NULL ELSE (
                SELECT json_build_object('count', count(*), 'amt', coalesce(sum(n."totalPaise"), 0))
                FROM credit_notes n LEFT JOIN sale_bills sb ON sb.id = n."saleBillId" LEFT JOIN orders o ON o.id = sb."orderId"
                LEFT JOIN retailers rr ON rr.id = n."retailerId"
                WHERE n.status = 'active' AND n."noteDate" BETWEEN ${r.from}::date AND ${r.to}::date AND ${partyFilter(f)}
                  AND (${f.who} = '' OR ${f.who} = CASE WHEN sb.id IS NULL THEN NULL WHEN o.source = 'retailer' THEN 'shop'
                       WHEN o."salesmanId" IS NOT NULL THEN 'u:' || o."salesmanId" WHEN sb.source = 'direct' THEN 'direct' ELSE 'none' END)) END
    ) AS j`)).rows[0]?.j ?? {}
  return toReport(row)
}

/** Every retailer who bought in the period (for "Show all" and its search). 1 query, at most 2000 rows. */
export async function salesRetailers(db: DbOrTx, r: PeriodRange, filters: SalesFilters = {}): Promise<RetailerRow[]> {
  const f = cleanFilters(filters)
  const row = (await db.execute<{ j: unknown[] }>(sql`
    WITH ${base(r, f)}
    SELECT coalesce(json_agg(${RETAILER_JSON} ORDER BY rt.amt DESC, r."partyName"), '[]') AS j
    FROM (SELECT * FROM rt WHERE amt > 0 ORDER BY amt DESC LIMIT 2000) rt
    JOIN retailers r ON r.id = rt."retailerId" LEFT JOIN party_balances b ON b."retailerId" = rt."retailerId"`)).rows[0]?.j ?? []
  return (row as Record<string, unknown>[]).map(toRetailer)
}

const totals = (t: unknown): Totals => {
  const x = (t ?? {}) as Record<string, unknown>
  return { amt: num(x.amt), bills: num(x.bills), pairs: num(x.pairs), retailers: num(x.retailers) }
}
const toRetailer = (x: Record<string, unknown>): RetailerRow => ({
  retailerId: String(x.retailerId), name: String(x.name ?? ''), area: String(x.area ?? ''), city: String(x.city ?? ''), day: String(x.day ?? ''),
  bills: num(x.bills), pairs: num(x.pairs), amt: num(x.amt), prevAmt: num(x.prevAmt),
  owesPaise: num(x.owesPaise), over90Paise: num(x.over90Paise), oldestDays: x.oldestDays == null ? null : num(x.oldestDays),
})
const list = (v: unknown) => (Array.isArray(v) ? v : []) as Record<string, unknown>[]

const DAY_ORDER = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
/** A day / region group; label: the day name, the area as typed, "Not set" or "Walk-in". */
function group(g: Record<string, unknown>): GroupRow {
  const key = String(g.key ?? '')
  const label = key === WALKIN_KEY ? 'Walk-in (no party)' : key === '' ? 'Not set' : String(g.label || key)
  return { key, label, amt: num(g.amt), bills: num(g.bills), pairs: num(g.pairs), retailers: num(g.retailers), prevAmt: num(g.prevAmt) }
}
/** Monday … Sunday, then other words typed as a day, then Not set, then Walk-in. */
function sortDays(rows: GroupRow[]): GroupRow[] {
  const rank = (k: string) => (k === WALKIN_KEY ? 101 : k === '' ? 100 : DAY_ORDER.includes(k) ? DAY_ORDER.indexOf(k) : 50)
  return rows.sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key))
}

function toReport(j: Record<string, unknown>): SalesReport {
  const lapsed = (j.lapsed ?? {}) as Record<string, unknown>
  const cancelled = (j.cancelled ?? {}) as Record<string, unknown>
  const cn = j.creditNotes as Record<string, unknown> | null | undefined
  return {
    cur: totals(j.cur), prev: totals(j.prev),
    days: list(j.days).map((d) => ({ day: String(d.day), amt: num(d.amt), bills: num(d.bills) })),
    kinds: list(j.kinds).map((k) => ({ kind: String(k.kind) as SalesReport['kinds'][number]['kind'], amt: num(k.amt), bills: num(k.bills) })),
    divisions: list(j.divisions).map((d) => ({ division: String(d.division ?? ''), amt: num(d.amt), pairs: num(d.pairs) })),
    visitDays: sortDays(list(j.visitDays).map(group)),
    regions: list(j.regions).map(group),
    who: list(j.who).filter((w) => num(w.amt) > 0 || num(w.prevAmt) > 0).map((w) => {
      const key = String(w.who)
      return { who: key, name: key.startsWith('u:') ? String(w.name || 'Salesman (removed)') : WHO_FIXED[key as keyof typeof WHO_FIXED] ?? key,
        amt: num(w.amt), bills: num(w.bills), pairs: num(w.pairs), prevAmt: num(w.prevAmt) }
    }),
    articles: list(j.articles).map((a) => ({ code: String(a.code), division: String(a.division ?? ''), amt: num(a.amt), pairs: num(a.pairs) })),
    retailers: list(j.retailers).map(toRetailer),
    lapsed: { count: num(lapsed.count), rows: list(lapsed.rows).map((x) => ({ retailerId: String(x.retailerId), name: String(x.name ?? ''), area: String(x.area ?? ''), prevAmt: num(x.prevAmt) })) },
    cancelled: {
      count: num(cancelled.count), amt: num(cancelled.amt),
      rows: list(cancelled.rows).map((c) => ({ billNo: String(c.billNo), billDate: String(c.billDate), party: String(c.party ?? ''), amt: num(c.amt), reason: String(c.reason ?? ''), by: String(c.by ?? '') })),
    },
    creditNotes: cn ? { count: num(cn.count), amt: num(cn.amt) } : null,
  }
}

export interface FilterChoices { salesmen: Array<{ id: string; name: string }>; regions: string[] }

/** Filter lists: salesmen (users with the salesman role) and the areas typed on parties. 1 query. */
export async function filterChoices(db: DbOrTx): Promise<FilterChoices> {
  const j = (await db.execute<{ j: { salesmen: Array<{ id: string; name: string }> | null; regions: string[] | null } }>(sql`
    SELECT json_build_object(
      'salesmen', (SELECT json_agg(json_build_object('id', id, 'name', coalesce(nullif(name, ''), email)) ORDER BY coalesce(nullif(name, ''), email))
                   FROM "user" WHERE role ILIKE '%salesman%'),
      'regions', (SELECT json_agg(label ORDER BY lower(label)) FROM (
                   SELECT min(btrim(area)) AS label FROM retailers WHERE btrim(coalesce(area, '')) <> '' GROUP BY lower(btrim(area))) x)
    ) AS j`)).rows[0]?.j
  return { salesmen: (j?.salesmen ?? []).map((x) => ({ id: `u:${x.id}`, name: String(x.name) })), regions: (j?.regions ?? []).map(String) }
}
