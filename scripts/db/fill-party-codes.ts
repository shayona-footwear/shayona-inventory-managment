// One-time fill (7 Dec 2026): old billing software party codes → retailers."partyCode" (migration 0034).
//
//   Dry run (lists what would change, writes nothing):
//     npx tsx scripts/db/fill-party-codes.ts --env-file .env.local --map <file.json>
//   Apply:
//     npx tsx scripts/db/fill-party-codes.ts --env-file .env.local --map <file.json> --confirm <endpoint>
//   Rehearsal on a scratch schema: add --schema <name>.
//
// The map is a JSON list of { id, name, code }: the retailer id, its name when the map was made, and the
// code. A row is filled only when the retailer still has that name (letters and digits compared) and has
// no code yet, so a party renamed or coded by hand since is left alone and listed. One UPDATE and one
// audit row, in one transaction.

import fs from 'node:fs'
import { arg, connect, requireWriteConfirmation, resolveTarget } from './_connect'

interface Entry { id: string; name: string; code: string }
const loose = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')

async function main() {
  const t = resolveTarget()
  const apply = process.argv.includes('--confirm')
  if (apply) requireWriteConfirmation(t)
  const mapFile = arg('map')
  if (!mapFile) throw new Error('Pass --map <file.json>.')
  const map = JSON.parse(fs.readFileSync(mapFile, 'utf8')) as Entry[]
  if (new Set(map.map(e => e.code)).size !== map.length) throw new Error('The map repeats a code.')
  console.log(`Database: ${t.endpoint} (${t.envFile}) — ${apply ? 'APPLY' : 'dry run'}; ${map.length} codes in the map`)

  const c = await connect(t, { schema: arg('schema') || undefined })
  try {
    await c.query('BEGIN')
    const rows = (await c.query<{ id: string; partyName: string; partyCode: string }>(
      `SELECT id, "partyName", "partyCode" FROM retailers FOR UPDATE`)).rows
    const byId = new Map(rows.map(r => [r.id, r]))
    const taken = new Map(rows.filter(r => r.partyCode).map(r => [r.partyCode, r.id]))
    const fill: Entry[] = [], skipped: string[] = []
    for (const e of map) {
      const r = byId.get(e.id)
      if (!r) { skipped.push(`${e.id} ${e.name}: not in this database`); continue }
      if (r.partyCode === e.code) continue
      if (r.partyCode) { skipped.push(`${e.id} ${r.partyName}: already has code ${r.partyCode}`); continue }
      if (loose(r.partyName) !== loose(e.name)) { skipped.push(`${e.id} ${r.partyName}: name changed (map has ${e.name})`); continue }
      const owner = taken.get(e.code)
      if (owner) { skipped.push(`${e.id} ${r.partyName}: code ${e.code} already on ${owner}`); continue }
      fill.push(e)
    }
    console.log(`${fill.length} to fill, ${skipped.length} skipped.`)
    for (const s of skipped) console.log(`  skipped ${s}`)

    if (fill.length) {
      await c.query(`UPDATE retailers r SET "partyCode" = m.code, "updatedAt" = now()
        FROM json_to_recordset($1::json) AS m(id text, code text) WHERE r.id = m.id AND r."partyCode" = ''`,
        [JSON.stringify(fill.map(e => ({ id: e.id, code: e.code })))])
      await c.query(`INSERT INTO audit_events ("actorName", action, "entityType", "entityId", before, after)
        VALUES ('system', 'retailer.party_codes_filled', 'retailer_import', $1, NULL, $2)`,
        [new Date().toISOString(), JSON.stringify(fill.map(e => ({ id: e.id, partyCode: e.code })))])
    }
    await c.query(apply ? 'COMMIT' : 'ROLLBACK')
    console.log(apply ? `Done: ${fill.length} code(s) filled.` : 'Dry run: nothing written.')
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    await c.end()
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1) })
