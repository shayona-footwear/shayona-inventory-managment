// Master → Shop (owner, 4 Dec 2026): article types, extra discounts and the home page, database side.
// Every function takes the database so the tests can run it in a throw-away schema. Query counts are
// noted per function. Callers refresh the shop cache (lib/shop/cache.ts) after a write.

import { sql } from 'drizzle-orm'
import type { Actor, Db } from '@/lib/db/types'
import { audit } from '@/lib/audit'
import { bumpCatalogueVersion } from '@/lib/catalog/version'
import { SEGMENTS } from '@/lib/catalog/assortments'
import { cleanShopPage, type ShopPageData } from './page-model'

// ── Types (Sandal, Slipper, School, Shoes …) per article code ──

export interface TypeRow extends Record<string, unknown> {
  name: string
  code: string
  division: string | null
  /** Segments of the code's colours, e.g. "Gents" (blank = not known). */
  segment: string
  /** Type(s) of the code's colours; normally one. */
  type: string
  colours: number
  withPhoto: number
}

export const TYPE_MAX = 30

/** "  school  shoes " → "School Shoes"; '' stays ''. */
export function cleanType(v: unknown): string {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, TYPE_MAX) : ''
  return s.replace(/\b([a-z])/g, (m) => m.toUpperCase())
}

export function cleanSegment(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : ''
  if (!s) return null
  return SEGMENTS.find((x) => x.toLowerCase() === s) ?? null
}

/** Every active article code with its type and segment. 1 query. */
export async function listTypeRows(db: Db): Promise<TypeRow[]> {
  const r = await db.execute<TypeRow>(sql`
    SELECT a."artName" AS name, upper(btrim(a."artCode")) AS code, min(a.division) AS division,
           coalesce(string_agg(DISTINCT a.segment, ', '), '') AS segment,
           coalesce(string_agg(DISTINCT nullif(btrim(a."productType"), ''), ', '), '') AS type,
           count(*)::int AS colours,
           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM article_photos p WHERE p."articleId" = a.id))::int AS "withPhoto"
    FROM articles a
    WHERE a.active AND btrim(a."artCode") <> ''
    GROUP BY a."artName", upper(btrim(a."artCode"))
    ORDER BY a."artName", upper(btrim(a."artCode"))`)
  return r.rows
}

/** The types in use, for the picker. 1 query. */
export async function listTypes(db: Db): Promise<string[]> {
  const r = await db.execute<{ t: string }>(sql`
    SELECT DISTINCT btrim("productType") AS t FROM articles WHERE active AND btrim(coalesce("productType", '')) <> '' ORDER BY 1`)
  return r.rows.map((x) => x.t)
}

const codesJson = (codes: string[]) => JSON.stringify([...new Set(codes.map((c) => String(c).trim().toUpperCase()).filter(Boolean))].slice(0, 5000))

/**
 * Set (or clear, type '') the type of every colour of these article codes; optionally the segment too.
 * 1 transaction: update, audit, catalogue version.
 */
export async function setCodeDetails(db: Db, actor: Actor, input: { codes: string[]; type?: string; segment?: string }): Promise<number> {
  const codes = codesJson(input.codes)
  if (codes === '[]') throw new Error('Choose at least one article code.')
  const setType = input.type !== undefined
  const type = setType ? cleanType(input.type) : ''
  const setSegment = input.segment !== undefined
  const segment = setSegment ? cleanSegment(input.segment) : null
  if (setSegment && input.segment && !segment) throw new Error(`Segment must be one of ${SEGMENTS.join(', ')}.`)
  if (!setType && !setSegment) return 0
  return db.transaction(async (tx) => {
    const r = await tx.execute(sql`
      UPDATE articles SET
        "productType" = CASE WHEN ${setType} THEN ${type || null} ELSE "productType" END,
        segment = CASE WHEN ${setSegment} THEN ${segment} ELSE segment END
      WHERE active AND upper(btrim("artCode")) IN (SELECT x FROM json_array_elements_text(${codes}::json) x)`)
    const n = r.rowCount ?? 0
    if (n > 0) {
      await audit(tx, { actor, action: 'shop.code_details_set', entityType: 'article', entityId: JSON.parse(codes).slice(0, 3).join(','),
        after: { codes: JSON.parse(codes), ...(setType ? { type: type || null } : {}), ...(setSegment ? { segment } : {}), colours: n } })
      await bumpCatalogueVersion(tx)
    }
    return n
  })
}

// ── Types from Excel ──

