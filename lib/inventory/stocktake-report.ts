/**
 * Stocktake report (owner, 10 Dec 2026): the godown count per person, per hour and per day.
 * Opened from Stocktake → More → Reports (/dashboard).
 *
 *  - Counts exactly what the Stocktake screen counts: active box scans (1 pair each), pairs typed
 *    by hand, and sealed cartons (their pairs, waiting ones included). Undone scans are left out of
 *    every total and shown only as "Undone".
 *  - Days and hours are IST, by the time the scan reached the server (as the Stocktake "Today").
 *  - Admin, supervisor and accountant (stocktake.report.all) see everyone; anyone else only themself.
 *
 * Cost: ONE statement per report (the day + the 13 days before it, ranges on the "createdAt"
 * indexes of scan_events and carton_receipts). The Excel download adds one more for the rows.
 * Nothing is cached (scans change all day).
 */

import { sql, type SQL } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { CARTON_PAIRS, CARTON_WAITING } from './waiting-cartons'

export const TREND_DAYS = 14

export interface ReportPerson {
  /** userId, or "name:<name>" for a scan whose account was removed. */
  who: string
  name: string
  pairs: number
  /** Entries: each box, each by-hand entry and each sealed carton is one. */
  scans: number
  boxes: number
  manualPairs: number
  cartons: number
  cartonPairs: number
  /** Pairs whose article / size is not in the master yet (no stock until it is added). */
  missingPairs: number
  undone: number
  first: string | null
  last: string | null
  /** Clock hours with at least one scan. */
  busyHours: number
  /** Longest time between two scans, minutes, and when it ended (null with fewer than two scans). */
  longestGapMin: number | null
  gapEnd: string | null
}

export interface StocktakeReport {
  day: string
  /** true: everyone; false: only the person asking. */
  all: boolean
  people: ReportPerson[]
  /** Pairs and entries per person per IST clock hour (0–23) of `day`. */
  hours: Array<{ who: string; hour: number; pairs: number; scans: number }>
  /** Pairs and entries per person per day, the TREND_DAYS days ending on `day`. */
  days: Array<{ who: string; name: string; day: string; pairs: number; scans: number }>
}

