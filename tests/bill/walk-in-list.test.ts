import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { matchWalkIns, phoneKey, rememberWalkIn, tidyWalkIns, walkInByPhone } from '../../lib/billing/walk-in-list'

describe('walk-in customers remembered', () => {
  test('same name with different phones stays two people; a name without phone drops when it has one', () => {
    const t = tidyWalkIns([
      { name: 'Ramesh  Patel', phone: '98250 11111' },
      { name: 'ramesh patel', phone: '' },
      { name: 'Ramesh Patel', phone: '9825022222' },
      { name: 'Suresh', phone: '' },
      { name: 'Ramesh Patel', phone: '+91 98250 11111' }, // same number written another way
    ])
    assert.deepEqual(t, [
      { name: 'Ramesh Patel', phone: '98250 11111' },
      { name: 'Ramesh Patel', phone: '9825022222' },
      { name: 'Suresh', phone: '' },
    ])
  })

  test('phone compared on the last 10 digits', () => {
    assert.equal(phoneKey('+91 98250-11111'), '9825011111')
    assert.equal(phoneKey('098250 11111'), '9825011111')
  })

  test('typing suggests names starting with it first, then containing it, or by phone', () => {
    const list = [{ name: 'Mahesh Shah', phone: '9000000001' }, { name: 'Ramesh Patel', phone: '9825011111' }, { name: 'Rameshwar', phone: '' }]
    assert.deepEqual(matchWalkIns(list, 'rame').map((c) => c.name), ['Ramesh Patel', 'Rameshwar'])
    assert.deepEqual(matchWalkIns(list, 'shah').map((c) => c.name), ['Mahesh Shah'])
    assert.deepEqual(matchWalkIns(list, '98250').map((c) => c.name), ['Ramesh Patel'])
    assert.deepEqual(matchWalkIns(list, ''), [])
    // Already typed in full and nothing to fill: no suggestion.
    assert.deepEqual(matchWalkIns(list, 'Rameshwar'), [])
  })

  test('a known phone finds its customer only when it is one person', () => {
    const list = [{ name: 'A', phone: '9825011111' }, { name: 'B', phone: '9825022222' }, { name: 'C', phone: '9825022222' }]
    assert.equal(walkInByPhone(list, '98250 11111')?.name, 'A')
    assert.equal(walkInByPhone(list, '9825022222'), null)
    assert.equal(walkInByPhone(list, '98250'), null)
  })

  test('a new bill puts the customer on top, phone filled in', () => {
    const list = rememberWalkIn([{ name: 'Suresh', phone: '' }, { name: 'Mahesh', phone: '1' }], { name: 'suresh', phone: '9825033333' })
    assert.deepEqual(list[0], { name: 'suresh', phone: '9825033333' })
    assert.equal(list.length, 2)
  })
})
