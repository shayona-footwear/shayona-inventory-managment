// Catalogue photos (owner, 4 Dec 2026): photos cut out of a supplier e-catalogue are uploaded to
// Vercel Blob ONCE and then linked to article colours in a database. Development and production
// share the same files (the Blob quota is small), so the files live under catalogue/… and deleting
// such a photo in the app removes only the link (see SHARED_PHOTO_PREFIX).
//
// The plan file (JSON) is made outside the app: one entry per article colour —
//   { file, artCode, colorCode, color, artName, catalogueColour, page }
// `file` is an absolute path to a 1000×1000 WebP.
//
//   upload:  npx tsx scripts/catalog/catalogue-photos.ts upload --plan plan.json --env-file .env.local --batch flite-2026-11
//            Puts each file at catalogue/<batch>/<artCode>-<colour>.webp and writes url/pathname/bytes
//            back into the plan after every file (safe to re-run: entries with a url are skipped).
//   link:    npx tsx scripts/catalog/catalogue-photos.ts link --plan plan.json --env-file .env.local [--confirm <endpoint>]
//            Finds each article colour by code + colour code (or code + colour name when the colour
//            code is pending), adds the photo after its existing photos, with an audit row. Without
//            --confirm it only reports what it would do. A link already present is skipped.
//
// Queries (link): 1 read of the article colours + per 100 photos 1 transaction (insert + audit).

import fs from 'node:fs'
import { put } from '@vercel/blob'
import { arg, connect, flag, log, requireWriteConfirmation, resolveTarget } from '../db/_connect'

interface PlanEntry {
  file: string; artCode: string; colorCode: string; color: string; artName: string; catalogueColour: string; page: number
  url?: string; pathname?: string; bytes?: number
}

const key = (s: string) => s.trim().replace(/\s+/g, ' ').toUpperCase()
const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')

function readEnvValue(envFile: string, name: string): string | undefined {
  const m = fs.readFileSync(envFile, 'utf8').match(new RegExp(`^${name}\\s*=\\s*(.*)$`, 'm'))
  return m?.[1].trim().replace(/^["']|["']$/g, '') || undefined
}

async function upload(planPath: string, plan: PlanEntry[]) {
  const envFile = arg('env-file')
  if (!envFile) throw new Error('Pass --env-file <file> (it must hold BLOB_READ_WRITE_TOKEN).')
  const token = readEnvValue(envFile, 'BLOB_READ_WRITE_TOKEN')
  if (!token) throw new Error(`${envFile} has no BLOB_READ_WRITE_TOKEN.`)
  const batch = arg('batch')
  if (!batch || !/^[a-z0-9-]+$/.test(batch)) throw new Error('Pass --batch <name> (lower-case letters, digits, dashes).')
  const todo = plan.filter((e) => !e.url)
  const limit = Number(arg('limit') ?? todo.length)
  log(`${plan.length} photos in the plan, ${todo.length} still to upload; uploading ${Math.min(limit, todo.length)} now.`)
  const used = new Set(plan.filter((e) => e.pathname).map((e) => e.pathname))
  let done = 0
  // The same file can serve several article colours (one photo for every size-group code). It is
  // uploaded once; the other rows get the same link with a #<code> marker, because article_photos.url
  // is unique. Browsers and the CDN ignore the part after #.
  const byFile = new Map<string, PlanEntry>()
  for (const e of plan) if (e.url && !e.url.includes('#')) byFile.set(e.file, e)
  const firsts: PlanEntry[] = []
  for (const e of todo) if (!byFile.has(e.file) && !firsts.some((f) => f.file === e.file)) firsts.push(e)
  const queue = firsts.slice(0, limit)
  async function worker() {
    while (queue.length) {
      const e = queue.shift()!
      let pathname = `catalogue/${batch}/${slug(e.artCode)}-${slug(e.colorCode || e.color)}.webp`
      for (let i = 2; used.has(pathname); i++) pathname = `catalogue/${batch}/${slug(e.artCode)}-${slug(e.colorCode || e.color)}-${i}.webp`
      used.add(pathname)
      const body = fs.readFileSync(e.file)
      const r = await put(pathname, body, { access: 'public', token, contentType: 'image/webp', addRandomSuffix: false, cacheControlMaxAge: 31536000 })
      e.url = r.url; e.pathname = r.pathname; e.bytes = body.length
      byFile.set(e.file, e)
      fs.writeFileSync(planPath, JSON.stringify(plan, null, 1))
      if (++done % 50 === 0) log(`  ${done} uploaded`)
    }
  }
  await Promise.all([1, 2, 3, 4].map(worker))
  let shared = 0
  for (const e of plan) {
    const first = byFile.get(e.file)
    if (e.url || !first?.url) continue
    e.url = `${first.url}#${slug(e.artCode)}-${slug(e.colorCode || e.color)}`; e.pathname = first.pathname; e.bytes = first.bytes
    shared++
  }
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 1))
  log(`Uploaded ${done}; ${shared} more rows share an uploaded file. Plan saved with the links.`)
}

