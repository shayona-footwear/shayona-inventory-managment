import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildInsights, cleanFilter, matchesFilter } from '../../lib/inventory/insights'

// One row per size: articleId, family name, code, colour, division, size, pairs, sold in 30 days.
const row = (articleId: number, artName: string, artCode: string, color: string, division: string, size: string, q: number, s30: number) =>
  ({ articleId, artName, artCode, color, colorCode: '', segment: 'Gents', division, skuId: articleId * 100 + Number(size), size, q, s7: 0, s30, s90: s30, lastSale: null, firstIn: null, historySince: null })

const rows = [
  row(1, 'SM-1078', 'SX1078G', 'Black', 'Sparx', '6', 10, 4), row(1, 'SM-1078', 'SX1078G', 'Black', 'Sparx', '7', 10, 2),
  row(2, 'SM-1078', 'SX1078G', 'Navy', 'Sparx', '6', 5, 1), row(2, 'SM-1078', 'SX1078G', 'Navy', 'Sparx', '7', 0, 0),
  row(3, 'SM-905', 'SX0905G', 'Grey', 'Sparx', '6', 3, 0), row(3, 'SM-905', 'SX0905G', 'Grey', 'Sparx', '7', 3, 0),
  row(4, 'FL-22', 'FL0022L', 'Pink', 'Flite', '6', 8, 5), row(4, 'FL-22', 'FL0022L', 'Pink', 'Flite', '7', 2, 0),
  row(5, 'X-1', 'X0001', 'Red', '', '6', 1, 0),
]
const now = new Date('2026-12-08T10:00:00Z')

test('nothing picked = the whole stock; pick lists come from every row', () => {
  const x = buildInsights(rows, [], now)
  assert.deepEqual(x.filter, { division: null, article: null })
  assert.equal(x.movers[30].pairs, 12)
  assert.deepEqual(x.options.divisions, ['Flite', 'Sparx'])
  assert.deepEqual(x.options.articles.map((a) => [a.name, a.divisions]), [['FL-22', ['Flite']], ['SM-905', ['Sparx']], ['SM-1078', ['Sparx']], ['X-1', []]])
})

test('division filter: totals, lists and size mix count only that division', () => {
  const x = buildInsights(rows, [], now, { division: 'flite' })
  assert.equal(x.movers[30].pairs, 5)
  assert.deepEqual(x.movers[30].rows.map((r) => r.artCode), ['FL0022L'])
  assert.deepEqual(x.sizes.map((s) => [s.key, s.pairs]), [['6', 8], ['7', 2]])
  assert.deepEqual(x.cut.rows.map((r) => r.articleId), [4])
  // The pick lists stay whole so another division can be picked.
  assert.deepEqual(x.options.divisions, ['Flite', 'Sparx'])
})

test('article filter: every colour and code of the family, nothing else', () => {
  const x = buildInsights(rows, [], now, { article: ' sm-1078 ' })
  assert.equal(x.movers[30].pairs, 7)
  assert.deepEqual(x.movers[30].rows.map((r) => r.articleId).sort(), [1, 2])
  assert.deepEqual(x.cut.rows.map((r) => r.articleId), [2])
  assert.deepEqual(x.sizes.map((s) => [s.key, s.sold, s.pairs]), [['6', 5, 15], ['7', 2, 10]])
  // Division + article that do not meet: empty, not an error.
  assert.equal(buildInsights(rows, [], now, { division: 'Flite', article: 'SM-1078' }).movers[30].pairs, 0)
})

test('filter cleaning and matching', () => {
  assert.deepEqual(cleanFilter({ division: '  ', article: null }), { division: null, article: null })
  assert.deepEqual(cleanFilter(undefined), { division: null, article: null })
  assert.equal(cleanFilter({ article: 'x'.repeat(500) }).article?.length, 120)
  assert.ok(matchesFilter({ division: 'Sparx', artName: '', artCode: 'SX1' }, { article: 'sx1' })) // no name: the code is the family
  assert.ok(!matchesFilter({ division: 'Sparx', artName: 'SM-1', artCode: 'SX1' }, { division: 'Flite' }))
})
