import { test } from 'node:test'
import assert from 'node:assert/strict'
import { groupByArticle, sizeRange } from '../../lib/inventory/insight-groups'
import type { InsightVariant } from '../../lib/inventory/insights'

const v = (articleId: number, artName: string, artCode: string, color: string, sizes: string[], pairs = 1): InsightVariant => ({
  articleId, artName, artCode, color, colorCode: '', segment: null, division: 'Sparx', pairs,
  sizes: sizes.map((size, i) => ({ skuId: articleId * 100 + i, size, pairs: 1, sold7: 0, sold30: 0, sold90: 0 })),
})

test('size range follows catalogue order, kids ranges wrap', () => {
  assert.equal(sizeRange(v(1, 'SM-1', 'X', 'Black', ['6', '7', '8', '9', '10'])), '6–10')
  assert.equal(sizeRange(v(1, 'SM-1', 'X', 'Black', ['11', '12', '13', '1'])), '11–1')
  assert.equal(sizeRange(v(1, 'SM-1', 'X', 'Black', ['7'])), '7')
  assert.equal(sizeRange(v(1, 'SM-1', 'X', 'Black', [])), '')
})

test('article → colour → size range; same colour under two codes is one colour', () => {
  const rows = [
    v(1, 'SM-905', 'SX0905G', 'Forest Green Copper', ['6', '10'], 28),
    v(2, 'SM-1078', 'SX1078G', 'Black Gold', ['6', '10'], 29),
    v(3, 'SM-905', 'SX0905G', 'Black Gold', ['6', '10'], 20),
    v(4, 'SM-905', 'SX0905S', 'black gold ', ['11', '1'], 30),
  ]
  const g = groupByArticle(rows, (r) => r.pairs, true)
  assert.deepEqual(g.map((a) => [a.article, a.total]), [['SM-905', 78], ['SM-1078', 29]])
  assert.deepEqual(g[0].colours.map((c) => [c.colour, c.total, c.ranges.map((x) => `${x.row.artCode} ${x.range}`)]), [
    ['Black Gold', 50, ['SX0905G 6–10', 'SX0905S 11–1']],
    ['Forest Green Copper', 28, ['SX0905G 6–10']],
  ])
  // Without byWeight the rows' own order is kept.
  assert.deepEqual(groupByArticle(rows, (r) => r.pairs).map((a) => a.article), ['SM-905', 'SM-1078'])
  assert.deepEqual(groupByArticle(rows, (r) => r.pairs)[0].colours.map((c) => c.colour), ['Forest Green Copper', 'Black Gold'])
})
