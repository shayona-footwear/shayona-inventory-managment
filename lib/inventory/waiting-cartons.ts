/**
 * Stocktake cartons waiting for the article master (owner, 9 Dec 2026; migration 0035).
 *
 * A sealed carton whose article + colour, or one of whose sizes, is not in the master is counted
 * anyway (lib/inventory/stocktake-carton.ts): the pairs per size are kept on the carton
 * ("waitingSizes"), nothing goes into stock. When the article / size is added, every path that adds
 * one calls resolvePendingScans, which calls `postWaitingCartons` in the same transaction: each
 * waiting carton of that code + colour whose sizes are all in the master now gets its stock
 * movements ('stocktake_carton', provenance 'carton', same idempotency keys as a carton counted at
 * once), so it is never counted twice and never has to be scanned again.
 */

import { sql } from 'drizzle-orm'
import type { Actor, DbOrTx } from '@/lib/db/types'
import { audit } from '@/lib/audit'
import { normalizeArticleValue } from '@/lib/article-utils'
import { mainLocationId } from './ledger'

const NORM = (col: unknown) => sql`upper(regexp_replace(btrim(${col}), '\\s+', ' ', 'g'))`
const J = (v: unknown) => JSON.stringify(v)

/** SQL: the pairs of a carton row `c` — posted, or still waiting. */
export const CARTON_PAIRS = sql`coalesce(c."postedPairs", (SELECT sum((w->>'pairs')::int) FROM jsonb_array_elements(c."waitingSizes") w), 0)`
/** SQL: carton row `c` is waiting for the article master. */
export const CARTON_WAITING = sql`(c."postedAt" IS NULL AND c."waitingSizes" IS NOT NULL)`

/**
 * Posts the waiting cartons of one code + colour whose sizes are all in the master now.
 * Run inside the transaction that added the article or size. Returns the cartons posted and those
 * still waiting (a size still missing).
 */
export async function postWaitingCartons(tx: DbOrTx, actor: Actor, articleCode: string, colourCode: string): Promise<{ posted: number; pairs: number; stillWaiting: number }> {
  const code = normalizeArticleValue(articleCode)
  const colour = normalizeArticleValue(colourCode)
  if (!code) return { posted: 0, pairs: 0, stillWaiting: 0 }
  // Each waiting carton with its sizes resolved to SKUs (null = still not in the master). One statement.
  const r = await tx.execute<{ id: number; label: string; sizes: Array<{ size: string; pairs: number; sku: number | null }> }>(sql`
    SELECT c.id, c."articleCode" || ' ' || c."colourCode" || ' ' || c."sizeFrom" || '–' || c."sizeTo" AS label,
           (SELECT json_agg(json_build_object('size', w->>'size', 'pairs', (w->>'pairs')::int,
                   'sku', (SELECT s.id FROM articles a JOIN article_sizes s ON s."articleId" = a.id AND s."sizeLabel" = w->>'size' AND s.active
                            WHERE ${NORM(sql`a."artCode"`)} = c."articleCode" AND ${NORM(sql`a."colorCode"`)} = c."colourCode" AND a.active
                            ORDER BY a.id LIMIT 1)))
              FROM jsonb_array_elements(c."waitingSizes") w) AS sizes
      FROM carton_receipts c
     WHERE c."articleCode" = ${code} AND c."colourCode" = ${colour} AND c.status = 'active' AND ${CARTON_WAITING}
     ORDER BY c.id
       FOR UPDATE OF c`)
  const ready = r.rows.filter((c) => (c.sizes ?? []).length > 0 && c.sizes.every((s) => s.sku != null))
  if (!ready.length) return { posted: 0, pairs: 0, stillWaiting: r.rows.length }

  const moves = ready.flatMap((c) => c.sizes.map((s) => ({ id: Number(c.id), sku: Number(s.sku), qty: Number(s.pairs) })))
  const skus = [...new Set(moves.map((m) => m.sku))].sort((x, y) => x - y)
  // Same per-SKU lock as box scans, billing and carton receiving.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(7301, x::int) FROM json_array_elements_text(${J(skus)}::json) x ORDER BY x::int`)
  const loc = await mainLocationId(tx)
  await tx.execute(sql`
    INSERT INTO stock_movements ("skuId", "locationId", provenance, quantity, "movementType", "sourceType", "sourceId", "idempotencyKey", "userId", reason)
    SELECT x.sku, ${loc}, 'carton', x.qty, 'stocktake_carton', 'carton_receipt', x.id::text, 'carton_receipt:' || x.id || ':' || x.sku, ${actor.id},
           'carton counted at stocktake (waited for the article master)'
      FROM json_to_recordset(${J(moves)}::json) AS x(id bigint, sku int, qty int)
    ON CONFLICT DO NOTHING`)
  const pairsOf = (c: (typeof ready)[number]) => c.sizes.reduce((n, s) => n + Number(s.pairs), 0)
  await tx.execute(sql`
    UPDATE carton_receipts c SET "postedAt" = now(), "postedPairs" = x.pairs
      FROM json_to_recordset(${J(ready.map((c) => ({ id: Number(c.id), pairs: pairsOf(c) })))}::json) AS x(id bigint, pairs int)
     WHERE c.id = x.id`)
  const pairs = ready.reduce((n, c) => n + pairsOf(c), 0)
  await audit(tx, {
    actor, action: 'carton.stocktake_waiting_posted', entityType: 'article_code', entityId: `${code}|${colour}`,
    after: { cartons: ready.map((c) => ({ id: Number(c.id), label: c.label, pairs: pairsOf(c) })), pairs },
  })
  return { posted: ready.length, pairs, stillWaiting: r.rows.length - ready.length }
}
