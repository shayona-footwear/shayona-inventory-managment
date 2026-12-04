import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { ArticleDetail } from '../../lib/catalog/order-catalogue'
import { MIX_ID, isMixColour, withMixColour } from '../../lib/orders/mix-colour'
import { mergeMatrix } from '../../lib/orders/order-lines'

// FL-07 as the dev catalogue has it: Black + Navy, FL0007G 6–10 and FL0007U 11–13 (keys CODE:size).
const size = (id: number, articleId: number, sizeLabel: string, sortOrder: number, artCode: string, multi = true) =>
  ({ id, articleId, sizeLabel, sortOrder, artCode, key: multi ? `${artCode}:${sizeLabel}` : sizeLabel })
const fl07: ArticleDetail = {
  id: 10, artNumber: 'FL-07',
  colors: [
    { id: 1, articleId: 10, colorName: 'BLACK', colorHex: null, colorCode: 'BKBK' },
    { id: 2, articleId: 20, colorName: 'NAVY', colorHex: null, colorCode: 'NVNV' },
  ],
  sizes: [
    ...['6', '7', '8', '9', '10'].map((z, i) => size(100 + i, 10, z, i, 'FL0007G')),
    ...['11', '12', '13'].map((z, i) => size(110 + i, 10, z, 5 + i, 'FL0007U')),
    ...['6', '7', '8', '9', '10'].map((z, i) => size(200 + i, 20, z, i, 'FL0007G')),
    ...['11', '12', '13'].map((z, i) => size(210 + i, 20, z, 5 + i, 'FL0007U')),
  ],
}

describe('MIX colour in New Order (lib/orders/mix-colour)', () => {
  test('MIX comes first, with every size of the article once, in chart order', () => {
    const a = withMixColour(fl07)
    assert.equal(a.colors[0].colorName, 'MIX')
    assert.equal(a.colors[0].id, MIX_ID)
    assert.deepEqual(a.colors.slice(1), fl07.colors)
    const mix = a.sizes.filter(s => s.articleId === MIX_ID)
    assert.deepEqual(mix.map(s => s.key), ['6', '7', '8', '9', '10', '11', '12', '13'].map(z => `${Number(z) <= 10 ? 'FL0007G' : 'FL0007U'}:${z}`))
    // The colours' own sizes are untouched.
    assert.equal(a.sizes.filter(s => s.articleId === 10).length, 8)
  })

  test('one colour, or MIX already there: unchanged', () => {
    const one = { ...fl07, colors: fl07.colors.slice(0, 1) }
    assert.equal(withMixColour(one), one)
    const twice = withMixColour(withMixColour(fl07))
    assert.equal(twice.colors.filter(c => isMixColour(c.colorName)).length, 1)
  })

  test('a single-code article keys MIX sizes by size only', () => {
    const plain: ArticleDetail = {
      id: 5, artNumber: 'PU-1',
      colors: [{ id: 1, articleId: 5, colorName: 'RED', colorHex: null }, { id: 2, articleId: 6, colorName: 'BLUE', colorHex: null }],
      sizes: [size(1, 5, '7', 2, 'PU0001G', false), size(2, 5, '6', 1, 'PU0001G', false), size(3, 6, '8', 3, 'PU0001G', false)],
    }
    assert.deepEqual(withMixColour(plain).sizes.filter(s => s.articleId === MIX_ID).map(s => s.key), ['6', '7', '8'])
  })

  test('pairs typed under MIX become a MIX line with its codes', () => {
    const a = withMixColour(fl07)
    const out = mergeMatrix([], a, { [MIX_ID]: { 'FL0007G:7': 2, 'FL0007U:12': 1 } }, null, () => 'L1')
    assert.equal(out.added, 1)
    const [line] = out.lines
    assert.equal(line.colorName, 'MIX')
    assert.equal(line.colorId, MIX_ID)
    assert.deepEqual(line.quantities, { 'FL0007G:7': 2, 'FL0007U:12': 1 })
    assert.equal(line.sizes.find(s => s.key === 'FL0007U:12')?.artCode, 'FL0007U')
  })

  test('MIX is recognised in any case', () => {
    assert.equal(isMixColour(' mix '), true)
    assert.equal(isMixColour('MIXED'), false)
    assert.equal(isMixColour(null), false)
  })
})
