import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { articleOnOrder, checkBox, matchBoxesToOrder, orderCheck } from '../../lib/billing/order-receipt'

// ⚡ Direct bill of an order (owner, 27 Nov 2026): scanned boxes against the ordered lines.
describe('order receipt: boxes against the order', () => {
  const items = [
    { id: 1, artNumber: 'PUG-N42', artCode: 'PUGN42G', sizeNumber: '6', quantityOrdered: 2 },
    { id: 2, artNumber: 'PUG-N42', artCode: 'PUGN42G', sizeNumber: '7', quantityOrdered: 1 },
    { id: 3, artNumber: 'SS-101', artCode: 'SS0101C', sizeNumber: '11', quantityOrdered: 1 },
  ]
  test('boxes fill their lines; short lines and extras are reported', () => {
    const r = matchBoxesToOrder(items, [
      { articleCode: 'PUGN42G', sizeLabel: '6' }, { articleCode: 'PUGN42G', sizeLabel: '6' },
      { articleCode: 'PUGN42G', sizeLabel: '6' }, // a third size 6: more than ordered
      { articleCode: 'PUGN42G', sizeLabel: '8' }, // not on the order
    ])
    assert.deepEqual([...r.received], [[1, 2], [2, 0], [3, 0]])
    assert.deepEqual(r.short.map(s => [s.itemId, s.ordered, s.got]), [[2, 1, 0], [3, 1, 0]])
    assert.deepEqual(r.extra, [{ label: 'PUGN42G size 6', qty: 1 }, { label: 'PUGN42G size 8', qty: 1 }])
  })
  test('a line with an article code needs that exact code (SS0101S 11 is not SS0101C 11)', () => {
    const r = matchBoxesToOrder(items, [{ articleCode: 'SS0101S', sizeLabel: '11' }, { articleCode: 'SS0101C', sizeLabel: '11' }])
    assert.equal(r.received.get(3), 1)
    assert.deepEqual(r.extra, [{ label: 'SS0101S size 11', qty: 1 }])
  })
  test('colour: a line whose colour has a code takes only boxes of that colour (WHITE BLACK ≠ BLACK WHITE)', () => {
    const coloured = [
      { id: 1, artNumber: 'FL-370', artCode: 'FL0370G', sizeNumber: '7', quantityOrdered: 2, colourCode: 'WHBK' },
      { id: 2, artNumber: 'FL-370', artCode: 'FL0370G', sizeNumber: '8', quantityOrdered: 1, colourCode: null }, // colour has no code yet
    ]
    const r = matchBoxesToOrder(coloured, [
      { articleCode: 'FL0370G', sizeLabel: '7', colourCode: 'BKWH' }, // wrong colour
      { articleCode: 'FL0370G', sizeLabel: '7', colourCode: 'WHBK' },
      { articleCode: 'FL0370G', sizeLabel: '8', colourCode: 'BKWH' }, // no code on the line: article + size
    ])
    assert.deepEqual([...r.received], [[1, 1], [2, 1]])
    assert.deepEqual(r.extra, [{ label: 'FL0370G BKWH size 7', qty: 1 }])
  })
  test('lines that share article and size fill in order', () => {
    const two = [
      { id: 1, artNumber: 'FL-02', artCode: null, sizeNumber: '7', quantityOrdered: 1 },
      { id: 2, artNumber: 'FL-02', artCode: null, sizeNumber: '7', quantityOrdered: 2 },
    ]
    const r = matchBoxesToOrder(two, [{ articleCode: 'FL0002G', sizeLabel: '7' }, { articleCode: 'FL0002G', sizeLabel: '7' }])
    assert.deepEqual([...r.received], [[1, 1], [2, 1]])
  })
})

