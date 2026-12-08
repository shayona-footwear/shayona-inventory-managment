// Read side of inventory (server only). Every figure is aggregated in SQL from the ledger
// (stock_movements) and its trigger-maintained balances (stock_balances); nothing is cached.
//
// Value at MRP: per SKU, pairs on hand × the average MRP of that SKU's scanned boxes
// (net of undone scans). Pairs of a SKU that has never been scanned with an MRP are "unvalued".

import { sql, type SQL } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { pgWordPattern } from '@/lib/search/word-match'
import { parseQr } from '@/lib/qr/parser'
import { DATED_STOCK, madeRange } from './dated-stock'

export const PAGE_SIZE = 50

/** made: pairs of this size made in the Made from / up to months (only when that filter is on). */
export interface StockSize { skuId: number; size: string; pairs: number; made?: number }

export interface StockVariant {
  articleId: number
  artName: string
  artCode: string
  color: string
  colorCode: string
  division: string
  active: boolean
  pairs: number
  value: number
  unvaluedPairs: number
  sizes: StockSize[]
  lastMovementAt: string | null
  /** Pairs made in the Made from / up to months (only when that filter is on). */
  made?: number
}

export interface StockFilters {
  search?: string
  division?: string
  /** Per-column filters (Inventory → Stock): "contains", ignoring case, spaces and dashes. */
  name?: string
  code?: string
  color?: string
  colorCode?: string
  /** Exact segment; "__blank__" = no segment. */
  segment?: string
  /** Default true: only variants whose pairs on hand are not zero. */
  inStockOnly?: boolean
  page?: number
  /** One variant only (detail view). */
  articleId?: number
  /** Made month range, 'YYYY-MM' (either end may be open): only variants with pairs made then (dated-stock.ts). */
  madeFrom?: string
  madeTo?: string
}

export interface StockSummary {
  pairs: number
  value: number
  unvaluedPairs: number
  variantsInStock: number
  sizesInStock: number
  negativeSizes: number
  waitingScans: number
  waitingPairs: number
  movementsToday: number
  /** Billed boxes that were never in stock (bill_scans 'unscanned_dispatch'). */
  unscannedDispatch: number
}

// Division: the variant's own division, else the catalogue brand ("SPARX" → "Sparx").
const DIVISION = sql`coalesce(nullif(a.division, ''), initcap(c.brand), '')`

/** Average MRP per SKU from scanned boxes and received cartons (net of undos). */
const AVG_MRP = (skuFilter: SQL) => sql`
  SELECT x."skuId", sum(x.quantity * x.mrp) / nullif(sum(x.quantity), 0) AS mrp
  FROM (
    SELECT m."skuId", m.quantity, e.mrp FROM stock_movements m
    JOIN scan_events e ON m."sourceType" = 'scan_event' AND e.id::text = m."sourceId"
    WHERE e.mrp IS NOT NULL AND m."movementType" <> 'provenance_transfer' AND ${skuFilter}
    UNION ALL
    SELECT m."skuId", m.quantity, c.mrp FROM stock_movements m
    JOIN carton_receipts c ON m."sourceType" = 'carton_receipt' AND c.id::text = m."sourceId"
    WHERE c.mrp IS NOT NULL AND ${skuFilter}
  ) x
  GROUP BY x."skuId"
  HAVING sum(x.quantity) > 0`

// Filters ignore case, spaces, dashes, underscores, slashes and dots (same as the screen's filters).
const squash = (v: unknown) => String(v ?? '').toLowerCase().replace(/[\s\-_/.]+/g, '').slice(0, 60)
const SQUASH_RE = '[[:space:]_/.-]+'
const likeEscape = (v: string) => v.replace(/[%_\\]/g, (m) => `\\${m}`)

