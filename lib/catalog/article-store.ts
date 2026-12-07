// Article master writes shared by Master → Articles (app/actions/articles.ts) and the Warehouse
// Scanner's sealed cartons (lib/inventory/stocktake-carton.ts). Server only.

import { eq, inArray, sql } from 'drizzle-orm'
import { articleColors, articles, articleScanLinks, articleSizes } from '@/lib/db/schema'
import type { Actor, Tx } from '@/lib/db/types'
import { audit } from '@/lib/audit'
import { normalizeArticleName, normalizeArticleValue } from '@/lib/article-utils'
import { sizeSortOrders, sortSizes } from '@/lib/catalog/sizes'
import { SEGMENTS } from '@/lib/catalog/assortments'
import { resolvePendingScans } from '@/lib/inventory/scan-service'
import { bumpCatalogueVersion } from '@/lib/catalog/version'

const NORM = (col: unknown) => sql`upper(regexp_replace(btrim(${col}), '\\s+', ' ', 'g'))`

/** Attach a variant to its article-code record (catalog_articles), creating it if needed. */
export async function ensureCatalogArticle(tx: Tx, articleId: number, artCode: string, artName: string, source: 'manual' | 'import' | 'scan_dialog') {
  if (!artCode) return
  await tx.execute(sql`
    WITH c AS (
      INSERT INTO catalog_articles ("artCode", "artName", source) VALUES (${artCode}, ${artName}, ${source})
      ON CONFLICT ("artCode") DO UPDATE SET "updatedAt" = catalog_articles."updatedAt"
      RETURNING id)
    UPDATE articles SET "catalogArticleId" = (SELECT id FROM c) WHERE id = ${articleId}`)
}

/**
 * Make the article's active sizes equal `labels`. Existing size rows (SKUs) keep their ids:
 * missing labels are added, removed labels are deactivated — never deleted, because the
 * stock ledger references them.
 */
export async function syncSizes(tx: Tx, articleId: number, labels: string[]) {
  const sorted = sortSizes([...new Set(labels.map((l) => l.trim()).filter(Boolean))])
  const order = sizeSortOrders(sorted)
  const existing = await tx.select().from(articleSizes).where(eq(articleSizes.articleId, articleId))
  for (const label of sorted) {
    const row = existing.find((r) => r.sizeLabel === label)
    const sortOrder = order.get(label)!
    if (row) {
      if (!row.active || row.sortOrder !== sortOrder) await tx.update(articleSizes).set({ active: true, sortOrder }).where(eq(articleSizes.id, row.id))
    } else {
      await tx.insert(articleSizes).values({ articleId, sizeLabel: label, sortOrder })
    }
  }
  const stale = existing.filter((r) => r.active && !sorted.includes(r.sizeLabel)).map((r) => r.id)
  if (stale.length) await tx.update(articleSizes).set({ active: false }).where(inArray(articleSizes.id, stale))
}

/**
 * Segment suggested by the last letter of an article code (owner, 7 Dec 2026). In the master
 * G = Gents (550 of 550 codes), L = Ladies (321 of 322), B and C = Kids; other letters: none.
 * Only a suggestion on screen — the person confirms or changes it.
 */
export function segmentFromCode(artCode: string): string | null {
  const last = normalizeArticleValue(artCode).slice(-1)
  return last === 'G' ? 'Gents' : last === 'L' ? 'Ladies' : last === 'B' || last === 'C' ? 'Kids' : null
}

/** What the person told us about a carton's article that is not in the master. */
export interface CartonArticleInput {
  /** A colour of this article code that has no colour code yet (it gets the carton's colour code). */
  pendingId?: number | null
  /** Or a new colour name (a new variant of the code). */
  colour?: string | null
  /** Only for a code not in the master at all: */
  name?: string | null
  segment?: string | null
}

/** A user-facing refusal. */
export class CartonArticleError extends Error {}

/**
 * Add the carton's article + colour to the master (or give a code-pending colour its code), with
 * at least the carton's sizes, then post earlier box scans that were waiting for it. In the caller's
 * transaction; ~6–9 statements, only for the first carton of a new article.
 */
