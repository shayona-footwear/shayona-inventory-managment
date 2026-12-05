import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { buildShopCatalogue } from '../../lib/shop/catalogue'

// Latest MRP in the retailer shop (owner, 4 Dec 2026): newest purchase bill or newest manufactured
// box of the same code; the MRP last seen at receiving / billing only when neither exists.
describe('retailer shop latest MRP (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const ids: Record<string, number> = {}
  let billNo = 0

  async function article(key: string, name: string, code: string, color: string, colorCode: string) {
    const a = await h.db.execute<{ id: number }>(sql`INSERT INTO articles ("artName","artCode",color,"colorCode") VALUES (${name},${code},${color},${colorCode}) RETURNING id`)
    ids[key] = Number(a.rows[0].id)
    await h.db.execute(sql`INSERT INTO article_sizes ("articleId","sizeLabel","sortOrder") VALUES (${ids[key]},'6',1),(${ids[key]},'7',2)`)
    await h.db.execute(sql`INSERT INTO article_photos ("articleId",url,pathname) VALUES (${ids[key]},${`https://x.test/${key}.jpg`},${`${key}.jpg`})`)
  }
  async function bill(date: string, lines: Array<[code: string, colour: string, mrp: number]>, status = 'expected') {
    billNo++
    const b = await h.db.execute<{ id: number }>(sql`INSERT INTO purchase_bills ("refNo","billDate","expectedOn","totalCartons","totalPairs","fileSha256",status)
      VALUES (${`T-${billNo}`},${date},${date},1,24,${`sha-${billNo}`},${status}) RETURNING id`)
    let n = 0
    for (const [code, colour, mrp] of lines) {
      await h.db.execute(sql`INSERT INTO purchase_bill_lines ("billId","lineNo","articleCode","colourCode","sizeFrom","sizeTo",cartons,"pairsPerCarton",pairs,mrp)
        VALUES (${Number(b.rows[0].id)},${++n},${code},${colour},'6','7',1,24,24,${mrp})`)
    }
  }
  const mrpOf = async (key: string) => (await buildShopCatalogue(h.db)).items.find((i) => i.id === ids[key])?.mrp ?? null

  before(async () => {
    h = await createHarness()
    await article('newBill', 'PU-77', 'PUGN77G', 'Black', 'BKBK')
    await article('mfgBox', 'PU-83', 'PUG083G', 'Black Red', 'BKRD')
    await article('seenOnly', 'PU-90', 'PUG090G', 'Grey', 'GYGY')
    await article('none', 'PU-91', 'PUG091G', 'Grey', 'GYGY')
    await article('colour', 'PU-28', 'PUG128G', 'Blue', 'BLBL')
    await article('cancelled', 'PU-29', 'PUG129G', 'Blue', 'BLBL')

    // PUGN77G: old bill 359.50, newer bill 399.50; a box sold yesterday still showed 359.50.
    await bill('2026-09-04', [['PUGN77G', 'BKBK', 359.5]])
    await bill('2026-11-28', [['PUGN77G', 'BRBR', 399.5]])
    await h.db.execute(sql`INSERT INTO article_mrps ("artCode", mrp, "lastSeenAt") VALUES ('PUGN77G', 359.5, now())`)
    // PUG083G: bill of Oct at 254.50, then boxes made in Nov at 274.50.
    await bill('2026-10-27', [['PUG083G', 'BKRD', 254.5]])
    await h.db.execute(sql`INSERT INTO article_mrps ("artCode", mrp, "mfgYm", "lastSeenAt") VALUES ('PUG083G', 274.5, 202611, now() - interval '5 days')`)
    // PUG090G: no bill, no manufacture month: the MRP seen most recently.
    await h.db.execute(sql`INSERT INTO article_mrps ("artCode", mrp, "lastSeenAt") VALUES ('PUG090G', 299.5, now() - interval '9 days'), ('PUG090G', 309.5, now())`)
    // PUG128G: one bill, two colours at different MRPs: this colour's own.
    await bill('2026-11-28', [['PUG128G', 'OLOL', 364.5], ['PUG128G', 'BLBL', 344.5]])
    // PUG129G: a cancelled bill does not count.
    await bill('2026-11-01', [['PUG129G', 'BLBL', 249.5]])
    await bill('2026-11-30', [['PUG129G', 'BLBL', 999]], 'cancelled')
  })
  after(async () => { await h?.close() })

  test('the newest purchase bill wins over an older MRP seen at billing', async () => {
    assert.equal(await mrpOf('newBill'), 399.5)
  })
  test('boxes made after the last bill win', async () => {
    assert.equal(await mrpOf('mfgBox'), 274.5)
  })
  test('without a bill or manufacture month: the MRP seen most recently', async () => {
    assert.equal(await mrpOf('seenOnly'), 309.5)
  })
  test('nothing known: no MRP', async () => {
    assert.equal(await mrpOf('none'), null)
  })
  test('on one bill the same colour comes first', async () => {
    assert.equal(await mrpOf('colour'), 344.5)
  })
  test('cancelled bills are ignored', async () => {
    assert.equal(await mrpOf('cancelled'), 249.5)
  })
})