export interface TypeSheetRow { rowNumber: number; name: string; code: string; type: string; segment: string }
export interface TypeUploadPreview {
  rows: TypeSheetRow[]
  /** codes whose type is set or changed */
  typeChanges: Array<{ code: string; name: string; from: string; to: string }>
  /** codes whose blank segment is filled */
  segmentFills: Array<{ code: string; name: string; to: string }>
  problems: string[]
}

const HEADERS: Record<'name' | 'code' | 'type' | 'segment', string[]> = {
  name: ['artname', 'articlename', 'article', 'name'],
  code: ['artcode', 'articlecode', 'code'],
  type: ['type', 'producttype', 'category'],
  segment: ['segment'],
}
const head = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z]/g, '')

/** Rows of the first sheet: a header row with artCode and/or artName, and Type and/or Segment. Pure. */
export function parseTypeSheet(cells: { rowNumber: number; values: unknown[] }[]): { rows: TypeSheetRow[]; problems: string[] } {
  const cellText = (v: unknown): string => {
    if (v == null) return ''
    if (typeof v === 'object' && 'richText' in (v as object)) return ((v as { richText: { text: string }[] }).richText ?? []).map((t) => t.text).join('')
    if (typeof v === 'object' && 'result' in (v as object)) return String((v as { result: unknown }).result ?? '')
    if (typeof v === 'object' && 'text' in (v as object)) return String((v as { text: unknown }).text ?? '')
    return String(v)
  }
  const hi = cells.findIndex((c) => c.values.some((v) => HEADERS.code.includes(head(cellText(v))) || HEADERS.name.includes(head(cellText(v)))))
  if (hi < 0) return { rows: [], problems: ['No header row with artCode or artName found.'] }
  const col = (k: keyof typeof HEADERS) => cells[hi].values.findIndex((v) => HEADERS[k].includes(head(cellText(v))))
  const c = { name: col('name'), code: col('code'), type: col('type'), segment: col('segment') }
  if (c.type < 0 && c.segment < 0) return { rows: [], problems: ['No Type or Segment column found.'] }
  const rows: TypeSheetRow[] = []
  const problems: string[] = []
  for (const r of cells.slice(hi + 1)) {
    const get = (i: number) => (i >= 0 ? cellText(r.values[i]).trim() : '')
    const row = { rowNumber: r.rowNumber, name: get(c.name), code: get(c.code).toUpperCase(), type: cleanType(get(c.type)), segment: get(c.segment) }
    if (!row.code && !row.name) continue
    if (!row.type && !row.segment) continue
    if (row.segment && !cleanSegment(row.segment)) { problems.push(`Row ${row.rowNumber}: segment "${row.segment}" is not one of ${SEGMENTS.join(', ')}.`); continue }
    rows.push({ ...row, segment: row.segment ? cleanSegment(row.segment)! : '' })
  }
  if (rows.length > 5000) return { rows: [], problems: ['More than 5,000 rows. Split the file.'] }
  return { rows, problems }
}

/**
 * What a sheet would change. A row with a code is that code; a row with only an article name is every
 * code of that name. Type: set or replaced (the owner's list is the source). Segment: only filled
 * where blank (owner rule 22 Nov: never overwrite a segment from a file); a different one is listed.
 * 1 query.
 */
export async function previewTypeSheet(db: Db, rows: TypeSheetRow[], problems: string[] = []): Promise<TypeUploadPreview> {
  const all = await listTypeRows(db)
  const byCode = new Map(all.map((r) => [r.code, r]))
  const byName = new Map<string, TypeRow[]>()
  for (const r of all) { const k = r.name.trim().toUpperCase(); byName.set(k, [...(byName.get(k) ?? []), r]) }
  const type = new Map<string, string>(); const seg = new Map<string, string>()
  const out: string[] = [...problems]
  for (const row of rows) {
    const targets = row.code ? (byCode.get(row.code) ? [byCode.get(row.code)!] : []) : byName.get(row.name.trim().toUpperCase()) ?? []
    if (targets.length === 0) { out.push(`Row ${row.rowNumber}: ${row.code || row.name} is not in the article master.`); continue }
    for (const t of targets) {
      if (row.type) type.set(t.code, row.type)
      if (row.segment) {
        if (!t.segment) seg.set(t.code, row.segment)
        else if (!t.segment.split(', ').includes(row.segment)) out.push(`Row ${row.rowNumber} (${t.code}): segment in the master is ${t.segment}, the file says ${row.segment}. Left as it is.`)
      }
    }
  }
  return {
    rows,
    typeChanges: [...type].filter(([code, to]) => byCode.get(code)!.type !== to).map(([code, to]) => ({ code, name: byCode.get(code)!.name, from: byCode.get(code)!.type, to })),
    segmentFills: [...seg].map(([code, to]) => ({ code, name: byCode.get(code)!.name, to })),
    problems: out.slice(0, 200),
  }
}

