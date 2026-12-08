import { test } from 'node:test'
import assert from 'node:assert/strict'
import { madeRange } from '../../lib/inventory/dated-stock'

test('made month range: YYYY-MM only, open ends allowed, reversed range swapped', () => {
  assert.deepEqual(madeRange('2024-01', '2024-06'), { from: '2024-01', to: '2024-06' })
  assert.deepEqual(madeRange('2024-06', '2024-01'), { from: '2024-01', to: '2024-06' })
  assert.deepEqual(madeRange('', ' 2024-06 '), { from: null, to: '2024-06' })
  assert.deepEqual(madeRange(undefined, undefined), { from: null, to: null })
  assert.throws(() => madeRange('2024-13', null))
  assert.throws(() => madeRange("2024-01'; drop", null))
})
