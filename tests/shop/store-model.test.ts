import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { ShopItem } from '../../lib/shop/catalogue'
import {
  buildProducts, codePrefixes, discountFor, facets, filterFromParams, filterProducts, filterToParams, mrpText, todayInIndia,
} from '../../lib/shop/store-model'
import { cleanShopPage, defaultShopPage } from '../../lib/shop/page-model'

let nextId = 1
function item(p: Partial<ShopItem> & { name: string; code: string; color: string; sizes: string[] }): ShopItem {
  return { id: nextId++, colorCode: 'BKBK', segment: null, division: 'Flite EVA', mrp: null, photos: [`https://x.public.blob.vercel-storage.com/${p.code}.webp`], ...p }
}

// FL-185 Grey Black as it is on development: four article codes, one per size range (4 Dec 2026).
const fl185 = [
  item({ name: 'FL-185', code: 'FL0185G', color: 'Grey Black', segment: 'Gents', sizes: ['6', '7', '8', '9', '10'], mrp: 299 }),
  item({ name: 'FL-185', code: 'FL0185L', color: 'Grey Black', segment: 'Ladies', sizes: ['4', '5'], mrp: 279 }),
  item({ name: 'FL-185', code: 'FL0185B', color: 'Grey Black', segment: 'Kids', sizes: ['1', '2', '3'], mrp: 249 }),
  item({ name: 'FL-185', code: 'FL0185S', color: 'Grey Black', segment: null, sizes: ['11', '12'], mrp: 229 }),
]
const others = [
  item({ name: 'FL-185', code: 'FL0185G', color: 'Navy Blue', segment: 'Gents', sizes: ['6', '7', '8'], mrp: 299 }),
  item({ name: 'PUB-24', code: 'PUB024L', color: 'Black', segment: 'Ladies', division: 'Flite PU', sizes: ['4', '5', '6'], mrp: 499 }),
  item({ name: 'PUC-03', code: 'PUC003G', color: 'Brown', segment: 'Gents', division: 'Flite PU', sizes: ['6', '7'], mrp: 599 }),
  item({ name: 'SS-101', code: 'SS0101G', color: 'Camel', segment: 'Gents', division: 'Sparx', sizes: ['6', '7'] }),
]

describe('shop store products', () => {
  const products = buildProducts([...fl185, ...others], { [fl185[0].id]: 'Slipper', [others[1].id]: 'Sandal' }, [], '2026-12-04')

  test('one product per article name + colour (the size-range codes no longer repeat)', () => {
    assert.equal(products.length, 5)
    const grey = products.find((p) => p.key === 'FL-185|grey black')!
    assert.equal(grey.ranges.length, 4)
  })

  test('size ranges run smallest first: 11–12, 1–3, 4–5, 6–10', () => {
    const grey = products.find((p) => p.key === 'FL-185|grey black')!
    assert.deepEqual(grey.ranges.map((r) => r.label), ['11–12', '1–3', '4–5', '6–10'])
    assert.deepEqual(grey.ranges.map((r) => r.item.code), ['FL0185S', 'FL0185B', 'FL0185L', 'FL0185G'])
    assert.equal(mrpText(grey), '₹229 – ₹299')
    assert.deepEqual(grey.segments, ['Kids', 'Ladies', 'Gents'])
  })

  test('a filter matches when any size range matches', () => {
    assert.deepEqual(filterProducts(products, { segment: 'Kids' }).map((p) => p.key), ['FL-185|grey black'])
    assert.deepEqual(filterProducts(products, { type: 'Slipper' }).map((p) => p.key), ['FL-185|grey black'])
    assert.deepEqual(filterProducts(products, { size: '12' }).map((p) => p.key), ['FL-185|grey black'])
  })

  test('PUB & PUC: article code starts with either', () => {
    assert.deepEqual(codePrefixes(' pub, PUC;'), ['PUB', 'PUC'])
    assert.deepEqual(filterProducts(products, { codes: 'PUB, PUC' }).map((p) => p.name), ['PUB-24', 'PUC-03'])
  })

  test('search needs every word, in any order', () => {
    assert.deepEqual(filterProducts(products, { q: 'navy fl 185' }).map((p) => p.key), ['FL-185|navy blue'])
    assert.equal(filterProducts(products, { q: 'navy sandal' }).length, 0)
  })

  test('MRP sort keeps articles without an MRP last', () => {
    assert.deepEqual(filterProducts(products, {}, 'mrp-asc').map((p) => p.name).at(-1), 'SS-101')
  })

  test('menu values come from the products', () => {
    const f = facets(products)
    assert.deepEqual(f.divisions, ['Flite EVA', 'Flite PU', 'Sparx'])
    assert.deepEqual(f.segments, ['Kids', 'Ladies', 'Gents'])
    assert.deepEqual(f.types, ['Sandal', 'Slipper'])
  })
})

