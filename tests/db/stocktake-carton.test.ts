import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { checkStocktakeCarton, countStocktakeCarton, recentStocktakeCartons, undoStocktakeCarton } from '../../lib/inventory/stocktake-carton'
import { recordBoxScan, resolvePendingScans } from '../../lib/inventory/scan-service'
import { ensureOpenStocktake, sessionFeed, sessionTotals } from '../../lib/inventory/stocktake-sessions'
import { listMissingArticles } from '../../lib/catalog/missing-articles'
import { applyArticleUpload, planArticleUpload } from '../../lib/catalog/article-upload'
import { receiveCarton, saveBill } from '../../lib/purchases/store'
import type { ParsedBill } from '../../lib/purchases/relaxo-bill'
import type { Actor } from '../../lib/db/types'

// Outer carton labels (compact layout): article(7) colour(4) from(2) to(2) pack, MRP, date, code, serial.
const CARTON_1 = 'PUG105GBRBR0610A339.500109202610101000000011'
const CARTON_2 = 'PUG105GBRBR0610A339.500109202610101000000012'
const CARTON_3 = 'PUG105GBRBR0610A339.500109202610101000000013'
const CARTON_4 = 'PUG105GBRBR0610A339.500109202610101000000014'
const CARTON_5 = 'PUG105GBRBR0610A339.500109202610101000000015'
const CARTON_SINGLE = 'SF0192GGFSL0007A199.000109202610101000000021'
const CARTON_NEW_COLOUR = 'PUG105GMYHN0610A339.500109202610101000000041'
const CARTON_UNKNOWN = 'PXZ999GBKBK0610A299.000109202610101000000031'
const CARTON_WAIT = 'PXZ998GBKBK0610A299.000109202610101000000032'
const CARTON_WAIT_UNDO = 'PXZ998GBKBK0610A299.000109202610101000000033'
const CARTON_WAIT_UPLOAD = 'SX0997GNBGB0610A999.000109202610101000000061'
const CARTON_NEW_SIZE = 'PUG105GBRBR0611A339.500109202610101000000051'
const BOX_7 = 'A1PUG105G-BRBR0007-0726R10MA0-339.50-1010-Z76BB-1006101799'

const bill: ParsedBill = {
  docType: 'proforma', supplier: 'Relaxo Footwears Limited', refNo: '0520777777/1062', invoiceNo: 'RV0000000009', billDate: '2026-09-01',
  soNo: null, soDate: null, poNo: null, customerCode: null, totalCartons: 1, totalPairs: 30, grossAmount: 6000,
  lines: [{ lineNo: 1, hsn: '64029990', articleCode: 'PUG105G', colourCode: 'BRBR', sizeFrom: '6', sizeTo: '10', packLetter: 'A', description: 'PUG 105', cartons: 1, pairsPerCarton: 30, pairs: 30, mrp: 339.5, rate: 200, amount: 6000 }],
}

