// One-time fix (2 Dec 2026): party (retailer) names are now stored in capitals (lib/party-name.ts).
// This turns the names saved before that into capitals too, trimmed with single spaces.
//
//   Dry run (lists what would change, writes nothing):
//     npx tsx scripts/db/uppercase-party-names.ts --env-file .env.local
//   Apply:
//     npx tsx scripts/db/uppercase-party-names.ts --env-file .env.local --confirm <endpoint>
//
// One UPDATE + catalogue version bump + one audit row, in one transaction. Bills store only the
// retailer id, so old bills show the new name too. Names that become equal to another party's
// name are listed as a warning (both rows are kept; merge them by hand if they are one shop).

import { connect, requireWriteConfirmation, resolveTarget } from './_connect'

const NORMALIZED = `upper(regexp_replace(btrim("partyName"), '\\s+', ' ', 'g'))`

async function main() {
  const t = resolveTarget()
  const apply = process.argv.includes('--confirm')
  if (apply) requireWriteConfirmation(t)
  console.log(`Database: ${t.endpoint} (${t.envFile}) — ${apply ? 'APPLY' : 'dry run'}`)

  const c = await connect(t)
  try {
    const changes = await c.query<{ id: string; from: string; to: string }>(
      `SELECT id, "partyName" AS from, ${NORMALIZED} AS to FROM retailers WHERE "partyName" <> ${NORMALIZED} ORDER BY id`)
    const clashes = await c.query<{ name: string; ids: string }>(
      `SELECT ${NORMALIZED} AS name, string_agg(id, ', ' ORDER BY id) AS ids FROM retailers
       GROUP BY 1 HAVING count(*) > 1 ORDER BY 1`)

    console.log(`${changes.rowCount} name(s) to change:`)
    for (const r of changes.rows) console.log(`  ${r.id}: "${r.from}" → "${r.to}"`)
    if (clashes.rowCount) {
      console.log(`\nWarning: ${clashes.rowCount} name(s) are shared by more than one party (kept as they are):`)
      for (const r of clashes.rows) console.log(`  ${r.name}: ${r.ids}`)
    }
    if (!apply || !changes.rowCount) return

    await c.query('BEGIN')
    await c.query(`UPDATE retailers SET "partyName" = ${NORMALIZED}, "updatedAt" = now() WHERE "partyName" <> ${NORMALIZED}`)
    await c.query(`INSERT INTO app_settings (key, value, "updatedByName", "updatedAt")
      VALUES ('catalogue.version', to_jsonb(gen_random_uuid()::text), 'system', now())
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, "updatedAt" = now()`)
    await c.query(`INSERT INTO audit_events ("actorName", action, "entityType", "entityId", before, after)
      VALUES ('system', 'retailer.names_uppercased', 'retailer_import', $1, $2, $3)`,
      [new Date().toISOString(), JSON.stringify(changes.rows.map(r => ({ id: r.id, partyName: r.from }))),
        JSON.stringify(changes.rows.map(r => ({ id: r.id, partyName: r.to })))])
    await c.query('COMMIT')
    console.log(`\nDone: ${changes.rowCount} name(s) changed.`)
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    await c.end()
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1) })