// Order check per article (owner, 4 Dec 2026): one card per article, size and colour changes marked in it.
describe('order check: per article, with size and colour changes', () => {
  const items = [
    { id: 1, artNumber: 'FL-370', artCode: 'FL0370G', colorNumber: 'White Black', colourCode: 'WHBK', sizeNumber: '7', quantityOrdered: 2 },
    { id: 2, artNumber: 'FL-370', artCode: 'FL0370G', colorNumber: 'White Black', colourCode: 'WHBK', sizeNumber: '10', quantityOrdered: 1 },
    { id: 3, artNumber: 'FL-370', artCode: 'FL0370G', colorNumber: 'White Black', colourCode: 'WHBK', sizeNumber: '8', quantityOrdered: 1 },
    { id: 4, artNumber: 'SS-101', artCode: 'SS0101C', colorNumber: 'Black', colourCode: null, sizeNumber: '11', quantityOrdered: 1 },
  ]
  const box = (articleCode: string, sizeLabel: string, colourCode: string | null = null) => ({ articleCode, sizeLabel, colourCode })

  test('ordered articles in order, colours as rows, sizes sorted as numbers', () => {
    const r = orderCheck(items, [box('FL0370G', '7', 'WHBK'), box('SS0101C', '11', 'BK')])
    assert.deepEqual(r.articles.map(a => [a.artNumber, a.got, a.ordered]), [['FL-370', 1, 4], ['SS-101', 1, 1]])
    assert.deepEqual(r.articles[0].colours.map(c => [c.colour, c.ordered, c.sizes.map(s => `${s.size}:${s.got}/${s.ordered}`)]),
      [['WHITE BLACK', true, ['7:1/2', '8:0/1', '10:0/1']]])
    assert.deepEqual(r.notOrdered, [])
  })

  test('a size not ordered sits in its colour row as a size change', () => {
    const r = orderCheck(items, [box('FL0370G', '9', 'WHBK')])
    const a = r.articles[0]
    assert.deepEqual(a.changes, { size: 1, colour: 0, more: 0 })
    assert.deepEqual(a.colours[0].sizes.find(s => s.size === '9'), { size: '9', ordered: 0, got: 0, extra: 1, change: 'size' })
  })

  test('a colour not ordered gets its own row; more than ordered is marked on the ordered size', () => {
    const r = orderCheck(items, [box('FL0370G', '7', 'BKWH'), box('FL0370G', '8', 'WHBK'), box('FL0370G', '8', 'WHBK')])
    const a = r.articles[0]
    assert.deepEqual(a.changes, { size: 0, colour: 1, more: 1 })
    assert.deepEqual(a.colours[1], { colour: 'BKWH', ordered: false, sizes: [{ size: '7', ordered: 0, got: 0, extra: 1, change: 'colour' }] })
    assert.deepEqual(a.colours[0].sizes.find(s => s.size === '8'), { size: '8', ordered: 1, got: 1, extra: 1, change: 'more' })
  })

  test('an article not on the order is listed apart', () => {
    const r = orderCheck(items, [box('PUGN42G', '6', 'BK'), box('PUGN42G', '6', 'BK'), box('SS0101S', '11')])
    assert.deepEqual(r.notOrdered, [
      { articleCode: 'PUGN42G', label: 'PUGN42G BK size 6', qty: 2 },
      { articleCode: 'SS0101S', label: 'SS0101S size 11', qty: 1 },
    ])
    assert.ok(r.articles.every(a => a.changes.size + a.changes.colour + a.changes.more === 0))
  })

  test('the check after one scan says what the box is for the order', () => {
    const before = [box('FL0370G', '7', 'WHBK')]
    assert.deepEqual(checkBox(items, before, box('FL0370G', '7', 'WHBK')), { kind: 'ok', colour: 'WHITE BLACK', got: 2, ordered: 2 })
    assert.deepEqual(checkBox(items, [...before, ...before], box('FL0370G', '7', 'WHBK')), { kind: 'more', colour: 'WHITE BLACK', ordered: 2 })
    assert.deepEqual(checkBox(items, [], box('FL0370G', '9', 'WHBK')), { kind: 'size', colour: 'WHITE BLACK', orderedSizes: ['7', '8', '10'] })
    assert.deepEqual(checkBox(items, [], box('FL0370G', '7', 'BKWH')), { kind: 'colour', orderedColours: ['WHITE BLACK'] })
    assert.deepEqual(checkBox(items, [], box('PUGN42G', '6')), { kind: 'notOrdered' })
    assert.equal(articleOnOrder(items, 'FL0370G'), true)
    assert.equal(articleOnOrder(items, 'SS0101S'), false)
  })
})
