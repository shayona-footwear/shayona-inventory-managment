// Edit bill by scanning: line changes and re-attaching money (pure). lib/billing/bill-edit.ts.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyBoxChanges, handRemainder, reattachAmounts, rebuildBillLines } from '../../lib/billing/bill-edit'
import { readBoxLabel } from '../../lib/billing/box-label'

const box = (articleCode: string, mrp: number | null, k = Math.random().toString(36)) => ({ dedupeKey: k, articleCode, mrp })

test('a box changes the line with its MRP and article, also when the bill uses the order name', () => {
  const lines = [{ artNumber: 'PUG-N42', mrp: 339.5, qty: 2, hsn: '6402' }, { artNumber: 'X', mrp: 160, qty: 3 }]
  const out = applyBoxChanges(lines, [box('PUGN42G', 339.5)], [])
  assert.deepEqual(out.map((l) => [l.artNumber, l.qty, l.hsn]), [['PUG-N42', 3, '6402'], ['X', 3, undefined]])
  assert.equal(lines[0].qty, 2, 'input not changed')
  // Another MRP of the same article is its own line, named by the box.
  const mrp2 = applyBoxChanges(lines, [box('PUGN42G', 349)], [])
  assert.deepEqual(mrp2.at(-1), { artNumber: 'PUGN42G', mrp: 349, qty: 1, hsn: null })
})

test('taking boxes off lowers the line and drops it at 0; a box with no line is refused', () => {
  const lines = [{ artNumber: 'PUG-N42', mrp: 339.5, qty: 2 }, { artNumber: 'X', mrp: 160, qty: 3 }]
  assert.deepEqual(applyBoxChanges(lines, [], [box('PUGN42G', 339.5)]).map((l) => l.qty), [1, 3])
  assert.deepEqual(applyBoxChanges(lines, [], [box('PUGN42G', 339.5), box('PUGN42G', 339.5)]).map((l) => l.artNumber), ['X'])
  assert.throws(() => applyBoxChanges(lines, [], [box('PUGN42G', 339.5), box('PUGN42G', 339.5), box('PUGN42G', 339.5)]), /No line/)
  assert.throws(() => applyBoxChanges(lines, [], [box('FL0548L', 239.5)]), /No line/)
})

test('money set against the bill goes back oldest first, up to the new total', () => {
  const credits = [{ id: 1, amountPaise: 50000 }, { id: 2, amountPaise: 30000 }]
  assert.deepEqual(reattachAmounts(credits, 100000), credits)
  assert.deepEqual(reattachAmounts(credits, 60000), [{ id: 1, amountPaise: 50000 }, { id: 2, amountPaise: 10000 }])
  assert.deepEqual(reattachAmounts(credits, 40000), [{ id: 1, amountPaise: 40000 }])
  assert.deepEqual(reattachAmounts(credits, 0), [])
})

test('the box label reader is the same on the screen and the server', () => {
  const l = readBoxLabel('A1PUGN42G-WHWH0006-0726R10MA0-339.50-1010-Z76BA-1006101722')
  assert.ok(l.ok)
  if (l.ok) assert.deepEqual([l.box.articleCode, l.box.sizeLabel, l.box.mrp], ['PUGN42G', '6', 339.5])
  assert.equal(readBoxLabel('PUGN42GWHWH0608A339.500109202610101004961646').ok, false) // outer carton
})

// ── Admin edit on the Direct Billing screen (owner, 1 Dec 2026) ──

test('hand pairs are what no box accounts for; a box with no line is ignored', () => {
  const lines = [{ artNumber: 'PUG-N42', mrp: 339.5, qty: 3, hsn: '6402' }, { artNumber: 'SF2115G', mrp: 499.5, qty: 8 }]
  const boxes = [box('PUGN42G', 339.5), box('FL0548L', 239.5)]
  assert.deepEqual(handRemainder(lines, boxes).map((l) => [l.artNumber, l.qty]), [['PUG-N42', 2], ['SF2115G', 8]])
})

test('rebuilt lines keep the bill names and HSN; hand pairs and boxes go on their lines', () => {
  const templates = [{ artNumber: 'PUG-N42', mrp: 339.5, qty: 3, hsn: '6402' }, { artNumber: 'SF2115G', mrp: 499.5, qty: 8, hsn: '6401' }]
  // Nothing changed: same lines back.
  const same = rebuildBillLines(templates, [{ artNumber: 'PUG-N42', mrp: 339.5, qty: 2 }, { artNumber: 'SF2115G', mrp: 499.5, qty: 8 }], [box('PUGN42G', 339.5)])
  assert.deepEqual(same, templates)
  // The 8 hand pairs of SF2115G replaced by 8 scanned boxes: same line, same name and HSN.
  const scanned = rebuildBillLines(templates, [{ artNumber: 'PUG-N42', mrp: 339.5, qty: 2 }],
    [box('PUGN42G', 339.5), ...Array.from({ length: 8 }, () => box('SF2115G', 499.5))])
  assert.deepEqual(scanned, templates)
  // A line with nothing left is dropped; a new article gets its own line.
  const moved = rebuildBillLines(templates, [], [box('FL0548L', 239.5)])
  assert.deepEqual(moved, [{ artNumber: 'FL0548L', mrp: 239.5, qty: 1, hsn: null }])
  // A hand pair typed for a new article.
  assert.deepEqual(rebuildBillLines([], [{ artNumber: 'NEW1', mrp: 100, qty: 2 }], []), [{ artNumber: 'NEW1', mrp: 100, qty: 2, hsn: null }])
})

test('a typed bill no. is read in its series: prefix optional, any case, digits padded; anything else is refused', async () => {
  const { parseTypedBillNo } = await import('../../lib/billing/bill-number')
  assert.deepEqual(parseTypedBillNo('12', '', 0), { billNo: '12', n: 12 })
  assert.deepEqual(parseTypedBillNo(' 0012 ', '', 0), { billNo: '12', n: 12 })
  assert.deepEqual(parseTypedBillNo('e7', 'E', 0), { billNo: 'E7', n: 7 })
  assert.deepEqual(parseTypedBillNo('7', 'E', 3), { billNo: 'E007', n: 7 })
  assert.deepEqual(parseTypedBillNo('SSP/26-27/45', 'SSP/26-27/', 0), { billNo: 'SSP/26-27/45', n: 45 })
  for (const bad of ['', '0', 'W7', 'E7A', '1.5', '12345678901']) assert.equal(parseTypedBillNo(bad, 'E', 0), null, bad)
  assert.equal(parseTypedBillNo('E7', '', 0), null, 'a Sai-looking number on a Shayona bill')
})
