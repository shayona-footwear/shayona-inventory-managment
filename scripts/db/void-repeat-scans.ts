// One-time cleanup (9 Dec 2026): stocktake box scans saved more than once.
//
// Older SX box labels (EAN, 4-digit, 6-digit, 8-digit, 12-digit serial) were not a known layout, so
// they got no duplicate key and the same box could be counted again and again (8 boxes → 42 pairs).
// The parser now reads them (relaxo.box.a1.ean-ref6). This script, for every ACTIVE scan without a
// key whose label the current parser gives a key:
//   - keeps the FIRST scan of each label and gives it the key (so a re-scan is refused from now on),
//   - undoes every later scan of the same label with voidScanEvent (reversing ledger line; nothing deleted).
//
//   Dry run:  npx tsx scripts/db/void-repeat-scans.ts --env-file .env.local --actor <userId>
//   Apply:    npx tsx scripts/db/void-repeat-scans.ts --env-file .env.local --actor <userId> --confirm <endpoint>
//
// One transaction. Refuses to write without a backup of the target taken in the last 2 hours.

import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq } from 'drizzle-orm'
import * as schema from '../../lib/db/schema'
import { scanEvents } from '../../lib/db/schema'
import { flattenFields, parseQr } from '../../lib/qr/parser'
import { voidScanEvent } from '../../lib/inventory/scan-service'
import { arg, poolConfig, recentBackupExists, requireWriteConfirmation, resolveTarget } from './_connect'

const REASON = 'Same box scanned more than once (label layout had no duplicate check before 9 Dec 2026)'

async function main() {
  const t = resolveTarget()
  const apply = process.argv.includes('--confirm')
  if (apply) {
    requireWriteConfirmation(t)
    if (!recentBackupExists(t.endpoint, 'public')) throw new Error(`No backup of ${t.endpoint} in the last 2 hours. Run scripts/db/backup.ts first.`)
  }
  const actorId = arg('actor')
  if (!actorId) throw new Error('Pass --actor <userId> (the admin the undo is recorded under).')
  console.log(`Database: ${t.endpoint} (${t.envFile}) — ${apply ? 'APPLY' : 'dry run'}`)

  const pool = new pg.Pool(poolConfig(t, undefined, 1))
  const db = drizzle(pool, { schema })
  try {
    const who = await pool.query<{ name: string }>('SELECT name FROM "user" WHERE id = $1', [actorId])
    if (!who.rows[0]) throw new Error(`No user ${actorId}.`)
    const actor = { id: actorId, name: who.rows[0].name }

    await db.transaction(async (tx) => {
      const rows = await tx.select().from(scanEvents)
        .where(eq(scanEvents.status, 'active'))
        .then((all) => all.filter((r) => r.dedupeKey == null && r.entryType === 'scan' && r.rawInput))
      const groups = new Map<string, typeof rows>()
      for (const r of rows) {
        const p = parseQr(r.rawInput!)
        if (!p.dedupeKey) continue
        const g = groups.get(p.dedupeKey) ?? []
        g.push(r)
        groups.set(p.dedupeKey, g)
      }
      let kept = 0, voided = 0
      for (const [key, g] of groups) {
        g.sort((a, b) => a.id - b.id)
        const [first, ...repeats] = g
        console.log(`${first.articleCode} ${first.colourCode} ${first.sizeLabel} …${key.slice(-12)}: keep #${first.id}, undo ${repeats.length}${repeats.length ? ` (#${repeats.map((r) => r.id).join(', #')})` : ''}`)
        for (const r of repeats) {
          const out = await voidScanEvent(tx, actor, { eventId: r.id, reason: REASON, canVoidAny: true })
          if (!out.ok || !out.reversed) throw new Error(`Undo of #${r.id} failed: ${JSON.stringify(out)}`)
          voided++
        }
        const p = parseQr(first.rawInput!)
        await tx.update(scanEvents).set({
          dedupeKey: key, formatId: p.formatId, parserVersion: p.parserVersion,
          parseStatus: p.status === 'parsed' ? 'parsed' : 'partial',
          parsed: { fields: flattenFields(p.fields), unknown: p.unknown, issues: p.issues, wrapper: p.wrapper, codePrefix: p.codePrefix },
        }).where(eq(scanEvents.id, first.id))
        kept++
      }
      console.log(`${kept} boxes kept with a duplicate key, ${voided} repeat scans undone (${voided} pairs out of stock).`)
      if (!apply) throw new DryRun()
    })
    console.log('Applied.')
  } catch (e) {
    if (e instanceof DryRun) console.log('Dry run: rolled back, nothing written.')
    else throw e
  } finally {
    await pool.end()
  }
}

class DryRun extends Error {}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1) })
