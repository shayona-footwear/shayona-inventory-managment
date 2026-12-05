import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { placeShopOrderFor } from '../../lib/shop/place-order'
import { buildShopStoreExtras } from '../../lib/shop/store'
import { applyTypeSheet, deleteDiscount, listDiscounts, listTypeRows, parseTypeSheet, previewTypeSheet, saveDiscount, saveShopPage, setCodeDetails } from '../../lib/shop/store-admin'

const actor = { id: null, name: 'Test' }

describe('shop store: types, extra discounts, home page (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const ids: Record<string, number> = {}
  let pinSetAt = 0

  before(async () => {
    h = await createHarness()
    const at = new Date('2026-12-04T10:00:00Z')
    pinSetAt = at.getTime()
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", phone, address, city, "shopPhone", "shopPinHash", "shopEnabled", "shopPinSetAt")
      VALUES ('V901', 'Ram Footwear', '9825000001', 'Station Road', 'Udhna', '9825000001', 'scrypt$x$y$z', true, ${at.toISOString()}::timestamptz)`)
    for (const [k, name, code, color, cc, seg] of [
      ['g', 'FL-185', 'FL0185G', 'Grey Black', 'GYBK', 'Gents'],
      ['l', 'FL-185', 'FL0185L', 'Grey Black', 'GYBK', 'Ladies'],
      ['s', 'FL-185', 'FL0185S', 'Grey Black', 'GYBK', null],
      ['n', 'FL-185', 'FL0185G', 'Navy Blue', 'NVBL', 'Gents'],
      ['p', 'PUB-24', 'PUB024L', 'Black', 'BKBK', 'Ladies'],
    ] as const) {
      const r = await h.db.execute<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode",segment,division) VALUES (${name},${code},${color},${cc},${seg},'Flite EVA') RETURNING id`)
      ids[k] = Number(r.rows[0].id)
      await h.db.execute(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") VALUES (${ids[k]},'6',1),(${ids[k]},'11',2)`)
      await h.db.execute(sql`INSERT INTO article_photos ("articleId", url, pathname) VALUES (${ids[k]}, ${`https://x.public.blob.vercel-storage.com/${k}.webp`}, ${`articles/${ids[k]}/${k}.webp`})`)
    }
  })
  after(async () => { await h?.close() })

  test('a type is set for every colour of the ticked codes; the list shows it per code', async () => {
    const n = await setCodeDetails(h.db, actor, { codes: ['fl0185g'], type: '  slipper ' })
    assert.equal(n, 2) // Grey Black + Navy Blue of FL0185G
    const rows = await listTypeRows(h.db)
    assert.deepEqual(rows.find((r) => r.code === 'FL0185G'), { name: 'FL-185', code: 'FL0185G', division: 'Flite EVA', segment: 'Gents', type: 'Slipper', colours: 2, withPhoto: 2 })
    const extras = await buildShopStoreExtras(h.db)
    assert.equal(extras.types[ids.g], 'Slipper')
    assert.equal(extras.types[ids.l], undefined)
  })

  test('Excel: type replaced, segment only filled where blank (a different one is listed, not changed)', async () => {
    const parsed = parseTypeSheet([
      { rowNumber: 1, values: ['artName', 'artCode', 'Division', 'Segment', 'Type'] },
      { rowNumber: 2, values: ['FL-185', 'FL0185S', 'Flite EVA', 'Kids', 'Slipper'] },
      { rowNumber: 3, values: ['FL-185', 'FL0185L', '', 'Gents', ''] },
      { rowNumber: 4, values: ['PUB-24', '', '', '', 'sandal'] },
      { rowNumber: 5, values: ['XX-1', 'XX0001G', '', '', 'Shoes'] },
      { rowNumber: 6, values: ['FL-185', 'FL0185G', '', 'Boys', 'Shoes'] },
    ])
    assert.deepEqual(parsed.problems, ['Row 6: segment "Boys" is not one of Gents, Ladies, Kids, Baby.'])
    const p = await previewTypeSheet(h.db, parsed.rows)
    assert.deepEqual(p.typeChanges.map((c) => [c.code, c.to]).sort(), [['FL0185S', 'Slipper'], ['PUB024L', 'Sandal']])
    assert.deepEqual(p.segmentFills, [{ code: 'FL0185S', name: 'FL-185', to: 'Kids' }])
    assert.equal(p.problems.length, 2) // FL0185L segment differs; XX0001G unknown
    const r = await applyTypeSheet(h.db, actor, parsed.rows, 'types.xlsx')
    assert.deepEqual(r, { types: 2, segments: 1 })
    const rows = await listTypeRows(h.db)
    assert.equal(rows.find((x) => x.code === 'FL0185L')!.segment, 'Ladies')
    assert.equal(rows.find((x) => x.code === 'FL0185S')!.segment, 'Kids')
  })

  test('extra discount: one per article + colour; wrong colour refused', async () => {
    const all = await saveDiscount(h.db, actor, { artName: 'fl-185', pct: 10 })
    await saveDiscount(h.db, actor, { artName: 'FL-185', color: 'navy blue', pct: 15, endsOn: '2099-01-31' })
    await assert.rejects(saveDiscount(h.db, actor, { artName: 'FL-185', pct: 12 }), /already has an extra discount/)
    await assert.rejects(saveDiscount(h.db, actor, { artName: 'FL-185', color: 'Pink', pct: 5 }), /no colour "Pink"/)
    await assert.rejects(saveDiscount(h.db, actor, { artName: 'FL-185', pct: 95 }), /at most 90%/)
    const list = await listDiscounts(h.db)
    assert.deepEqual(list.map((d) => [d.artName, d.color, d.pct, d.endsOn]).sort(), [['FL-185', '', 10, null], ['FL-185', 'Navy Blue', 15, '2099-01-31']])
    // An expired one is not sent to the shop.
    const old = await saveDiscount(h.db, actor, { artName: 'PUB-24', pct: 5, endsOn: '2020-01-01' })
    const extras = await buildShopStoreExtras(h.db)
    assert.deepEqual(extras.discounts.map((d) => d.artName).sort(), ['FL-185', 'FL-185'])
    await deleteDiscount(h.db, actor, old)
    assert.ok(all > 0)
  })

  test('a shop order carries the extra discount as the article note', async () => {
    const r = await placeShopOrderFor(h.db, { retailerId: 'V901', pinSetAt }, {
      lines: [{ itemId: ids.g, size: '6', qty: 2 }, { itemId: ids.n, size: '6', qty: 1 }, { itemId: ids.p, size: '6', qty: 3 }],
    })
    const o = (await h.db.execute<{ articleNotes: Record<string, { text?: string }> }>(sql`SELECT "articleNotes" FROM orders WHERE id = ${r.orderId}`)).rows[0]
    assert.deepEqual(o.articleNotes, { 'FL-185': { text: 'Shop extra discount 10% GREY BLACK; 15% NAVY BLUE' } })
  })

  test('home page: draft is not live until published', async () => {
    await saveShopPage(h.db, actor, { root: { props: { announcement: 'Draft', menu: [] } }, content: [] }, false)
    assert.equal((await buildShopStoreExtras(h.db)).page, null)
    await saveShopPage(h.db, actor, { root: { props: { announcement: 'Live', menu: [] } }, content: [{ type: 'Notice', props: { id: 'n', text: 'Hi', tone: 'green' } }] }, true)
    const page = (await buildShopStoreExtras(h.db)).page!
    assert.equal(page.root.props.announcement, 'Live')
    assert.equal(page.content[0].type, 'Notice')
  })
})