describe('stocktake cartons (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const wh: Actor = { id: 'u-wh', name: 'Warehouse' }
  const other: Actor = { id: 'u-other', name: 'Other' }
  const bal = async (code: string, size: string, provenance: string) => Number((await h.db.execute<{ q: number }>(sql`
    SELECT coalesce(sum(b.quantity),0)::int q FROM stock_balances b JOIN article_sizes s ON s.id = b."skuId" JOIN articles a ON a.id = s."articleId"
     WHERE a."artCode" = ${code} AND s."sizeLabel" = ${size} AND b.provenance = ${provenance}`)).rows[0].q)
  const count = (raw: string, answer: Parameters<typeof countStocktakeCarton>[2]['answer'], id = randomUUID(), who = wh) =>
    countStocktakeCarton(h.db, who, { rawInput: raw, clientEventId: id, flag: 'Rack A', answer })

  let gentsId = 0
  before(async () => {
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-wh','Warehouse','w@test.local','warehouse'), ('u-other','Other','o@test.local','warehouse')`)
    for (const [name, code, colour, from, to, division, segment] of [['PUG-105', 'PUG105G', 'BRBR', 6, 10, 'Flite PU', 'Gents'], ['SF-192', 'SF0192G', 'GFSL', 6, 10, 'Sparx', 'Gents']] as const) {
      const a = await h.db.execute<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode",division,segment) VALUES (${name}, ${code}, 'x', ${colour}, ${division}, ${segment}) RETURNING id`)
      await h.db.execute(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") SELECT ${a.rows[0].id}, x::text, x FROM generate_series(${from}::int, ${to}::int) x`)
    }
    const g = await h.db.execute<{ id: number }>(sql`INSERT INTO carton_assortments (division, segment, packing, code, sizes) VALUES
      ('Flite PU', 'Gents', 30, '610', '[{"size":"6","pairs":6},{"size":"7","pairs":6},{"size":"8","pairs":6},{"size":"9","pairs":6},{"size":"10","pairs":6}]') RETURNING id`)
    gentsId = Number(g.rows[0].id)
    await h.db.execute(sql`INSERT INTO carton_assortments (division, segment, packing, code, sizes) VALUES
      ('Flite PU', 'Ladies', 20, '610', '[{"size":"6","pairs":4},{"size":"7","pairs":4},{"size":"8","pairs":4},{"size":"9","pairs":4},{"size":"10","pairs":4}]')`)
  })
  after(async () => { await h?.close() })

  test('a carton label proposes the assortment for the article segment; nothing is saved', async () => {
    const c = await checkStocktakeCarton(h.db, CARTON_1)
    assert.equal(c.status, 'confirm')
    if (c.status !== 'confirm') return
    assert.deepEqual(c.sizes, ['6', '7', '8', '9', '10'])
    assert.equal(c.division, 'Flite PU')
    assert.equal(c.options.length, 2)
    assert.equal(c.proposal?.id, gentsId)
    assert.equal(c.invoicePairs, null)
    assert.equal(c.mrp, 339.5)
    assert.equal(Number((await h.db.execute<{ n: number }>(sql`SELECT count(*)::int n FROM carton_receipts`)).rows[0].n), 0)
  })

  test('box labels are refused; an unknown article is asked as a waiting carton', async () => {
    const box = await checkStocktakeCarton(h.db, BOX_7)
    assert.ok(box.status === 'rejected' && /box label/.test(box.message))
    const unknown = await checkStocktakeCarton(h.db, CARTON_UNKNOWN)
    assert.ok(unknown.status === 'confirm' && unknown.newArticle === null && /not in the article master yet/.test(unknown.waitFor ?? ''))
  })

  test('counting posts carton stock per size; the same label cannot be counted or received again; a retry replays', async () => {
    const id = randomUUID()
    const r = await count(CARTON_1, { assortmentId: gentsId }, id)
    assert.equal(r.status, 'counted')
    if (r.status !== 'counted') return
    assert.equal(r.pairs, 30)
    assert.equal(await bal('PUG105G', '7', 'carton'), 6)
    const row = (await h.db.execute<{ match: string; flag: string; postedPairs: number; assortmentId: number }>(sql`
      SELECT match, flag, "postedPairs", "assortmentId" FROM carton_receipts WHERE id = ${r.receiptId}`)).rows[0]
    assert.deepEqual([row.match, row.flag, Number(row.postedPairs), Number(row.assortmentId)], ['stocktake', 'Rack A', 30, gentsId])
    const types = (await h.db.execute<{ t: string }>(sql`SELECT DISTINCT "movementType" t FROM stock_movements WHERE "sourceId" = ${String(r.receiptId)}`)).rows
    assert.deepEqual(types.map((x) => x.t), ['stocktake_carton'])

    const replay = await count(CARTON_1, { assortmentId: gentsId }, id)
    assert.ok(replay.status === 'counted' && replay.replay && replay.receiptId === r.receiptId)
    assert.equal(await bal('PUG105G', '7', 'carton'), 6)

    const again = await checkStocktakeCarton(h.db, CARTON_1)
    assert.ok(again.status === 'duplicate' && /counted in stocktake by Warehouse/.test(again.message))
    const twice = await count(CARTON_1, { assortmentId: gentsId })
    assert.equal(twice.status, 'duplicate')
    const recv = await receiveCarton(h.db, wh, { rawInput: CARTON_1, clientEventId: randomUUID() })
    assert.ok(recv.status === 'duplicate' && /counted in stocktake/.test(recv.message))

    const recent = await recentStocktakeCartons(h.db, 'u-wh')
    assert.equal(recent[0].id, r.receiptId)
    assert.equal(recent[0].sizes.length, 5)
  })

  // Owner, 9 Dec 2026: the app cannot tell whether a box came out of a counted carton or off the
  // shelf, so a box scan never takes a pair off carton stock.
  test('a box scan adds a pair and leaves counted carton stock alone', async () => {
    const before7 = await bal('PUG105G', '7', 'carton')
    const s = await recordBoxScan(h.db, wh, { clientEventId: randomUUID(), rawInput: BOX_7 })
    assert.equal(s.status, 'saved')
    assert.equal(await bal('PUG105G', '7', 'carton'), before7)
    assert.equal(await bal('PUG105G', '7', 'scanned'), 1)
  })

  test('undo: own carton reverses its stock; someone else needs scan.void.any', async () => {
    const r = await count(CARTON_2, { assortmentId: gentsId })
    assert.equal(r.status, 'counted')
    if (r.status !== 'counted') return
    const was = await bal('PUG105G', '8', 'carton')
    const notMine = await undoStocktakeCarton(h.db, other, { receiptId: r.receiptId, reason: 'test', canVoidAny: false })
    assert.ok(!notMine.ok)
    const ok = await undoStocktakeCarton(h.db, wh, { receiptId: r.receiptId, reason: 'scanned by mistake', canVoidAny: false })
    assert.ok(ok.ok)
    assert.equal(await bal('PUG105G', '8', 'carton'), was - 6)
    // The label is free again.
    assert.equal((await checkStocktakeCarton(h.db, CARTON_2)).status, 'confirm')
  })

  test('typed pairs: must add up to the invoice pairs when known; saved to the master; single-size cartons need no assortment', async () => {
    await saveBill(h.db, wh, bill, { name: 'b.pdf', sha256: 'e'.repeat(64) }, 'Flite PU')
    const c = await checkStocktakeCarton(h.db, CARTON_3)
    assert.ok(c.status === 'confirm')
    if (c.status !== 'confirm') return
    assert.equal(c.invoicePairs, 30)
    assert.ok(c.warnings.some((w) => /open bill 0520777777\/1062/.test(w)))
    assert.equal(c.proposal?.id, gentsId) // the 20-pair Ladies one does not match the invoice's 30
    assert.deepEqual(c.options.map((o) => o.id), [gentsId]) // …and is not offered (owner, 7 Dec 2026)

    const wrong = await count(CARTON_3, { newAssortment: { segment: 'Gents', sizes: [{ size: '6', pairs: 10 }, { size: '7', pairs: 10 }] } })
    assert.ok(wrong.status === 'rejected' && /30 pairs/.test(wrong.message))
    const typed = await count(CARTON_3, { newAssortment: { segment: 'Gents', sizes: [{ size: '6', pairs: 10 }, { size: '7', pairs: 10 }, { size: '8', pairs: 10 }] } })
    assert.ok(typed.status === 'counted' && typed.pairs === 30)
    const saved = (await h.db.execute<{ onlyFor: string }>(sql`SELECT "onlyFor" FROM carton_assortments WHERE active AND packing = 30 AND code = '610' AND sizes @> '[{"size":"6","pairs":10}]'`)).rows
    assert.deepEqual(saved.map((x) => x.onlyFor), ['PUG105G'])

    const single = await checkStocktakeCarton(h.db, CARTON_SINGLE)
    assert.ok(single.status === 'confirm' && single.sizes.length === 1 && single.sizes[0] === '7')
    const s = await count(CARTON_SINGLE, { newAssortment: { segment: '', sizes: [{ size: '7', pairs: 24 }] } })
    assert.ok(s.status === 'counted' && s.pairs === 24)
    assert.equal(await bal('SF0192G', '7', 'carton'), 24)
    const outside = await count(CARTON_SINGLE.replace(/21$/, '22'), { newAssortment: { segment: '', sizes: [{ size: '8', pairs: 24 }] } })
    assert.ok(outside.status === 'rejected' && /Only sizes 7/.test(outside.message))
  })

  test('the assortment used last time for the article + range is suggested next (owner, 7 Dec 2026)', async () => {
    // The typed PUG105G-only one (counted last) ranks above the generic Gents one…
    const first = await checkStocktakeCarton(h.db, CARTON_4)
    assert.ok(first.status === 'confirm' && first.proposal && first.proposal.id !== gentsId)
    // …until the worker counts a carton with Gents: from then on Gents is suggested.
    assert.equal((await count(CARTON_4, { assortmentId: gentsId })).status, 'counted')
    const next = await checkStocktakeCarton(h.db, CARTON_5)
    assert.ok(next.status === 'confirm')
    if (next.status !== 'confirm') return
    assert.equal(next.proposal?.id, gentsId)
    assert.equal(next.lastUsedId, gentsId)
  })

  test('article not in the master: an admin adds it with the segment from the code (owner, 7 Dec 2026)', async () => {
    const c = await checkStocktakeCarton(h.db, CARTON_UNKNOWN, { canAddArticle: true })
    assert.ok(c.status === 'confirm')
    if (c.status !== 'confirm') return
    assert.deepEqual(c.newArticle, { codeKnown: false, name: null, segment: 'Gents', segmentFromCode: true, pendingColours: [] })
    assert.equal(c.division, 'Flite PU')
    assert.equal(c.proposal?.id, gentsId) // ranked for Gents (from the G)
    assert.deepEqual(c.missingSizes, [])
    const missingName = await countStocktakeCarton(h.db, wh, { rawInput: CARTON_UNKNOWN, clientEventId: randomUUID(), canAddArticle: true, answer: { assortmentId: gentsId, newArticle: { colour: 'Black' } } })
    assert.ok(missingName.status === 'rejected' && /article name/.test(missingName.message))
    const r = await countStocktakeCarton(h.db, wh, { rawInput: CARTON_UNKNOWN, clientEventId: randomUUID(), canAddArticle: true, answer: { assortmentId: gentsId, newArticle: { colour: 'Black', name: 'pxz-999', segment: 'Gents' } } })
    assert.ok(r.status === 'counted' && r.articleAdded && r.pairs === 30, JSON.stringify(r))
    const art = (await h.db.execute<{ artName: string; segment: string; division: string; sizes: string }>(sql`
      SELECT a."artName", a.segment, a.division, (SELECT string_agg(s."sizeLabel", ',' ORDER BY s."sortOrder") FROM article_sizes s WHERE s."articleId" = a.id AND s.active) AS sizes
        FROM articles a WHERE a."artCode" = 'PXZ999G' AND a."colorCode" = 'BKBK'`)).rows
    assert.deepEqual(art, [{ artName: 'PXZ-999', segment: 'Gents', division: 'Flite PU', sizes: '6,7,8,9,10' }])
    assert.equal(await bal('PXZ999G', '8', 'carton'), 6)
  })

  test('a colour of the article without a colour code: the admin picks it and it gets the carton\'s colour code', async () => {
    const p = await h.db.execute<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode",division,segment) VALUES ('PUG-105', 'PUG105G', 'Mallard Grey Honey', '', 'Flite PU', 'Gents') RETURNING id`)
    const pid = Number(p.rows[0].id)
    await h.db.execute(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") VALUES (${pid}, '7', 7), (${pid}, '8', 8)`)
    const c = await checkStocktakeCarton(h.db, CARTON_NEW_COLOUR, { canAddArticle: true })
    assert.ok(c.status === 'confirm' && c.newArticle)
    if (c.status !== 'confirm' || !c.newArticle) return
    assert.equal(c.newArticle.codeKnown, true)
    assert.deepEqual(c.newArticle.pendingColours, [{ id: pid, color: 'Mallard Grey Honey' }])
    const typedSame = await countStocktakeCarton(h.db, wh, { rawInput: CARTON_NEW_COLOUR, clientEventId: randomUUID(), canAddArticle: true, answer: { assortmentId: gentsId, newArticle: { colour: 'mallard grey honey' } } })
    assert.ok(typedSame.status === 'rejected' && /choose it in the list/.test(typedSame.message))
    const r = await countStocktakeCarton(h.db, wh, { rawInput: CARTON_NEW_COLOUR, clientEventId: randomUUID(), canAddArticle: true, answer: { assortmentId: gentsId, newArticle: { pendingId: pid } } })
    assert.ok(r.status === 'counted' && r.articleAdded, JSON.stringify(r))
    const row = (await h.db.execute<{ colorCode: string; sizes: string }>(sql`
      SELECT a."colorCode", (SELECT string_agg(s."sizeLabel", ',' ORDER BY s."sortOrder") FROM article_sizes s WHERE s."articleId" = a.id AND s.active) AS sizes FROM articles a WHERE a.id = ${pid}`)).rows[0]
    assert.deepEqual(row, { colorCode: 'MYHN', sizes: '6,7,8,9,10' })
  })

  test('article not in the master, no permission: counted as waiting; its pairs go into stock when the article is added (owner, 9 Dec 2026)', async () => {
    const sessionId = (await ensureOpenStocktake(h.db, wh)).id
    const c = await checkStocktakeCarton(h.db, CARTON_WAIT)
    assert.ok(c.status === 'confirm')
    if (c.status !== 'confirm') return
    assert.equal(c.newArticle, null)
    assert.match(c.waitFor ?? '', /PXZ998G BKBK is not in the article master yet/)
    assert.equal(c.proposal?.id, gentsId) // Flite PU from the P, Gents from the G
    const id = randomUUID()
    const r = await countStocktakeCarton(h.db, wh, { rawInput: CARTON_WAIT, clientEventId: id, sessionId, answer: { assortmentId: gentsId, newArticle: { colour: 'Black', name: 'X', segment: 'Gents' } } })
    assert.ok(r.status === 'counted' && r.waiting === true && r.pairs === 30 && !r.articleAdded, JSON.stringify(r))
    // Not added to the master (no permission), nothing in stock, the label is held.
    assert.equal(Number((await h.db.execute<{ n: number }>(sql`SELECT count(*)::int n FROM articles WHERE "artCode" = 'PXZ998G'`)).rows[0].n), 0)
    const row = (await h.db.execute<{ postedAt: string | null; waitingSizes: unknown }>(sql`SELECT "postedAt", "waitingSizes" FROM carton_receipts WHERE "clientEventId" = ${id}::uuid`)).rows[0]
    assert.equal(row.postedAt, null)
    assert.equal((row.waitingSizes as Array<{ pairs: number }>).length, 5)
    const replay = await countStocktakeCarton(h.db, wh, { rawInput: CARTON_WAIT, clientEventId: id, sessionId, answer: { assortmentId: gentsId } })
    assert.ok(replay.status === 'counted' && replay.replay && replay.waiting && replay.pairs === 30 && replay.sizes.length === 5)
    const again = await checkStocktakeCarton(h.db, CARTON_WAIT)
    assert.ok(again.status === 'duplicate' && /go into stock when the article is added/.test(again.message))

    // Shown as counted + "not in master" on the Stocktake screen, and in Missing articles.
    const t = (await sessionTotals(h.db, [sessionId], 'u-wh')).get(sessionId)!
    assert.equal(t.cartons, 1); assert.equal(t.cartonPairs, 30); assert.equal(t.missing, 30); assert.equal(t.myPairs, 30)
    const feed = await sessionFeed(h.db, 'u-wh', sessionId)
    assert.ok(feed.some((f) => f.type === 'carton' && f.resolution === 'missing_article' && f.pairs === 30 && /6×6/.test(f.detail ?? '')))
    const recent = (await recentStocktakeCartons(h.db, 'u-wh')).find((x) => x.label.startsWith('PXZ998G'))
    assert.ok(recent && recent.waiting && recent.pairs === 30 && recent.sizes.length === 5)
    const missing = (await listMissingArticles(h.db)).find((m) => m.artCode === 'PXZ998G')
    assert.ok(missing && missing.kind === 'missing_article' && missing.cartonCount === 1 && missing.boxCount === 30 && missing.scanCount === 0 && missing.rawQr === '', JSON.stringify(missing))

    // A second waiting carton, undone before the article is added: never posted.
    const u = await count(CARTON_WAIT_UNDO, { assortmentId: gentsId })
    assert.ok(u.status === 'counted' && u.waiting)
    if (u.status !== 'counted') return
    assert.deepEqual(await undoStocktakeCarton(h.db, wh, { receiptId: u.receiptId, reason: 'wrong carton', canVoidAny: false }), { ok: true })

    // The admin adds the article (sizes 6–9 only): the carton keeps waiting for size 10.
    const a = await h.db.execute<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode",division,segment) VALUES ('PXZ-998', 'PXZ998G', 'Black', 'BKBK', 'Flite PU', 'Gents') RETURNING id`)
    const aid = Number(a.rows[0].id)
    await h.db.execute(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") SELECT ${aid}, x::text, x FROM generate_series(6, 9) x`)
    assert.equal((await resolvePendingScans(h.db, wh, 'PXZ998G', 'BKBK')).cartonsPosted, 0)
    assert.equal(await bal('PXZ998G', '8', 'carton'), 0)
    // Size 10 added: posted once, with the pairs counted at the stocktake.
    await h.db.execute(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") VALUES (${aid}, '10', 10)`)
    assert.equal((await resolvePendingScans(h.db, wh, 'pxz998g', 'bkbk')).cartonsPosted, 1)
    assert.equal((await resolvePendingScans(h.db, wh, 'PXZ998G', 'BKBK')).cartonsPosted, 0)
    for (const size of ['6', '7', '8', '9', '10']) assert.equal(await bal('PXZ998G', size, 'carton'), 6)
    const t2 = (await sessionTotals(h.db, [sessionId])).get(sessionId)!
    assert.equal(t2.cartonPairs, 30); assert.equal(t2.missing, 0)
    assert.equal((await listMissingArticles(h.db)).some((m) => m.artCode === 'PXZ998G'), false)
    const posted = (await recentStocktakeCartons(h.db, 'u-wh')).find((x) => x.label.startsWith('PXZ998G'))
    assert.ok(posted && !posted.waiting && posted.pairs === 30 && posted.sizes.length === 5)
    // And it can be undone like any counted carton.
    if (r.status !== 'counted') return
    assert.deepEqual(await undoStocktakeCarton(h.db, wh, { receiptId: r.receiptId, reason: 'test', canVoidAny: true }), { ok: true })
    assert.equal(await bal('PXZ998G', '8', 'carton'), 0)
  })

  test('a size not in the master: the carton waits for the size, then is posted when it is added', async () => {
    const c = await checkStocktakeCarton(h.db, CARTON_NEW_SIZE)
    assert.ok(c.status === 'confirm' && c.newArticle === null)
    if (c.status !== 'confirm') return
    assert.deepEqual(c.missingSizes, ['11'])
    assert.match(c.waitFor ?? '', /Size 11 of PUG105G BRBR is not in the article master yet/)
    const sizes = ['6', '7', '8', '9', '10', '11'].map((size) => ({ size, pairs: 2 }))
    const r = await count(CARTON_NEW_SIZE, { newAssortment: { segment: 'Gents', sizes } })
    assert.ok(r.status === 'counted' && r.waiting && r.pairs === 12, JSON.stringify(r))
    const before = await bal('PUG105G', '6', 'carton')
    const art = (await h.db.execute<{ id: number }>(sql`SELECT id FROM articles WHERE "artCode" = 'PUG105G' AND "colorCode" = 'BRBR'`)).rows[0]
    await h.db.execute(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") VALUES (${art.id}, '11', 11)`)
    assert.equal((await resolvePendingScans(h.db, wh, 'PUG105G', 'BRBR')).cartonsPosted, 1)
    assert.equal(await bal('PUG105G', '6', 'carton'), before + 2)
    assert.equal(await bal('PUG105G', '11', 'carton'), 2)
  })

  test('a waiting carton is posted by the article list upload too (no box scans of it needed)', async () => {
    const r = await count(CARTON_WAIT_UPLOAD, { newAssortment: { segment: 'Gents', sizes: ['6', '7', '8', '9', '10'].map((size) => ({ size, pairs: 2 })) } })
    assert.ok(r.status === 'counted' && r.waiting && r.pairs === 10, JSON.stringify(r))
    const plan = await planArticleUpload(h.db, [{ rowNumber: 2, artName: 'SM-997', artCode: 'SX0997G', color: 'N.Blue Bluish Gry', colorCode: 'NBGB', sizes: ['6', '7', '8', '9', '10'], division: 'Sparx', segment: 'Gents' }])
    await applyArticleUpload(h.db, wh, plan, { fileName: 'test.xlsx', rowsRead: 1 })
    assert.equal(await bal('SX0997G', '6', 'carton'), 2)
    assert.equal(await bal('SX0997G', '10', 'carton'), 2)
  })
})
