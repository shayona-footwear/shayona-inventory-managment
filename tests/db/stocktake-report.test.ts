import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { ensureOpenStocktake } from '../../lib/inventory/stocktake-sessions'
import { scannerScan } from '../../lib/inventory/scanner-scan'
import { recordManualEntry, voidScanEvent } from '../../lib/inventory/scan-service'
import { countStocktakeCarton } from '../../lib/inventory/stocktake-carton'
import { checkDay, stocktakeReport, stocktakeReportRows } from '../../lib/inventory/stocktake-report'
import { buildStocktakeWorkbook } from '../../lib/inventory/stocktake-report-excel'
import type { Actor } from '../../lib/db/types'

const BOX_7 = 'A1PUG105G-BRBR0007-0726R10MA0-339.50-1010-Z76BB-1006101799'
const BOX_8 = 'A1PUG105G-BRBR0008-0726R10MA0-339.50-1010-Z76BC-1006101798'
const BOX_10 = 'A1PUG105G-BRBR0010-0726R10MA0-339.50-1010-Z76BE-1006101796'
const BOX_NEW = 'A1PXZ777G-BKBK0007-0726R10MA0-299.00-1010-Z76BD-1006101797'
const CARTON = 'PUG105GBRBR0610A339.500109202610101000000041'
const DAY = '2026-12-01'