export class ReportError extends Error {}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** A YYYY-MM-DD that is a real date, not in the future (IST), not before 2026. */
export function checkDay(day: string, today: string): string {
  if (!DAY_RE.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`)) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) {
    throw new ReportError('Choose a date.')
  }
  if (day > today) throw new ReportError('That date is in the future.')
  if (day < '2026-01-01') throw new ReportError('Choose a date from 2026.')
  return day
}

/** Every stocktake entry (box, by hand, sealed carton) made in [from, to), one row each. */
function entries(from: SQL, to: SQL, userId: string | null): SQL {
  const mineE = userId ? sql`AND e."userId" = ${userId}` : sql``
  const mineC = userId ? sql`AND c."userId" = ${userId}` : sql``
  return sql`
    SELECT coalesce(e."userId", 'name:' || e."userName") AS who, e."userName" AS name, e."createdAt" AS at, e.status,
           CASE WHEN e."entryType" = 'scan' THEN 'box' ELSE 'manual' END AS kind,
           CASE WHEN e."entryType" = 'scan' THEN 1 ELSE e.quantity END AS pairs,
           (e.resolution <> 'resolved') AS missing
      FROM scan_events e
     WHERE e.purpose = 'stocktake' AND e."createdAt" >= ${from} AND e."createdAt" < ${to} ${mineE}
    UNION ALL
    SELECT coalesce(c."userId", 'name:' || c."userName"), c."userName", c."createdAt", c.status,
           'carton', ${CARTON_PAIRS}, ${CARTON_WAITING}
      FROM carton_receipts c
     WHERE c.match = 'stocktake' AND c."createdAt" >= ${from} AND c."createdAt" < ${to} ${mineC}`
}

/** Midnight IST of a YYYY-MM-DD, as a timestamptz. */
const istMidnight = (day: string) => sql`(${day}::date::timestamp AT TIME ZONE 'Asia/Kolkata')`

export async function stocktakeReport(db: DbOrTx, opts: { day: string; userId: string | null }): Promise<StocktakeReport> {
  const start = istMidnight(opts.day)
  const end = sql`(${start} + interval '1 day')`
  const trendStart = sql`(${start} - interval '${sql.raw(String(TREND_DAYS - 1))} days')`
  const r = await db.execute<{ r: { people: ReportPerson[] | null; hours: StocktakeReport['hours'] | null; days: StocktakeReport['days'] | null } }>(sql`
    WITH ev AS MATERIALIZED (${entries(trendStart, end, opts.userId)}),
    d AS (SELECT * FROM ev WHERE at >= ${start}),
    gaps AS (
      SELECT DISTINCT ON (who) who, extract(epoch FROM gap)::int / 60 AS "longestGapMin", at AS "gapEnd"
        FROM (SELECT who, at, at - lag(at) OVER (PARTITION BY who ORDER BY at) AS gap FROM d WHERE status = 'active') g
       WHERE gap IS NOT NULL ORDER BY who, gap DESC),
    people AS (
      SELECT d.who, (array_agg(d.name ORDER BY d.at DESC))[1] AS name,
             coalesce(sum(d.pairs) FILTER (WHERE d.status = 'active'), 0)::int AS pairs,
             count(*) FILTER (WHERE d.status = 'active')::int AS scans,
             count(*) FILTER (WHERE d.status = 'active' AND d.kind = 'box')::int AS boxes,
             coalesce(sum(d.pairs) FILTER (WHERE d.status = 'active' AND d.kind = 'manual'), 0)::int AS "manualPairs",
             count(*) FILTER (WHERE d.status = 'active' AND d.kind = 'carton')::int AS cartons,
             coalesce(sum(d.pairs) FILTER (WHERE d.status = 'active' AND d.kind = 'carton'), 0)::int AS "cartonPairs",
             coalesce(sum(d.pairs) FILTER (WHERE d.status = 'active' AND d.missing), 0)::int AS "missingPairs",
             count(*) FILTER (WHERE d.status = 'voided')::int AS undone,
             min(d.at) FILTER (WHERE d.status = 'active') AS first,
             max(d.at) FILTER (WHERE d.status = 'active') AS last,
             count(DISTINCT date_trunc('hour', d.at AT TIME ZONE 'Asia/Kolkata')) FILTER (WHERE d.status = 'active')::int AS "busyHours"
        FROM d GROUP BY d.who)
    SELECT json_build_object(
      'people', (SELECT json_agg(json_build_object(
                   'who', p.who, 'name', p.name, 'pairs', p.pairs, 'scans', p.scans, 'boxes', p.boxes, 'manualPairs', p."manualPairs",
                   'cartons', p.cartons, 'cartonPairs', p."cartonPairs", 'missingPairs', p."missingPairs", 'undone', p.undone,
                   'first', p.first, 'last', p.last, 'busyHours', p."busyHours", 'longestGapMin', g."longestGapMin", 'gapEnd', g."gapEnd")
                   ORDER BY lower(p.name), p.who)
                  FROM people p LEFT JOIN gaps g ON g.who = p.who),
      'hours', (SELECT json_agg(h ORDER BY h.hour, h.who) FROM (
                  SELECT who, extract(hour FROM at AT TIME ZONE 'Asia/Kolkata')::int AS hour, sum(pairs)::int AS pairs, count(*)::int AS scans
                    FROM d WHERE status = 'active' GROUP BY 1, 2) h),
      'days', (SELECT json_agg(x ORDER BY x.day, x.who) FROM (
                  SELECT who, (array_agg(name ORDER BY at DESC))[1] AS name, to_char(at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day,
                         sum(pairs)::int AS pairs, count(*)::int AS scans
                    FROM ev WHERE status = 'active' GROUP BY who, 3) x)
    ) AS r`)
  const raw = r.rows[0]?.r ?? { people: null, hours: null, days: null }
  const iso = (v: string | null) => (v ? new Date(v).toISOString() : null)
  return {
    day: opts.day,
    all: opts.userId == null,
    people: (raw.people ?? []).map((p) => ({ ...p, name: String(p.name ?? ''), first: iso(p.first), last: iso(p.last), gapEnd: iso(p.gapEnd), longestGapMin: p.longestGapMin == null ? null : Number(p.longestGapMin) })),
    hours: raw.hours ?? [],
    days: raw.days ?? [],
  }
}

export interface ReportRow {
  at: string; name: string; kind: 'box' | 'manual' | 'carton'; article: string; colour: string; size: string
  pairs: number; area: string; status: 'active' | 'voided'; missing: boolean
}

/** Every entry of the day, newest last (Excel). One statement, at most 20,000 rows. */
export async function stocktakeReportRows(db: DbOrTx, opts: { day: string; userId: string | null }): Promise<ReportRow[]> {
  const start = istMidnight(opts.day)
  const end = sql`(${start} + interval '1 day')`
  const mineE = opts.userId ? sql`AND e."userId" = ${opts.userId}` : sql``
  const mineC = opts.userId ? sql`AND c."userId" = ${opts.userId}` : sql``
  const r = await db.execute<ReportRow & Record<string, unknown>>(sql`
    SELECT * FROM (
      SELECT e."createdAt" AS at, e."userName" AS name, CASE WHEN e."entryType" = 'scan' THEN 'box' ELSE 'manual' END AS kind,
             coalesce(e."articleCode", '') AS article, coalesce(e."colourCode", '') AS colour, coalesce(e."sizeLabel", '') AS size,
             CASE WHEN e."entryType" = 'scan' THEN 1 ELSE e.quantity END AS pairs, coalesce(e.flag, '') AS area, e.status,
             (e.resolution <> 'resolved') AS missing
        FROM scan_events e WHERE e.purpose = 'stocktake' AND e."createdAt" >= ${start} AND e."createdAt" < ${end} ${mineE}
      UNION ALL
      SELECT c."createdAt", c."userName", 'carton', c."articleCode", c."colourCode", c."sizeFrom" || '–' || c."sizeTo",
             ${CARTON_PAIRS}, coalesce(c.flag, ''), c.status, ${CARTON_WAITING}
        FROM carton_receipts c WHERE c.match = 'stocktake' AND c."createdAt" >= ${start} AND c."createdAt" < ${end} ${mineC}
    ) x ORDER BY at LIMIT 20000`)
  return r.rows.map((x) => ({ ...x, at: new Date(x.at).toISOString(), pairs: Number(x.pairs), missing: Boolean(x.missing) }))
}