/** One page of variants with their sizes, pairs and value. One query (the Made filter adds CTEs to it, not a query). */
export async function listStock(db: DbOrTx, f: StockFilters): Promise<{ rows: StockVariant[]; total: number; madeTotal?: number }> {
  const mr = madeRange(f.madeFrom, f.madeTo)
  const madeOn = Boolean(mr.from || mr.to)
  const fromD = mr.from ? `${mr.from}-01` : null
  const toD = mr.to ? `${mr.to}-01` : null
  const madeCtes = madeOn ? sql`${DATED_STOCK},
    made AS (SELECT "skuId", sum(n)::int AS m FROM dated_stock
             WHERE (${fromD}::date IS NULL OR mfg >= ${fromD}::date) AND (${toD}::date IS NULL OR mfg <= ${toD}::date) GROUP BY 1),` : sql``
  const madeSum = sql`coalesce(sum(made.m), 0)`
  const page = Math.max(0, Math.floor(f.page ?? 0))
  const q = (f.search ?? '').trim().slice(0, 60)
  const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`
  const inStockOnly = f.inStockOnly !== false
  // Searching "204": SS-204 (whole word in name or code) before SS-2040; otherwise alphabetical.
  const word = pgWordPattern(q)
  const rank = q ? sql`CASE WHEN a."artName" ~* ${word} OR a."artCode" ~* ${word} THEN 0 ELSE 1 END` : sql`0`
  const where = sql.join([
    sql`TRUE`,
    q ? sql`(a."artName" ILIKE ${like} OR a."artCode" ILIKE ${like} OR a.color ILIKE ${like} OR a."colorCode" ILIKE ${like})` : sql`TRUE`,
    f.division ? (f.division === '__blank__' ? sql`${DIVISION} = ''` : sql`${DIVISION} = ${f.division}`) : sql`TRUE`,
    ...([['name', sql`a."artName"`], ['code', sql`a."artCode"`], ['color', sql`a.color`], ['colorCode', sql`a."colorCode"`]] as const).map(([k, col]) => {
      const v = squash((f as Record<string, unknown>)[k])
      // Same rule as the screen: ignore case, spaces and dashes ("ss101" finds SS-101). % and _ are escaped.
      return v ? sql`regexp_replace(lower(${col}), ${SQUASH_RE}, '', 'g') LIKE ${'%' + likeEscape(v) + '%'}` : sql`TRUE`
    }),
    f.segment ? (f.segment === '__blank__' ? sql`a.segment IS NULL` : sql`lower(a.segment) = lower(${f.segment})`) : sql`TRUE`,
    f.articleId ? sql`a.id = ${f.articleId}` : sql`TRUE`,
  ], sql` AND `)
  const r = await db.execute<Record<string, unknown>>(sql`
    WITH ${madeCtes} bal AS (SELECT "skuId", sum(quantity)::int AS q, max("updatedAt") AS at FROM stock_balances GROUP BY 1),
    v AS (
      SELECT a.id, a."artName", a."artCode", a.color, a."colorCode", a.active, ${DIVISION} AS division,
             coalesce(sum(bal.q), 0)::int AS pairs, max(bal.at) AS at,
             count(*) OVER () AS total, ${rank} AS hit,
             ${madeOn ? sql`${madeSum}::int AS made, sum(${madeSum}) OVER ()::int AS "madeTotal"` : sql`NULL::int AS made, NULL::int AS "madeTotal"`}
      FROM articles a
      LEFT JOIN catalog_articles c ON c.id = a."catalogArticleId"
      JOIN article_sizes s ON s."articleId" = a.id
      LEFT JOIN bal ON bal."skuId" = s.id
      ${madeOn ? sql`LEFT JOIN made ON made."skuId" = s.id` : sql``}
      WHERE ${where}
      GROUP BY a.id, c.brand
      HAVING ${madeOn ? sql`${madeSum} > 0` : f.articleId ? sql`TRUE` : inStockOnly ? sql`coalesce(sum(bal.q), 0) <> 0 OR bool_or(bal.q <> 0)` : sql`a.active OR bool_or(bal.q <> 0)`}
      ORDER BY ${madeOn ? sql`${madeSum} DESC, ` : sql``}hit, a."artName", a."artCode", a.color, a.id
      LIMIT ${PAGE_SIZE} OFFSET ${page * PAGE_SIZE}
    ),
    sz AS (
      SELECT s.id AS "skuId", s."articleId", s."sizeLabel", s."sortOrder", coalesce(bal.q, 0) AS q, ${madeOn ? sql`coalesce(made.m, 0)` : sql`NULL::int`} AS made
      FROM article_sizes s JOIN v ON v.id = s."articleId" LEFT JOIN bal ON bal."skuId" = s.id ${madeOn ? sql`LEFT JOIN made ON made."skuId" = s.id` : sql``}
      WHERE s.active OR coalesce(bal.q, 0) <> 0
    ),
    mrp AS (${AVG_MRP(sql`m."skuId" IN (SELECT "skuId" FROM sz)`)})
    SELECT v.*,
      (SELECT json_agg(json_build_object('skuId', sz."skuId", 'size', sz."sizeLabel", 'pairs', sz.q, 'made', sz.made) ORDER BY sz."sortOrder", sz."sizeLabel")
         FROM sz WHERE sz."articleId" = v.id) AS sizes,
      (SELECT coalesce(sum(sz.q * mrp.mrp), 0) FROM sz JOIN mrp ON mrp."skuId" = sz."skuId" WHERE sz."articleId" = v.id AND sz.q > 0) AS value,
      (SELECT coalesce(sum(sz.q), 0) FROM sz LEFT JOIN mrp ON mrp."skuId" = sz."skuId" WHERE sz."articleId" = v.id AND sz.q > 0 AND mrp.mrp IS NULL)::int AS unvalued
    FROM v ORDER BY ${madeOn ? sql`v.made DESC, ` : sql``}v.hit, v."artName", v."artCode", v.color, v.id`)
  const rows = r.rows.map(toVariant)
  return madeOn ? { rows, total: Number(r.rows[0]?.total ?? 0), madeTotal: Number(r.rows[0]?.madeTotal ?? 0) } : { rows, total: Number(r.rows[0]?.total ?? 0) }
}

function toVariant(x: Record<string, unknown>): StockVariant {
  return {
    articleId: Number(x.id),
    artName: String(x.artName ?? ''),
    artCode: String(x.artCode ?? ''),
    color: String(x.color ?? ''),
    colorCode: String(x.colorCode ?? ''),
    division: String(x.division ?? ''),
    active: Boolean(x.active),
    pairs: Number(x.pairs ?? 0),
    value: Math.round(Number(x.value ?? 0) * 100) / 100,
    unvaluedPairs: Number(x.unvalued ?? 0),
    sizes: ((x.sizes as StockSize[] | null) ?? []).map((s) => ({ skuId: Number(s.skuId), size: String(s.size), pairs: Number(s.pairs), ...(s.made != null ? { made: Number(s.made) } : {}) })),
    lastMovementAt: x.at ? new Date(x.at as string).toISOString() : null,
    ...(x.made != null ? { made: Number(x.made) } : {}),
  }
}

/** Header figures for the inventory screen. One query (aggregates the whole ledger once). */
export async function stockSummary(db: DbOrTx): Promise<StockSummary> {
  const r = await db.execute<Record<string, unknown>>(sql`
    WITH bal AS (SELECT "skuId", sum(quantity)::int AS q FROM stock_balances GROUP BY 1),
    mrp AS (${AVG_MRP(sql`TRUE`)})
    SELECT
      (SELECT coalesce(sum(q), 0) FROM bal WHERE q > 0)::int AS pairs,
      (SELECT coalesce(sum(bal.q * mrp.mrp), 0) FROM bal JOIN mrp USING ("skuId") WHERE bal.q > 0) AS value,
      (SELECT coalesce(sum(bal.q), 0) FROM bal LEFT JOIN mrp USING ("skuId") WHERE bal.q > 0 AND mrp.mrp IS NULL)::int AS unvalued,
      (SELECT count(DISTINCT s."articleId") FROM bal JOIN article_sizes s ON s.id = bal."skuId" WHERE bal.q > 0)::int AS variants,
      (SELECT count(*) FROM bal WHERE q > 0)::int AS sizes,
      (SELECT count(*) FROM bal WHERE q < 0)::int AS negative,
      (SELECT count(*) FROM scan_events WHERE status = 'active' AND resolution <> 'resolved')::int AS waiting,
      (SELECT coalesce(sum(quantity), 0) FROM scan_events WHERE status = 'active' AND resolution <> 'resolved')::int AS waiting_pairs,
      (SELECT count(*) FROM stock_movements WHERE "createdAt" >= date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')::int AS today,
      (SELECT count(*) FROM bill_scans WHERE status = 'active' AND "stockSource" = 'unscanned_dispatch')::int AS dispatch`)
  const x = r.rows[0] ?? {}
  return {
    pairs: Number(x.pairs ?? 0),
    value: Math.round(Number(x.value ?? 0) * 100) / 100,
    unvaluedPairs: Number(x.unvalued ?? 0),
    variantsInStock: Number(x.variants ?? 0),
    sizesInStock: Number(x.sizes ?? 0),
    negativeSizes: Number(x.negative ?? 0),
    waitingScans: Number(x.waiting ?? 0),
    waitingPairs: Number(x.waiting_pairs ?? 0),
    movementsToday: Number(x.today ?? 0),
    unscannedDispatch: Number(x.dispatch ?? 0),
  }
}

export type MovementKind = 'scan' | 'received' | 'billed' | 'undo' | 'correction' | 'other'

export interface Movement {
  id: number
  at: string
  articleId: number
  artName: string
  artCode: string
  color: string
  colorCode: string
  size: string
  quantity: number
  kind: MovementKind
  movementType: string
  provenance: string
  userName: string
  reason: string | null
  mrp: number | null
  /**
   * Manufacturing date from the label behind the movement: 'YYYY-MM' (box label, MMYY) or
   * 'YYYY-MM-DD' (carton label date, which the owner calls MFG DATE). Null when there is no label
   * (hand count, correction, undo …).
   */
  made: string | null
  /** Supplier invoice no. (RV…) of a carton received in Purchases; the bill reference when it has none. */
  billRef: string | null
  /** A correction that has not been undone yet. */
  canUndo: boolean
  undone: boolean
}

export interface MovementFilters {
  kind?: MovementKind | 'all'
  articleId?: number
  userId?: string
  search?: string
  /** YYYY-MM-DD, India time, inclusive. */
  from?: string
  to?: string
  /** Keyset: return movements with id below this. */
  before?: number
  limit?: number
}

const KIND_TYPES: Record<Exclude<MovementKind, 'other'>, string[]> = {
  scan: ['stocktake_scan', 'stocktake_manual', 'stocktake_carton', 'legacy_import'],
  received: ['receipt'],
  billed: ['dispatch'],
  undo: ['reversal'],
  correction: ['adjustment'],
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** Newest first, keyset-paginated. One query. */
export async function listMovements(db: DbOrTx, f: MovementFilters): Promise<{ rows: Movement[]; hasMore: boolean }> {
  const limit = Math.min(Math.max(f.limit ?? PAGE_SIZE, 1), 200)
  const q = (f.search ?? '').trim().slice(0, 60)
  const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`
  const conds: SQL[] = [sql`TRUE`]
  if (f.kind && f.kind !== 'all') {
    conds.push(f.kind === 'other'
      ? sql`m."movementType" NOT IN ('stocktake_scan','stocktake_manual','stocktake_carton','legacy_import','receipt','dispatch','reversal','adjustment')`
      : sql`m."movementType" IN (SELECT json_array_elements_text(${JSON.stringify(KIND_TYPES[f.kind])}::json))`)
  }
  if (f.articleId) conds.push(sql`s."articleId" = ${f.articleId}`)
  if (f.userId) conds.push(sql`m."userId" = ${f.userId}`)
  if (q) conds.push(sql`(a."artName" ILIKE ${like} OR a."artCode" ILIKE ${like} OR a.color ILIKE ${like} OR a."colorCode" ILIKE ${like})`)
  if (f.from && DATE_RE.test(f.from)) conds.push(sql`m."createdAt" >= (${f.from}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'`)
  if (f.to && DATE_RE.test(f.to)) conds.push(sql`m."createdAt" < ((${f.to}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`)
  if (f.before) conds.push(sql`m.id < ${f.before}`)
  const r = await db.execute<Record<string, unknown>>(sql`
    SELECT m.id, m."createdAt", m."skuId", m.quantity, m."movementType", m.provenance, m.reason, m."sourceType",
           s."sizeLabel", s."articleId", a."artName", a."artCode", a.color, a."colorCode",
           coalesce(u.name, e."userName", '') AS "userName", coalesce(e.mrp, bs.mrp, cr.mrp) AS mrp,
           e."mfgYear", e."mfgMonth", bs."rawInput" AS "boxRaw", cr."rawInput" AS "cartonRaw", coalesce(nullif(pb."invoiceNo", ''), pb."refNo") AS "billRef",
           EXISTS (SELECT 1 FROM stock_movements r WHERE r."reversalOfId" = m.id) AS undone
    FROM stock_movements m
    JOIN article_sizes s ON s.id = m."skuId"
    JOIN articles a ON a.id = s."articleId"
    LEFT JOIN "user" u ON u.id = m."userId"
    LEFT JOIN scan_events e ON m."sourceType" = 'scan_event' AND e.id::text = m."sourceId"
    -- Billed box / carton behind the movement: CASE keeps the cast away from other source ids.
    LEFT JOIN bill_scans bs ON bs.id = CASE WHEN m."sourceType" = 'bill_scan' AND m."sourceId" ~ '^[0-9]+$' THEN m."sourceId"::bigint END
    LEFT JOIN carton_receipts cr ON cr.id = CASE WHEN m."sourceType" = 'carton_receipt' AND m."sourceId" ~ '^[0-9]+$' THEN m."sourceId"::bigint END
    LEFT JOIN purchase_bills pb ON pb.id = cr."billId"
    WHERE ${sql.join(conds, sql` AND `)}
    ORDER BY m.id DESC
    LIMIT ${limit + 1}`)
  const rows = r.rows.slice(0, limit).map((x): Movement => {
    const type = String(x.movementType)
    const kind: MovementKind = KIND_TYPES.scan.includes(type) ? 'scan' : type === 'receipt' ? 'received' : type === 'dispatch' ? 'billed' : type === 'reversal' ? 'undo' : type === 'adjustment' ? 'correction' : 'other'
    const undone = Boolean(x.undone)
    return {
      id: Number(x.id), at: new Date(x.createdAt as string).toISOString(),
      articleId: Number(x.articleId), artName: String(x.artName ?? ''), artCode: String(x.artCode ?? ''),
      color: String(x.color ?? ''), colorCode: String(x.colorCode ?? ''), size: String(x.sizeLabel ?? ''),
      quantity: Number(x.quantity), kind, movementType: type, provenance: String(x.provenance),
      userName: String(x.userName ?? ''), reason: (x.reason as string) ?? null, mrp: x.mrp != null ? Number(x.mrp) : null,
      made: madeOf(x), billRef: (x.billRef as string | null) ?? null,
      canUndo: kind === 'correction' && x.sourceType === 'adjustment' && !undone, undone,
    }
  })
  return { rows, hasMore: r.rows.length > limit }
}

/** Made date of a movement row: stored on the box scan, else read from the billed box or carton label. */
export function madeOf(x: Record<string, unknown>): string | null {
  const ym = (y: unknown, m: unknown) => (Number(y) > 2000 && Number(m) >= 1 && Number(m) <= 12 ? `${Number(y)}-${String(Number(m)).padStart(2, '0')}` : null)
  if (x.mfgYear != null) return ym(x.mfgYear, x.mfgMonth)
  if (typeof x.boxRaw === 'string') {
    const f = parseQr(x.boxRaw).fields
    return ym(f.mfgYear?.value, f.mfgMonth?.value)
  }
  if (typeof x.cartonRaw === 'string') {
    // A manual carton (damaged label) stores the one box scanned instead: its month.
    const f = parseQr(x.cartonRaw).fields
    const d = f.cartonDate?.value
    return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : ym(f.mfgYear?.value, f.mfgMonth?.value)
  }
  return null
}

/** Pairs on hand of one SKU at one location, all provenances. */
export async function skuBalance(db: DbOrTx, skuId: number, locationId: number): Promise<Record<string, number>> {
  const r = await db.execute<{ provenance: string; quantity: number }>(sql`
    SELECT provenance, quantity FROM stock_balances WHERE "skuId" = ${skuId} AND "locationId" = ${locationId}`)
  return Object.fromEntries(r.rows.map((x) => [x.provenance, Number(x.quantity)]))
}

export interface VariantDetail { variant: StockVariant | null; movements: Movement[]; hasMore: boolean }

export interface UnscannedDispatch {
  id: number
  at: string
  orderNumber: string
  articleCode: string
  colourCode: string
  size: string
  mrp: number | null
  artName: string | null
  color: string | null
  userName: string
  raw: string
}

/** Billed boxes that were never in stock, newest first (keyset). One query. */
export async function listUnscannedDispatch(db: DbOrTx, f: { before?: number; limit?: number } = {}): Promise<{ rows: UnscannedDispatch[]; hasMore: boolean }> {
  const limit = Math.min(Math.max(f.limit ?? PAGE_SIZE, 1), 200)
  const r = await db.execute<Record<string, unknown>>(sql`
    SELECT b.id, b."postedAt", b."orderNumber", b."articleCode", b."colourCode", b."sizeLabel", b.mrp, b."userName", b."rawInput",
           a."artName", a.color
    FROM bill_scans b
    LEFT JOIN article_sizes s ON s.id = b."skuId"
    LEFT JOIN articles a ON a.id = s."articleId"
    WHERE b.status = 'active' AND b."stockSource" = 'unscanned_dispatch' ${f.before ? sql`AND b.id < ${f.before}` : sql``}
    ORDER BY b.id DESC
    LIMIT ${limit + 1}`)
  return {
    hasMore: r.rows.length > limit,
    rows: r.rows.slice(0, limit).map((x) => ({
      id: Number(x.id), at: new Date(x.postedAt as string).toISOString(), orderNumber: String(x.orderNumber ?? ''),
      articleCode: String(x.articleCode ?? ''), colourCode: String(x.colourCode ?? ''), size: String(x.sizeLabel ?? ''),
      mrp: x.mrp != null ? Number(x.mrp) : null, artName: (x.artName as string) ?? null, color: (x.color as string) ?? null,
      userName: String(x.userName ?? ''), raw: String(x.rawInput ?? ''),
    })),
  }
}