/** Apply a previewed sheet (worked out again here). 1 query + 1 transaction (2 updates, audit, version). */
export async function applyTypeSheet(db: Db, actor: Actor, rows: TypeSheetRow[], fileName: string): Promise<{ types: number; segments: number }> {
  const p = await previewTypeSheet(db, rows)
  if (p.typeChanges.length === 0 && p.segmentFills.length === 0) return { types: 0, segments: 0 }
  return db.transaction(async (tx) => {
    if (p.typeChanges.length) await tx.execute(sql`
      UPDATE articles a SET "productType" = x.t
      FROM json_to_recordset(${JSON.stringify(p.typeChanges.map((c) => ({ c: c.code, t: c.to })))}::json) AS x(c text, t text)
      WHERE a.active AND upper(btrim(a."artCode")) = x.c`)
    if (p.segmentFills.length) await tx.execute(sql`
      UPDATE articles a SET segment = x.s
      FROM json_to_recordset(${JSON.stringify(p.segmentFills.map((c) => ({ c: c.code, s: c.to })))}::json) AS x(c text, s text)
      WHERE a.active AND upper(btrim(a."artCode")) = x.c AND a.segment IS NULL`)
    await audit(tx, { actor, action: 'shop.types_uploaded', entityType: 'article', entityId: 'upload',
      after: { file: fileName.slice(0, 200), types: p.typeChanges.length, segments: p.segmentFills.length } })
    await bumpCatalogueVersion(tx)
    return { types: p.typeChanges.length, segments: p.segmentFills.length }
  })
}

// ── Extra discounts ──

export interface DiscountRow extends Record<string, unknown> { id: number; artName: string; color: string; pct: number; endsOn: string | null; note: string; updatedAt: string; updatedByName: string | null }
export interface DiscountInput { id?: number; artName: string; color?: string; pct: number; endsOn?: string | null; note?: string }

/** All discounts, newest change first (expired ones too, marked by date on screen). 1 query. */
export async function listDiscounts(db: Db): Promise<DiscountRow[]> {
  const r = await db.execute<DiscountRow & { pct: string }>(sql`
    SELECT d.id, d."artName", d.color, d.pct, d."endsOn"::text AS "endsOn", d.note, d."updatedAt", u.name AS "updatedByName"
    FROM shop_discounts d LEFT JOIN "user" u ON u.id = d."updatedBy"
    ORDER BY d."updatedAt" DESC LIMIT 500`)
  return r.rows.map((d) => ({ ...d, pct: Number(d.pct), updatedAt: new Date(d.updatedAt).toISOString() }))
}

