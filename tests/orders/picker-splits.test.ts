import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanHelpers, mainPickerPairs } from '../../lib/orders/picker-splits'
import { billShares } from '../../lib/reports/pickers'

describe('cleanHelpers', () => {
  test('no helpers', () => {
    assert.deepEqual(cleanHelpers(undefined, 'a', 10), [])
    assert.deepEqual(cleanHelpers([], 'a', 10), [])
  })
  test('keeps helpers with their pairs', () => {
    assert.deepEqual(cleanHelpers([{ pickerId: ' b ', pairs: 180 }, { pickerId: 'c', pairs: '20' }], 'a', 400), [{ pickerId: 'b', pairs: 180 }, { pickerId: 'c', pairs: 20 }])
  })
  test('refuses bad helpers', () => {
    assert.throws(() => cleanHelpers([{ pickerId: '', pairs: 5 }], 'a', 10), /Choose who helped/)
    assert.throws(() => cleanHelpers([{ pickerId: 'b', pairs: 0 }], 'a', 10), /Type the pairs/)
    assert.throws(() => cleanHelpers([{ pickerId: 'b', pairs: 2.5 }], 'a', 10), /Type the pairs/)
    assert.throws(() => cleanHelpers([{ pickerId: 'a', pairs: 5 }], 'a', 10), /main picker cannot/)
    assert.throws(() => cleanHelpers([{ pickerId: 'b', pairs: 2 }, { pickerId: 'b', pairs: 3 }], 'a', 10), /twice/)
    assert.throws(() => cleanHelpers('x', 'a', 10), /not understood/)
  })
  test('the main picker must keep some pairs', () => {
    assert.throws(() => cleanHelpers([{ pickerId: 'b', pairs: 10 }], 'a', 10), /must keep some/)
    assert.deepEqual(cleanHelpers([{ pickerId: 'b', pairs: 9 }], 'a', 10), [{ pickerId: 'b', pairs: 9 }])
  })
})

describe('mainPickerPairs', () => {
  test('the rest, never below 0', () => {
    assert.equal(mainPickerPairs(400, [{ pairs: 180 }]), 220)
    assert.equal(mainPickerPairs(100, [{ pairs: 80 }, { pairs: 40 }]), 0)
  })
})

describe('billShares', () => {
  const divs = [{ division: 'Sparx', qty: 300 }, { division: 'Flite PU', qty: 100 }]
  test('one picker: the whole bill', () => {
    assert.deepEqual(billShares('a', 400, [], divs), [{ pickerId: 'a', main: true, pairs: 400, divisions: { Sparx: 300, 'Flite PU': 100 }, others: [] }])
  })
  test('helper gets his pairs, main the rest; divisions add up', () => {
    const s = billShares('a', 400, [{ pickerId: 'b', pairs: 100 }], divs)
    assert.deepEqual(s.map((x) => [x.pickerId, x.pairs, x.main, x.others]), [['a', 300, true, ['b']], ['b', 100, false, ['a']]])
    assert.deepEqual(s[1].divisions, { Sparx: 75, 'Flite PU': 25 })
    assert.deepEqual(s[0].divisions, { Sparx: 225, 'Flite PU': 75 })
  })
  test('rounding: every division still adds up to the bill', () => {
    const d = [{ division: 'Sparx', qty: 7 }, { division: 'Bahamas', qty: 4 }]
    const s = billShares('a', 11, [{ pickerId: 'b', pairs: 3 }, { pickerId: 'c', pairs: 5 }], d)
    for (const dv of ['Sparx', 'Bahamas']) assert.equal(s.reduce((t, x) => t + (x.divisions[dv] ?? 0), 0), dv === 'Sparx' ? 7 : 4)
    assert.equal(s.reduce((t, x) => t + x.pairs, 0), 11)
  })
})
