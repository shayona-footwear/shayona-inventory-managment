'use server'

// Warehouse Scanner → Scan from a photo with no readable QR: the phone reads the label text and
// sends the code-shaped words here. One query finds which of them are article codes in the master,
// allowing for OCR mix-ups (O/0, I/1, S/5 …, see labelSkeleton). Nothing is saved.

import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { AuthError, requirePermission } from '@/lib/authz'
import { SKELETON_FROM, SKELETON_TO, labelSkeleton } from '@/lib/scanner/label-text'

export interface LabelArticleMatch {
  artCode: string
  artName: string
  /** True when the label text had this exact code (not only a look-alike). */
  exact: boolean
  colours: Array<{ code: string; name: string }>
}

export type LabelMatchResult = { ok: true; matches: LabelArticleMatch[] } | { ok: false; message: string }

export async function matchLabelArticles(candidates: string[]): Promise<LabelMatchResult> {
  try {
    await requirePermission('scan.record')
    const words = [...new Set((Array.isArray(candidates) ? candidates : []).map((c) => String(c).toUpperCase().replace(/[^A-Z0-9]/g, '')))]
      .filter((c) => c.length >= 4 && c.length <= 10)
      .slice(0, 40)
    if (!words.length) return { ok: true, matches: [] }
    const shapes = [...new Set(words.map(labelSkeleton))]

    const res = await db.execute(sql`
      SELECT upper(btrim("artCode")) AS "artCode", max("artName") AS "artName",
             coalesce(json_agg(json_build_object('code', upper(btrim("colorCode")), 'name', color) ORDER BY "colorCode")
               FILTER (WHERE btrim("colorCode") <> ''), '[]') AS colours
      FROM articles
      WHERE active AND btrim("artCode") <> ''
        AND translate(upper(btrim("artCode")), ${SKELETON_FROM}, ${SKELETON_TO}) IN (${sql.join(shapes.map((s) => sql`${s}`), sql`, `)})
      GROUP BY upper(btrim("artCode"))
      LIMIT 10`)
    const rows = res.rows as Array<{ artCode: string; artName: string | null; colours: Array<{ code: string; name: string | null }> }>
    const order = (code: string) => { const i = words.indexOf(code); return i >= 0 ? i : words.length + shapes.indexOf(labelSkeleton(code)) }
    const matches = rows
      .map((r) => ({ artCode: r.artCode, artName: r.artName ?? '', exact: words.includes(r.artCode), colours: r.colours.map((c) => ({ code: c.code, name: c.name ?? '' })) }))
      .sort((a, b) => Number(b.exact) - Number(a.exact) || order(a.artCode) - order(b.artCode))
    return { ok: true, matches }
  } catch (e) {
    if (e instanceof AuthError) return { ok: false, message: 'Your account is not allowed to record stock.' }
    console.error('matchLabelArticles failed', e)
    return { ok: false, message: 'The article list could not be checked.' }
  }
}