/** Add or change one. The article name (and colour, when given) must be an active article. 1 transaction (check, save, audit). */
export async function saveDiscount(db: Db, actor: Actor, input: DiscountInput): Promise<number> {
  const artName = String(input.artName ?? '').replace(/\s+/g, ' ').trim()
  const color = String(input.color ?? '').replace(/\s+/g, ' ').trim()
  const pct = Math.round(Number(input.pct) * 100) / 100
  const endsOn = input.endsOn ? String(input.endsOn).slice(0, 10) : null
  const note = String(input.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  if (!artName) throw new Error('Choose an article.')
  if (!Number.isFinite(pct) || pct <= 0 || pct > 90) throw new Error('Discount must be more than 0% and at most 90%.')
  if (endsOn && !/^\d{4}-\d{2}-\d{2}$/.test(endsOn)) throw new Error('Last day is not a date.')
  return db.transaction(async (tx) => {
    const ok = await tx.execute<{ name: string; color: string | null }>(sql`
      SELECT min(a."artName") AS name,
             min(a.color) FILTER (WHERE lower(btrim(a.color)) = lower(${color})) AS color
      FROM articles a WHERE a.active AND upper(btrim(a."artName")) = upper(${artName})`)
    const found = ok.rows[0]
    if (!found?.name) throw new Error(`${artName} is not an active article.`)
    if (color && !found.color) throw new Error(`${found.name} has no colour "${color}".`)
    const before = input.id ? (await tx.execute(sql`SELECT "artName", color, pct, "endsOn"::text AS "endsOn", note FROM shop_discounts WHERE id = ${input.id}`)).rows[0] : undefined
    if (input.id && !before) throw new Error('This discount was removed. Refresh the list.')
    let id: number
    try {
      const r = input.id
        ? await tx.execute<{ id: number }>(sql`
            UPDATE shop_discounts SET "artName" = ${found.name}, color = ${found.color ?? ''}, pct = ${pct}, "endsOn" = ${endsOn}::date, note = ${note},
              "updatedBy" = ${actor.id}, "updatedAt" = now() WHERE id = ${input.id} RETURNING id`)
        : await tx.execute<{ id: number }>(sql`
            INSERT INTO shop_discounts ("artName", color, pct, "endsOn", note, "createdBy", "updatedBy")
            VALUES (${found.name}, ${found.color ?? ''}, ${pct}, ${endsOn}::date, ${note}, ${actor.id}, ${actor.id}) RETURNING id`)
      id = r.rows[0].id
    } catch (e) {
      if (String((e as { cause?: { code?: string }; code?: string })?.cause?.code ?? (e as { code?: string })?.code) === '23505') {
        throw new Error(`${found.name}${found.color ? ` ${found.color}` : ' (all colours)'} already has an extra discount. Change that one.`)
      }
      throw e
    }
    await audit(tx, { actor, action: input.id ? 'shop.discount_changed' : 'shop.discount_added', entityType: 'shop_discount', entityId: id,
      before, after: { artName: found.name, color: found.color ?? '', pct, endsOn, note } })
    return id
  })
}

/** 1 transaction (delete, audit). */
export async function deleteDiscount(db: Db, actor: Actor, id: number): Promise<void> {
  await db.transaction(async (tx) => {
    const r = await tx.execute(sql`DELETE FROM shop_discounts WHERE id = ${id} RETURNING "artName", color, pct, "endsOn"::text AS "endsOn"`)
    if (r.rows[0]) await audit(tx, { actor, action: 'shop.discount_removed', entityType: 'shop_discount', entityId: id, before: r.rows[0] })
  })
}

// ── Home page ──

export interface ShopPageState { draft: ShopPageData | null; published: ShopPageData | null; draftAt: string | null; publishedAt: string | null; publishedByName: string | null }

/** 1 query. */
export async function getShopPageState(db: Db): Promise<ShopPageState> {
  const r = await db.execute<{ draft: unknown; published: unknown; draftAt: string | null; publishedAt: string | null; publishedByName: string | null }>(sql`
    SELECT p.draft, p.published, p."draftAt", p."publishedAt", u.name AS "publishedByName"
    FROM shop_pages p LEFT JOIN "user" u ON u.id = p."publishedBy" WHERE p.slug = 'home'`)
  const x = r.rows[0]
  const iso = (v: string | null) => (v ? new Date(v).toISOString() : null)
  return {
    draft: x?.draft ? cleanShopPage(x.draft) : null,
    published: x?.published ? cleanShopPage(x.published) : null,
    draftAt: iso(x?.draftAt ?? null), publishedAt: iso(x?.publishedAt ?? null), publishedByName: x?.publishedByName ?? null,
  }
}

const MAX_PAGE_BYTES = 200_000

/** Save the draft (publish = also make it the live page). 1 statement (+ audit when published). */
export async function saveShopPage(db: Db, actor: Actor, raw: unknown, publish: boolean): Promise<ShopPageData> {
  const page = cleanShopPage(raw)
  const json = JSON.stringify(page)
  if (json.length > MAX_PAGE_BYTES) throw new Error('The page is too big. Remove some sections or tiles.')
  if (!publish) {
    await db.execute(sql`
      INSERT INTO shop_pages (slug, draft, "draftAt", "draftBy") VALUES ('home', ${json}::jsonb, now(), ${actor.id})
      ON CONFLICT (slug) DO UPDATE SET draft = excluded.draft, "draftAt" = now(), "draftBy" = excluded."draftBy"`)
    return page
  }
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      INSERT INTO shop_pages (slug, draft, published, "draftAt", "draftBy", "publishedAt", "publishedBy")
      VALUES ('home', ${json}::jsonb, ${json}::jsonb, now(), ${actor.id}, now(), ${actor.id})
      ON CONFLICT (slug) DO UPDATE SET draft = excluded.draft, published = excluded.published, "draftAt" = now(),
        "draftBy" = excluded."draftBy", "publishedAt" = now(), "publishedBy" = excluded."publishedBy"`)
    await audit(tx, { actor, action: 'shop.page_published', entityType: 'shop_page', entityId: 'home', after: { sections: page.content.length, menu: page.root.props.menu.length } })
  })
  return page
}
