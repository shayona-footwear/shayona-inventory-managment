import { test } from 'node:test'
import assert from 'node:assert/strict'
import { madeOf } from '../../lib/inventory/stock-queries'
import { BOX_SAMPLES, CARTON_SAMPLES } from '../qr/corpus'

test('movement MFG: stored box month first, else read from the billed box or carton label', () => {
  assert.equal(madeOf({ mfgYear: 2025, mfgMonth: 7, boxRaw: null, cartonRaw: null }), '2025-07')
  const box = BOX_SAMPLES[0]
  const [mm, yyyy] = box.mfg.split('/')
  assert.equal(madeOf({ mfgYear: null, boxRaw: box.raw }), `${yyyy}-${mm}`)
  const carton = CARTON_SAMPLES.find((c) => c.date)!
  assert.equal(madeOf({ mfgYear: null, boxRaw: null, cartonRaw: carton.raw }), carton.date)
  // Hand count / correction / undo: no label, no MFG.
  assert.equal(madeOf({ mfgYear: null, boxRaw: null, cartonRaw: null }), null)
  assert.equal(madeOf({ mfgYear: null, boxRaw: 'not a label' }), null)
})
