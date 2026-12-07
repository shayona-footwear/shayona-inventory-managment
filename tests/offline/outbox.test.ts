// The phone's outbox (lib/outbox.ts): one list per user, oldest first, refused kept with the reason,
// damaged storage skipped, a full phone reported.

import { beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { isNetworkError, markRefused, onOutboxChange, putItem, readOutbox, removeItem, type OutboxItem } from '../../lib/outbox'

// lib/outbox touches `window` only when called, so the fake can be set up after the import.
const store = new Map<string, string>()
let full = false
const g = globalThis as Record<string, unknown>
g.window = Object.assign(new EventTarget(), {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { if (full) throw new Error('QuotaExceededError'); store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  },
})

const item = (clientId: string, savedAt: number, kind: OutboxItem['kind'] = 'collection'): OutboxItem => ({
  clientId, kind, savedAt, label: 'Om Shoes', summary: '₹500.00 CASH', payload: { clientId }, status: 'waiting',
})

describe('phone outbox (lib/outbox)', () => {
  beforeEach(() => { store.clear(); full = false })

  test('oldest first, replaced by clientId, one list per user', () => {
    assert.equal(putItem('u1', item('b', 2)), true)
    putItem('u1', item('a', 1))
    putItem('u1', { ...item('b', 2), summary: 'changed' })
    putItem('u2', item('c', 3, 'order'))
    assert.deepEqual(readOutbox('u1').map((x) => x.clientId), ['a', 'b'])
    assert.equal(readOutbox('u1')[1].summary, 'changed')
    assert.deepEqual(readOutbox('u2').map((x) => x.clientId), ['c'])
    assert.deepEqual(readOutbox(''), [])
  })

  test('refused keeps the reason; removed is gone; changes are announced', () => {
    let changes = 0
    const stop = onOutboxChange(() => { changes++ })
    putItem('u1', item('a', 1))
    markRefused('u1', 'a', 'Credit hold: unpaid 120 days')
    assert.deepEqual(readOutbox('u1').map((x) => [x.status, x.error]), [['refused', 'Credit hold: unpaid 120 days']])
    removeItem('u1', 'a')
    assert.deepEqual(readOutbox('u1'), [])
    stop()
    assert.equal(changes, 3)
  })

  test('damaged storage is skipped; a full phone says so', () => {
    store.set('shayona.outbox.v1:u1', JSON.stringify([item('a', 1), { clientId: 'x' }, 'junk']))
    assert.deepEqual(readOutbox('u1').map((x) => x.clientId), ['a'])
    store.set('shayona.outbox.v1:u1', '{not json')
    assert.deepEqual(readOutbox('u1'), [])
    full = true
    assert.equal(putItem('u1', item('b', 2)), false)
  })

  test('network failures are told apart from refusals', () => {
    assert.equal(isNetworkError(new TypeError('Failed to fetch')), true)
    assert.equal(isNetworkError(new Error('Load failed')), true)
    assert.equal(isNetworkError(new Error('Type the cheque number.')), false)
  })
})
