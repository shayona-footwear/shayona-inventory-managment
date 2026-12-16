import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { brandKey, cleanBrand, isRelaxoBrand, lineBrand, sideOfBrand, splitLines, splitsBill, unknownBrandMessage } from '../../lib/billing/bill-split'

describe('split bills: other brands never on a Shayona GST bill', () => {
  test('Relaxo divisions (any case) and the word Relaxo go on the Shayona bill', () => {
    for (const d of ['Sparx', 'Flite EVA', 'flite pu', 'BAHAMAS', 'Relaxo']) assert.equal(sideOfBrand(d), 'shayona', d)
    assert.equal(isRelaxoBrand('Sparx'), true)
  })

  test('any other brand or division goes on the Sai bill; blank is not known', () => {
    for (const b of ['OD', 'alora', 'Rub', 'OXFORD', 'Other', 'Paragon']) assert.equal(sideOfBrand(b), 'sai', b)
    assert.equal(sideOfBrand(''), null)
    assert.equal(sideOfBrand('   '), null)
    assert.equal(sideOfBrand(null), null)
  })

  test('brand of a line: box = Relaxo; else chosen, master, last bill', () => {
    assert.equal(lineBrand({ boxed: true, chosen: 'OD' }), 'Relaxo')
    assert.equal(lineBrand({ boxed: false, chosen: 'od', master: 'Sparx' }), 'OD')
    assert.equal(lineBrand({ boxed: false, master: 'Flite PU', last: 'OD' }), 'FLITE PU')
    assert.equal(lineBrand({ boxed: false, last: 'alora' }), 'ALORA')
    assert.equal(lineBrand({ boxed: false }), '')
  })

  test('the master\'s plain "Other" gives way to the brand it was billed as last time', () => {
    assert.equal(lineBrand({ boxed: false, master: 'Other', last: 'OD' }), 'OD')
    assert.equal(lineBrand({ boxed: false, master: 'Other', last: 'Relaxo' }), 'OTHER')
    assert.equal(lineBrand({ boxed: false, master: 'Other' }), 'OTHER')
    assert.equal(lineBrand({ boxed: false, master: 'Other', chosen: 'Rub' }), 'RUB')
  })

  test('only a GST party bill is split (not Sai, not walk-in)', () => {
    assert.equal(splitsBill({ taxType: 'intra_state', walkIn: false }), true)
    assert.equal(splitsBill({ taxType: 'inter_state', walkIn: false }), true)
    assert.equal(splitsBill({ taxType: 'untaxed', walkIn: false }), false)
    assert.equal(splitsBill({ taxType: 'intra_state', walkIn: true }), false)
  })

  test('lines are put on their bill; unknown ones are listed once', () => {
    const brands: Record<string, string> = { 'SS-702': 'Sparx', 'OD-1': 'OD', 'X-9': '' }
    const r = splitLines(
      [{ artNumber: 'SS-702' }, { artNumber: 'OD-1' }, { artNumber: 'X-9' }, { artNumber: 'X-9' }],
      (l) => brands[l.artNumber],
    )
    assert.deepEqual(r.shayona.map((l) => l.artNumber), ['SS-702'])
    assert.deepEqual(r.sai.map((l) => [l.artNumber, l.brand]), [['OD-1', 'OD']])
    assert.deepEqual(r.unknown, ['X-9'])
  })

  test('brand and article keys are tidy capitals', () => {
    assert.equal(cleanBrand('  od  shoes '), 'OD SHOES')
    assert.equal(brandKey(' od-1 '), 'OD-1')
    assert.match(unknownBrandMessage(['A', 'B', 'C', 'D', 'E', 'F', 'G']), /A, B, C, D, E and 2 more/)
  })
})
