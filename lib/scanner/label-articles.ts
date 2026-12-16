// Article lookup for label text read from a photo (Warehouse Scanner → Scan from a photo).
// Relaxo box labels (owner's photos, 10 Dec 2026) print the code small ("BH0369G"; sometimes
// without its last letter: "PUC021" for PUC021G) and the article name big ("BHG 369", "SFU 204"),
// so a word may match the code, the code without its last letter, or the name — allowing for OCR
// mix-ups (O/0, I/1, S/5 …, see labelSkeleton). One read query; nothing is saved.

import { sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { SKELETON_FROM, SKELETON_TO, labelSkeleton } from '@/lib/scanner/label-text'

export interface LabelArticleMatch {
  artCode: string
  artName: string
  /** True when the label text had this exact code (not only a look-alike). */
  exact: boolean
  /** 'code': the label had the article code; 'name': only the article name (several codes can share one). */
  by: 'code' | 'name'
  colours: Array<{ code: string; name: string }>
  /** MRPs this article is known at (article_mrps). OCR misreads prices, so only these are filled in. */
  mrps: number[]
}

/** Master articles the label words may be, best first (the code beats the name; an exact read beats a look-alike). */
export async function findLabelArticles(db: DbOrTx, candidates: string[]): Promise<LabelArticleMatch[]> {
  const words = [...new Set((Array.isArray(candidates) ? candidates : []).map((c) => String(c).toUpperCase().replace(/[^A-Z0-9]/g, '')))]
    .filter((c) => c.length >= 4 && c.length <= 10)
    .slice(0, 40)
  if (!words.length) return []
  const shapes = [...new Set(words.map(labelSkeleton))]
  const list = sql.join(shapes.map((s) => sql`${s}`), sql`, `)

  const res = await db.execute(sql`
    SELECT g."artCode", g."artName", g.colours,
           (SELECT coalesce(json_agg(m.mrp::float8), '[]') FROM article_mrps m WHERE m."artCode" = g."artCode") AS mrps
    FROM (
      SELECT upper(btrim("artCode")) AS "artCode", max("artName") AS "artName",
             coalesce(json_agg(json_build_object('code', upper(btrim("colorCode")), 'name', color) ORDER BY "colorCode")
               FILTER (WHERE btrim("colorCode") <> ''), '[]') AS colours
      FROM articles
      WHERE active AND btrim("artCode") <> ''
        AND (translate(upper(btrim("artCode")), ${SKELETON_FROM}, ${SKELETON_TO}) IN (${list})
          OR left(translate(upper(btrim("artCode")), ${SKELETON_FROM}, ${SKELETON_TO}), -1) IN (${list})
          OR translate(upper(regexp_replace("artName", '[^A-Za-z0-9]', '', 'g')), ${SKELETON_FROM}, ${SKELETON_TO}) IN (${list}))
      GROUP BY upper(btrim("artCode"))
      LIMIT 12
    ) g`)
  const rows = res.rows as Array<{ artCode: string; artName: string | null; colours: Array<{ code: string; name: string | null }>; mrps: number[] | null }>
  const byCode = (code: string) => shapes.includes(labelSkeleton(code)) || shapes.includes(labelSkeleton(code.slice(0, -1)))
  const exact = (code: string) => words.includes(code) || words.includes(code.slice(0, -1))
  const order = (code: string) => { const i = shapes.indexOf(labelSkeleton(code)); return i >= 0 ? i : shapes.indexOf(labelSkeleton(code.slice(0, -1))) }
  const matches: LabelArticleMatch[] = rows
    .map((r) => ({ artCode: r.artCode, artName: r.artName ?? '', exact: exact(r.artCode), by: byCode(r.artCode) ? 'code' as const : 'name' as const, colours: r.colours.map((c) => ({ code: c.code, name: c.name ?? '' })), mrps: (r.mrps ?? []).map(Number) }))
    // The code beats the name; an exact read beats a look-alike.
    .sort((a, b) => Number(b.by === 'code') - Number(a.by === 'code') || Number(b.exact) - Number(a.exact) || order(a.artCode) - order(b.artCode))
  return matches
}
