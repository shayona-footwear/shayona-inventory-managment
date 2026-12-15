import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { billAsOfBill, billStartFor, cleanBillAs, isBillAs } from '../../lib/orders/bill-as'

describe('order bill as (Shayona / Sai / Cash)', () => {
  test('unknown or missing marks are Shayona', () => {
    assert.equal(cleanBillAs(undefined), 'shayona')
    assert.equal(cleanBillAs('SAI'), 'shayona')
    assert.equal(cleanBillAs('cash'), 'cash')
    assert.equal(isBillAs('sai'), true)
    assert.equal(isBillAs(''), false)
  })

  test('Shayona opens as the party GST type; a without-GST party still gets a GST bill', () => {
    assert.deepEqual(billStartFor('shayona', 'inter_state'), { walkIn: false, taxType: 'inter_state' })
    assert.deepEqual(billStartFor('shayona', 'untaxed'), { walkIn: false, taxType: 'intra_state' })
    assert.deepEqual(billStartFor('shayona', null), { walkIn: false, taxType: 'intra_state' })
  })

  test('Sai opens without GST, Cash opens as walk-in', () => {
    assert.deepEqual(billStartFor('sai', 'intra_state'), { walkIn: false, taxType: 'untaxed' })
    assert.deepEqual(billStartFor('cash', 'intra_state'), { walkIn: true, taxType: 'untaxed' })
  })

  test('no mark (older data) keeps the party type as before', () => {
    assert.deepEqual(billStartFor(undefined, 'untaxed'), { walkIn: false, taxType: 'untaxed' })
  })

  test('a bill leaves its series on the order, so billing again starts the same', () => {
    assert.equal(billAsOfBill('untaxed', false), 'sai')
    assert.equal(billAsOfBill('intra_state', false), 'shayona')
    assert.equal(billAsOfBill('inter_state', false), 'shayona')
    assert.equal(billAsOfBill('untaxed', true), 'cash')
    // Round trip: a Sai bill → Sai mark → opens as Sai again, even for a GST party.
    assert.deepEqual(billStartFor(billAsOfBill('untaxed', false), 'intra_state'), { walkIn: false, taxType: 'untaxed' })
  })
})