export async function addArticleFromCarton(tx: Tx, actor: Actor, c: {
  artCode: string; colourCode: string; sizes: string[]; division: string; rawQr: string; input: CartonArticleInput
}): Promise<number> {
  const artCode = normalizeArticleValue(c.artCode)
  const colorCode = normalizeArticleValue(c.colourCode)
  const known = (await tx.execute<{ id: number; artName: string; segment: string | null; division: string | null; colorCode: string; color: string; active: boolean }>(sql`
    SELECT id, "artName", segment, division, "colorCode", color, active FROM articles WHERE ${NORM(sql`"artCode"`)} = ${artCode} ORDER BY active DESC, id FOR UPDATE`)).rows
  const live = known.filter((r) => r.active)
  const sizesOf = async (id: number) => (await tx.execute<{ s: string }>(sql`
    SELECT "sizeLabel" AS s FROM article_sizes WHERE "articleId" = ${id} AND active`)).rows.map((r) => String(r.s))

  // Same code + colour code but retired: the same product — bring it back (kept for review).
  const retired = known.find((r) => !r.active && normalizeArticleValue(r.colorCode) === colorCode)
  if (retired) {
    await tx.update(articles).set({ active: true, retiredAt: null, retiredReason: null, reviewStatus: 'needs_review' }).where(eq(articles.id, retired.id))
    await syncSizes(tx, retired.id, [...(await sizesOf(retired.id)), ...c.sizes])
    await audit(tx, { actor, action: 'article.reactivated_from_scan', entityType: 'article', entityId: retired.id, after: { active: true, reviewStatus: 'needs_review' }, metadata: { rawQr: c.rawQr, carton: true } })
    return finish(retired.id, 'linked')
  }

  const input = c.input ?? {}
  if (input.pendingId) {
    const p = live.find((r) => r.id === Number(input.pendingId) && !r.colorCode.trim())
    if (!p) throw new CartonArticleError('That colour already has a colour code, or is not of this article. Scan the carton again.')
    await tx.update(articles).set({ colorCode, reviewStatus: 'approved' }).where(eq(articles.id, p.id))
    await tx.update(articleColors).set({ colorHex: colorCode }).where(eq(articleColors.articleId, p.id))
    await syncSizes(tx, p.id, [...(await sizesOf(p.id)), ...c.sizes])
    await ensureCatalogArticle(tx, p.id, artCode, p.artName, 'scan_dialog')
    await audit(tx, { actor, action: 'article.colour_code_linked_from_scan', entityType: 'article', entityId: p.id, before: { colorCode: '' }, after: { colorCode, color: p.color }, metadata: { rawQr: c.rawQr, carton: true } })
    return finish(p.id, 'linked')
  }

  const color = (input.colour ?? '').trim().replace(/\s+/g, ' ')
  if (!color) throw new CartonArticleError('Choose the colour of this carton, or type its colour name.')
  if (live.some((r) => !r.colorCode.trim() && normalizeArticleValue(r.color) === normalizeArticleValue(color))) {
    throw new CartonArticleError(`${color} is already a colour of ${artCode} without a colour code: choose it in the list instead of typing it.`)
  }
  const base = live[0]
  const name = base?.artName || normalizeArticleName(input.name)
  if (!name) throw new CartonArticleError('Type the article name (as on the price list).')
  const segment = base?.segment || SEGMENTS.find((s) => s.toLowerCase() === (input.segment ?? '').trim().toLowerCase()) || null
  if (!segment) throw new CartonArticleError('Choose the segment: Gents, Ladies, Kids or Baby.')
  const division = base?.division?.trim() || c.division
  const sizes = sortSizes([...new Set([...(base ? await sizesOf(base.id) : []), ...c.sizes])])
  const [row] = await tx.insert(articles).values({
    artName: name, artCode, color, colorCode, segment, division,
    minSize: sizes[0] ?? '', maxSize: sizes[sizes.length - 1] ?? '', reviewStatus: 'approved', source: 'scan_dialog',
  }).returning({ id: articles.id })
  await tx.insert(articleColors).values({ articleId: row.id, colorName: color, colorHex: colorCode || null })
  await syncSizes(tx, row.id, sizes)
  await ensureCatalogArticle(tx, row.id, artCode, name, 'scan_dialog')
  await audit(tx, { actor, action: 'article.created_from_scan', entityType: 'article', entityId: row.id, after: { artName: name, artCode, color, colorCode, segment, division, sizes }, metadata: { rawQr: c.rawQr, carton: true } })
  return finish(row.id, 'created')

  async function finish(articleId: number, action: 'created' | 'linked'): Promise<number> {
    await tx.insert(articleScanLinks).values({ articleId, action, rawQr: c.rawQr, userName: actor.name, userId: actor.id, scanEventId: null })
    await resolvePendingScans(tx, actor, artCode, colorCode)
    await bumpCatalogueVersion(tx)
    return articleId
  }
}