describe('extra discounts', () => {
  const ds = [
    { artName: 'FL-185', color: '', pct: 10, endsOn: null },
    { artName: 'fl-185', color: 'navy blue', pct: 15, endsOn: '2026-12-10' },
    { artName: 'PUB-24', color: '', pct: 5, endsOn: '2026-12-03' },
  ]
  test('the colour’s own discount wins over the all-colours one', () => {
    assert.equal(discountFor(ds, 'FL-185', 'Navy Blue', '2026-12-04')?.pct, 15)
    assert.equal(discountFor(ds, 'FL-185', 'Grey Black', '2026-12-04')?.pct, 10)
  })
  test('a discount ends after its last day (India date)', () => {
    assert.equal(discountFor(ds, 'PUB-24', 'Black', '2026-12-03')?.pct, 5)
    assert.equal(discountFor(ds, 'PUB-24', 'Black', '2026-12-04'), null)
    assert.equal(discountFor(ds, 'FL-185', 'Navy Blue', '2026-12-11')?.pct, 10)
    // 31 Dec 20:00 UTC is already 1 Jan in India.
    assert.equal(todayInIndia(Date.parse('2026-12-31T20:00:00Z')), '2027-01-01')
  })
  test('products carry it and the discount filter finds them', () => {
    const products = buildProducts([...fl185, ...others], {}, ds, '2026-12-04')
    assert.deepEqual(filterProducts(products, { discount: true }, 'discount').map((p) => [p.key, p.discount?.pct]), [['FL-185|navy blue', 15], ['FL-185|grey black', 10]])
  })
})

describe('filters in the address', () => {
  test('round trip', () => {
    const f = { division: 'Flite PU', codes: 'PUB, PUC', discount: true, minMrp: 200, q: 'black' }
    assert.deepEqual(filterFromParams(filterToParams(f)), f)
  })
  test('junk is ignored', () => {
    assert.deepEqual(filterFromParams(new URLSearchParams('discount=yes&min=abc&p=x')), {})
  })
})

describe('shop page saved by the editor', () => {
  test('the starting page survives cleaning unchanged in shape', () => {
    const d = defaultShopPage()
    const c = cleanShopPage(d)
    assert.equal(c.content.length, d.content.length)
    assert.deepEqual(c.root.props.menu.map((m) => m.label), d.root.props.menu.map((m) => m.label))
  })
  test('unknown sections, outside pictures and false switches are dropped', () => {
    const c = cleanShopPage({
      root: { props: { announcement: '  Hello   there ', menu: [{ label: '', filter: {} }, { label: 'Winter', filter: { codes: 'PUB', discount: false, division: '' } }] } },
      content: [
        { type: 'Script', props: { id: 'x', html: '<script>' } },
        { type: 'Banner', props: { id: 'b1', title: 'Sale', image: 'https://evil.example.com/a.jpg', tone: 'pink', size: 'large', filter: { discount: true } } },
        { type: 'ProductRow', props: { id: 'r1', title: 'Row', limit: 500, sort: 'random', filter: { minMrp: '100' } } },
      ],
    })
    assert.equal(c.root.props.announcement, 'Hello there')
    assert.deepEqual(c.root.props.menu, [{ label: 'Winter', filter: { codes: 'PUB' } }])
    assert.deepEqual(c.content.map((b) => b.type), ['Banner', 'ProductRow'])
    const banner = c.content[0].props as { image: string; tone: string; filter: object }
    assert.equal(banner.image, '')
    assert.equal(banner.tone, 'brand')
    assert.deepEqual(banner.filter, { discount: true })
    const row = c.content[1].props as { limit: number; sort: string; filter: object }
    assert.equal(row.limit, 60)
    assert.equal(row.sort, 'featured')
    assert.deepEqual(row.filter, { minMrp: 100 })
  })
})
