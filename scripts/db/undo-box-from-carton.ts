// One-time cleanup (9 Dec 2026): undo every "Box from carton" line.
//
// Until 9 Dec a box scan also took one pair off carton stock whenever any carton stock of that
// article/colour/size existed (movementType 'provenance_transfer'). The app cannot know a box came
// out of a carton — loose shelf boxes were taken off too — so the owner asked to stop it (code) and
// undo every such line (this script). Each gets a 'reversal' with the same key voidScanEvent uses
// (scan_event:<id>:void_from_carton), so undoing that scan later does not reverse it again.
// Nothing is deleted. Sealed-carton stock (stocktake / receive) is kept as it is (owner's choice).
//
//   Dry run:  npx tsx scripts/db/undo-box-from-carton.ts --env-file .env.local --actor <userId>
//   Apply:    npx tsx scripts/db/undo-box-from-carton.ts --env-file .env.local --actor <userId> --confirm <endpoint>
//
// One transaction. Refuses to write without a backup of the target taken in the last 2 hours.

import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import * as schema from '../../lib/db/schema'
import { audit } from '../../lib/audit'
import { arg, poolConfig, recentBackupExists, requireWriteConfirmation, resolveTarget } from './_connect'

const REASON = 'Box from carton was a guess (box may not be from a carton); undone 9 Dec 2026'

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
      const total = async () => Number((await tx.execute<{ q: number }>(sql`SELECT coalesce(sum(quantity), 0)::int q FROM stock_balances`)).rows[0].q)
      const before = await total()
      const open = (await tx.execute<{ id: number; skuId: number }>(sql`
        SELECT m.id, m."skuId" FROM stock_movements m
        WHERE m."movementType" = 'provenance_transfer'
          AND NOT EXISTS (SELECT 1 FROM stock_movements r WHERE r."reversalOfId" = m.id)
        ORDER BY m.id`)).rows
      const skus = [...new Set(open.map((m) => Number(m.skuId)))].sort((a, b) => a - b)
      // Same per-SKU lock as scans, billing and carton receiving.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(7301, x::int) FROM json_array_elements_text(${JSON.stringify(skus)}::json) x ORDER BY x::int`)
      const ins = await tx.execute(sql`
        INSERT INTO stock_movements ("skuId", "locationId", provenance, quantity, "movementType", "sourceType", "sourceId", "idempotencyKey", "reversalOfId", "userId", reason)
        SELECT m."skuId", m."locationId", m.provenance, -m.quantity, 'reversal', m."sourceType", m."sourceId",
               'scan_event:' || m."sourceId" || ':void_from_carton', m.id, ${actor.id}, ${REASON}
        FROM stock_movements m
        WHERE m.id IN (SELECT json_array_elements_text(${JSON.stringify(open.map((m) => Number(m.id)))}::json)::bigint)
        ON CONFLICT DO NOTHING`)
      const after = await total()
      const left = Number((await tx.execute<{ n: number }>(sql`
        SELECT count(*)::int n FROM stock_movements m WHERE m."movementType" = 'provenance_transfer'
          AND NOT EXISTS (SELECT 1 FROM stock_movements r WHERE r."reversalOfId" = m.id)`)).rows[0].n)
      const neg = Number((await tx.execute<{ n: number }>(sql`SELECT count(*)::int n FROM stock_balances WHERE quantity < 0`)).rows[0].n)
      console.log(`${open.length} "Box from carton" lines on ${skus.length} sizes; ${ins.rowCount} undone. Stock ${before} → ${after} pairs. Still open: ${left}. Negative balances: ${neg}.`)
      if (left !== 0 || after - before !== open.length) throw new Error('Check failed; rolled back.')
      await audit(tx, { actor, action: 'stock.box_from_carton_undone', entityType: 'stock_movements', entityId: 'provenance_transfer', reason: REASON, after: { undone: open.length, pairs: after - before } })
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