describe('stocktake report: per person, per hour, 14 days (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const ravi: Actor = { id: 'u-ravi', name: 'Ravi' }
  const amit: Actor = { id: 'u-amit', name: 'Amit' }
  /** Move a scan / carton to an IST clock time. */
  const at = (table: 'scan_events' | 'carton_receipts', id: number, ist: string) =>
    h.db.execute(sql`UPDATE ${sql.raw(table)} SET "createdAt" = ${ist}::timestamptz WHERE id = ${id}`)

  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-ravi','Ravi','r@test.local','warehouse'), ('u-amit','Amit','a@test.local','warehouse')`)
    const a = await h.db.execute<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode",division,segment) VALUES ('PUG-105','PUG105G','Brown','BRBR','Flite PU','Gents') RETURNING id`)
    await h.db.execute(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") SELECT ${a.rows[0].id}, x::text, x FROM generate_series(6, 10) x`)
    const g = await h.db.execute<{ id: number }>(sql`INSERT INTO carton_assortments (division, segment, packing, code, sizes) VALUES
      ('Flite PU', 'Gents', 30, '610', '[{"size":"6","pairs":6},{"size":"7","pairs":6},{"size":"8","pairs":6},{"size":"9","pairs":6},{"size":"10","pairs":6}]') RETURNING id`)
    const { id: sessionId } = await ensureOpenStocktake(h.db, ravi)

    const box = async (who: Actor, raw: string, ist: string) => {
      const r = await scannerScan(h.db, who, { raw, clientEventId: randomUUID(), sessionId })
      assert.equal(r.kind, 'saved')
      const id = r.kind === 'saved' ? r.item.id : 0
      await at('scan_events', id, ist)
      return id
    }
    // Ravi: 2 boxes at 10:15 and 10:40 (one not in master), a sealed carton (30 pairs) at 2 pm.
    await box(ravi, BOX_7, `${DAY} 10:15+05:30`)
    await box(ravi, BOX_NEW, `${DAY} 10:40+05:30`)
    const c = await countStocktakeCarton(h.db, ravi, { rawInput: CARTON, clientEventId: randomUUID(), sessionId, answer: { assortmentId: Number(g.rows[0].id) } })
    assert.equal(c.status, 'counted')
    const cid = (await h.db.execute<{ id: number }>(sql`SELECT id FROM carton_receipts WHERE match = 'stocktake'`)).rows[0].id
    await at('carton_receipts', Number(cid), `${DAY} 14:00+05:30`)
    // Amit: a box at 11:05, 3 pairs by hand at 11:30, a box at 11:50 that he undoes.
    await box(amit, BOX_8, `${DAY} 11:05+05:30`)
    const m = await recordManualEntry(h.db, amit, { clientEventId: randomUUID(), articleCode: 'PUG105G', colourCode: 'BRBR', sizeLabel: '9', quantity: 3, sessionId })
    await at('scan_events', m.event.id, `${DAY} 11:30+05:30`)
    // Undone straight away (own undo is allowed for 24 hours), then moved to 11:50.
    const u = await scannerScan(h.db, amit, { raw: BOX_10, clientEventId: randomUUID(), sessionId })
    assert.ok(u.kind === 'saved')
    const undoId = u.kind === 'saved' ? u.item.id : 0
    const v = await voidScanEvent(h.db, amit, { eventId: undoId, reason: 'scanned twice', canVoidAny: false })
    assert.ok(v.ok)
    await at('scan_events', undoId, `${DAY} 11:50+05:30`)
    // Earlier days: 5 by hand on 28 Nov (in the 14 days), 4 on 17 Nov (outside), 2 on 2 Dec (after the day).
    for (const [qty, ist] of [[5, '2026-11-28 12:00+05:30'], [4, '2026-11-17 12:00+05:30'], [2, '2026-12-02 00:10+05:30']] as const) {
      const e = await recordManualEntry(h.db, ravi, { clientEventId: randomUUID(), articleCode: 'PUG105G', colourCode: 'BRBR', sizeLabel: '8', quantity: qty, sessionId })
      await at('scan_events', e.event.id, ist)
    }
  })
  after(async () => { await h?.close() })

  test('everyone: totals per person match the Stocktake rules; undone left out', async () => {
    const r = await stocktakeReport(h.db, { day: DAY, userId: null })
    assert.equal(r.all, true)
    assert.deepEqual(r.people.map((p) => p.name), ['Amit', 'Ravi'])
    const [amitP, raviP] = r.people
    assert.deepEqual(
      [raviP.pairs, raviP.scans, raviP.boxes, raviP.cartons, raviP.cartonPairs, raviP.manualPairs, raviP.missingPairs, raviP.undone, raviP.busyHours],
      [32, 3, 2, 1, 30, 0, 1, 0, 2])
    assert.deepEqual([amitP.pairs, amitP.scans, amitP.boxes, amitP.manualPairs, amitP.undone, amitP.busyHours], [4, 2, 1, 3, 1, 1])
    // Longest break: Ravi 10:40 → 2 pm; Amit 11:05 → 11:30 (the undone 11:50 scan does not count).
    assert.deepEqual([raviP.longestGapMin, raviP.gapEnd], [200, new Date(`${DAY}T14:00:00+05:30`).toISOString()])
    assert.equal(amitP.longestGapMin, 25)
    assert.equal(raviP.first, new Date(`${DAY}T10:15:00+05:30`).toISOString())
    assert.equal(amitP.last, new Date(`${DAY}T11:30:00+05:30`).toISOString())
  })

  test('hours are IST clock hours; days cover the 14 days ending on the day', async () => {
    const r = await stocktakeReport(h.db, { day: DAY, userId: null })
    assert.deepEqual(r.hours.map((x) => [x.who, x.hour, x.pairs, x.scans]), [['u-ravi', 10, 2, 2], ['u-amit', 11, 4, 2], ['u-ravi', 14, 30, 1]])
    assert.deepEqual(r.days.map((x) => [x.day, x.name, x.pairs]), [['2026-11-28', 'Ravi', 5], [DAY, 'Amit', 4], [DAY, 'Ravi', 32]])
  })

  test('one person only sees their own scans', async () => {
    const r = await stocktakeReport(h.db, { day: DAY, userId: 'u-amit' })
    assert.equal(r.all, false)
    assert.deepEqual(r.people.map((p) => [p.name, p.pairs]), [['Amit', 4]])
    assert.ok(r.hours.every((x) => x.who === 'u-amit'))
    assert.ok(r.days.every((x) => x.who === 'u-amit'))
  })

  test('a day with no scans: no people or hours, the 14 days before it still shown', async () => {
    const r = await stocktakeReport(h.db, { day: '2026-11-20', userId: null })
    assert.deepEqual([r.people, r.hours], [[], []])
    assert.deepEqual(r.days.map((x) => [x.day, x.pairs]), [['2026-11-17', 4]])
    const none = await stocktakeReport(h.db, { day: '2026-10-01', userId: null })
    assert.deepEqual([none.people, none.hours, none.days], [[], [], []])
  })

  test('Excel: every entry of the day, undone marked, three sheets', async () => {
    const opts = { day: DAY, userId: null }
    const rows = await stocktakeReportRows(h.db, opts)
    assert.deepEqual(rows.map((x) => [x.kind, x.pairs, x.status]), [
      ['box', 1, 'active'], ['box', 1, 'active'], ['box', 1, 'active'], ['manual', 3, 'active'], ['box', 1, 'voided'], ['carton', 30, 'active']])
    assert.equal(rows[5].size, '6–10')
    const wb = buildStocktakeWorkbook(await stocktakeReport(h.db, opts), rows)
    assert.deepEqual(wb.worksheets.map((w) => w.name), ['People', 'By hour', 'Scans'])
    const buf = await wb.xlsx.writeBuffer()
    assert.ok(buf.byteLength > 1000)
  })

  test('checkDay: real dates, not in the future', () => {
    assert.equal(checkDay('2026-12-01', '2026-12-10'), '2026-12-01')
    assert.throws(() => checkDay('2026-12-11', '2026-12-10'), /future/)
    assert.throws(() => checkDay('2026-02-30', '2026-12-10'), /Choose a date/)
    assert.throws(() => checkDay('yesterday', '2026-12-10'), /Choose a date/)
  })
})
