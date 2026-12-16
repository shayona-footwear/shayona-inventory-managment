'use server'

// Warehouse Scanner → Scan from a photo with no readable QR: the phone reads the label text and
// sends the code-shaped words here (lib/scanner/label-articles.ts). Nothing is saved.

import { db } from '@/lib/db'
import { AuthError, requirePermission } from '@/lib/authz'
import { findLabelArticles, type LabelArticleMatch } from '@/lib/scanner/label-articles'

export type { LabelArticleMatch }
export type LabelMatchResult = { ok: true; matches: LabelArticleMatch[] } | { ok: false; message: string }

export async function matchLabelArticles(candidates: string[]): Promise<LabelMatchResult> {
  try {
    await requirePermission('scan.record')
    return { ok: true, matches: await findLabelArticles(db, Array.isArray(candidates) ? candidates.map(String) : []) }
  } catch (e) {
    if (e instanceof AuthError) return { ok: false, message: 'Your account is not allowed to record stock.' }
    console.error('matchLabelArticles failed', e)
    return { ok: false, message: 'The article list could not be checked.' }
  }
}