async function link(plan: PlanEntry[]) {
  const t = resolveTarget()
  const write = flag('confirm') || arg('confirm') !== undefined
  if (write) requireWriteConfirmation(t)
  log(`Target ${t.endpoint} (${t.envFile}) — ${write ? 'WRITING' : 'dry run (add --confirm ' + t.endpoint + ' to write)'}`)
  const c = await connect(t)
  try {
    const arts = (await c.query(`SELECT id, "artCode", "colorCode", color FROM articles WHERE active`)).rows as Array<{ id: number; artCode: string; colorCode: string; color: string }>
    const byCode = new Map<string, number[]>(), byName = new Map<string, number[]>()
    for (const a of arts) {
      if (a.colorCode.trim()) { const k = `${key(a.artCode)}|${key(a.colorCode)}`; byCode.set(k, [...(byCode.get(k) ?? []), a.id]) }
      else { const k = `${key(a.artCode)}|${key(a.color)}`; byName.set(k, [...(byName.get(k) ?? []), a.id]) }
    }
    const existing = new Set((await c.query(`SELECT url FROM article_photos`)).rows.map((r: { url: string }) => r.url))
    const rows: Array<{ articleId: number; e: PlanEntry }> = []
    const missing: string[] = [], notUploaded: string[] = []
    for (const e of plan) {
      if (!e.url || !e.pathname) { notUploaded.push(`${e.artCode} ${e.color}`); continue }
      const ids = e.colorCode.trim() ? byCode.get(`${key(e.artCode)}|${key(e.colorCode)}`) : byName.get(`${key(e.artCode)}|${key(e.color)}`)
      if (!ids || ids.length !== 1) { missing.push(`${e.artCode} ${e.colorCode || '(no code)'} ${e.color}${ids ? ' — ' + ids.length + ' rows' : ''}`); continue }
      if (existing.has(e.url)) continue
      rows.push({ articleId: ids[0], e })
    }
    log(`${plan.length} in plan · ${rows.length} to link · ${plan.length - rows.length - missing.length - notUploaded.length} already linked · ${missing.length} article colour not found · ${notUploaded.length} not uploaded`)
    for (const m of missing.slice(0, 30)) log(`  not found: ${m}`)
    if (!write || !rows.length) return
    for (let i = 0; i < rows.length; i += 100) {
      const chunk = rows.slice(i, i + 100)
      await c.query('BEGIN')
      try {
        for (const { articleId, e } of chunk) {
          const ins = await c.query(
            `INSERT INTO article_photos ("articleId", url, "pathname", width, height, bytes, "sortOrder")
             VALUES ($1, $2, $3, 1000, 1000, $4, (SELECT coalesce(max("sortOrder") + 1, 0) FROM article_photos WHERE "articleId" = $1))
             ON CONFLICT (url) DO NOTHING RETURNING id`, [articleId, e.url, e.pathname, e.bytes ?? null])
          if (!ins.rows[0]) continue
          // Same action as an app upload, so the monthly Blob upload counter in this database counts it too.
          await c.query(
            `INSERT INTO audit_events ("actorName", action, "entityType", "entityId", after, reason)
             VALUES ('system', 'article_photo.added', 'article', $1, $2, 'Catalogue photo import (script)')`,
            [String(articleId), JSON.stringify({ photoId: ins.rows[0].id, url: e.url, source: 'catalogue', page: e.page, catalogueColour: e.catalogueColour })])
        }
        await c.query('COMMIT')
      } catch (err) { await c.query('ROLLBACK'); throw err }
      log(`  linked ${Math.min(i + 100, rows.length)} / ${rows.length}`)
    }
    log('Done. The retailer shop shows new photos within 30 minutes (its cache refreshes itself).')
  } finally { await c.end() }
}

async function main() {
  const mode = process.argv[2]
  const planPath = arg('plan')
  if (!planPath || !fs.existsSync(planPath)) throw new Error('Pass --plan <file.json>.')
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8')) as PlanEntry[]
  if (mode === 'upload') await upload(planPath, plan)
  else if (mode === 'link') await link(plan)
  else throw new Error('First argument: upload or link.')
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1) })
