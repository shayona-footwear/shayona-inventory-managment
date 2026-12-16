import { test } from 'node:test'
import assert from 'node:assert/strict'
import { labelSkeleton, parseLabelText, pickColour } from '../../lib/scanner/label-text'

test('skeleton: OCR look-alikes share one shape', () => {
  assert.equal(labelSkeleton('SFO2O4G'), labelSkeleton('SF0204G'))
  assert.equal(labelSkeleton('PU6I95G'), labelSkeleton('PUG195G'))
  assert.equal(labelSkeleton('FLOO2OL'), labelSkeleton('FL0020L'))
  assert.notEqual(labelSkeleton('PUG195G'), labelSkeleton('PUG196G'))
})

test('printed full box code is read field by field', () => {
  const g = parseLabelText('some text\nA1PUG195G-BKBK0010-0726R10MA0-479.50-1010-AEBM6-0978637586\n')
  assert.equal(g.fromCode, true)
  assert.equal(g.articleCandidates[0], 'PUG195G')
  assert.equal(g.colourCandidates[0], 'BKBK')
  assert.equal(g.size, '10')
  assert.equal(g.mrp, 479.5)
  assert.equal(g.mfgMonth, 7)
  assert.equal(g.mfgYear, 2026)
})

test('printed full box code split over a line break, with O for 0', () => {
  const g = parseLabelText('A1SF0204G-GYBK0OO6-\n1026R11MA0-339.50-1011')
  assert.equal(g.fromCode, true)
  assert.equal(g.size, '6')
  assert.equal(g.mrp, 339.5)
  assert.equal(g.mfgMonth, 10)
  assert.equal(g.mfgYear, 2026)
})

test('labelled fields on a printed label', () => {
  const g = parseLabelText(`RELAXO FOOTWEARS LIMITED
ART NO: PUG 195G   COLOUR: BKBK
SIZE: 8     QTY: 1 PAIR
M.R.P. ₹ 479.50 (Inclusive of all taxes)
MFD: 07/2026`)
  assert.equal(g.fromCode, false)
  assert.equal(g.articleCandidates[0], 'PUG195G')
  assert.equal(g.colourCandidates[0], 'BKBK')
  assert.equal(g.size, '8')
  assert.equal(g.mrp, 479.5)
  assert.equal(g.mfgMonth, 7)
  assert.equal(g.mfgYear, 2026)
})

test('month names and Rs.', () => {
  const g = parseLabelText('Article SS0703G\nUK 7\nMRP Rs. 649.00\nMonth & Year of Mfg: OCT 2026')
  assert.ok(g.articleCandidates.includes('SS0703G'))
  assert.equal(g.size, '7')
  assert.equal(g.mrp, 649)
  assert.equal(g.mfgMonth, 10)
  assert.equal(g.mfgYear, 2026)
})

test('unlabelled code-shaped words become candidates; plain words do not', () => {
  const g = parseLabelText('FLITE  FL0020L  BLACK  RELAXO')
  assert.ok(g.articleCandidates.includes('FL0020L'))
  assert.ok(!g.articleCandidates.includes('RELAXO'))
  assert.equal(g.size, null)
  assert.equal(g.mrp, null)
})

test('nothing readable → empty guess', () => {
  const g = parseLabelText('~~ ,, ..')
  assert.equal(g.articleCandidates.length, 0)
  assert.equal(g.size, null)
})

test('size outside 1–13 is not taken', () => {
  assert.equal(parseLabelText('SIZE: 44').size, null)
})

test('colour: code on the label, look-alike code, or one printed colour name; never a guess', () => {
  const colours = [{ code: 'BKBK', name: 'BLACK' }, { code: 'WHWH', name: 'WHITE' }]
  assert.equal(pickColour(parseLabelText('COLOUR: BKBK'), 'COLOUR: BKBK', colours), 'BKBK')
  assert.equal(pickColour(parseLabelText('COL: 8K8K'), 'COL: 8K8K', colours), 'BKBK')
  assert.equal(pickColour(parseLabelText('PUG195G White'), 'PUG195G White', colours), 'WHWH')
  assert.equal(pickColour(parseLabelText('PUG195G Black White'), 'PUG195G Black White', colours), null)
  assert.equal(pickColour(parseLabelText('PUG195G'), 'PUG195G', [{ code: 'BKBK', name: 'BLACK' }]), null)
})

test('real OCR output of a mock label: ₹ read as Z, small code misread; big print wins', () => {
  const text = `RELAXO FOOTWEARS LIMITED

ART NO: PUG195G COLOUR: BKBK

SIZE: 8 QTY: 1PARR

M.R.P. Z 479.50 (Incl. of all taxes)

MFD: 07/2026

ALPUGL95G-BKBKOOOS -0726R10MAR-479. 50-1010 HC

2YM-@978637111`
  const g = parseLabelText(text)
  assert.equal(g.fromCode, true)
  assert.equal(g.articleCandidates[0], 'PUG195G')
  assert.ok(g.articleCandidates.includes('PUGL95G'))
  assert.ok(!g.articleCandidates.some((c) => /^(SIZE|QTY|MFD|NO)/.test(c)))
  assert.equal(g.colourCandidates[0], 'BKBK')
  assert.equal(g.size, '8') // the small code says "OOOS" (5): the big SIZE wins
  assert.equal(g.mrp, 479.5)
  assert.equal(g.mfgMonth, 7)
  assert.equal(g.mfgYear, 2026)
})

test('MRP without paise, and paise split by a space', () => {
  assert.equal(parseLabelText('MRP: 649/-').mrp, 649)
  assert.equal(parseLabelText('M R P ₹ 339. 50').mrp, 339.5)
  assert.equal(parseLabelText('MRP F 289.50 incl').mrp, 289.5)
})

// ── Form fill (lib/scanner/label-form.ts): a blank beats a wrong value ──
import { labelFormFill } from '../../lib/scanner/label-form'

const BH = { artCode: 'BH0369G', artName: 'BHG-369', exact: true, by: 'code' as const, mrps: [144.5],
  colours: [{ code: 'BKRD', name: 'Black Red' }, { code: 'OLBK', name: 'Olive Black' }, { code: 'BLCK', name: 'Black' }] }

test('real label (owner photo 1): article from the master, colour by printed name, longest name wins', () => {
  const text = 'BH0369G SIZE\n10\nBHG 369\nBLACK RED\nMRP ₹ 144.50\n(Incl. of all taxes)\nMonth/Year of Mfg. 10/2026'
  const fill = labelFormFill(parseLabelText(text), text, [BH, { ...BH, artCode: 'BH0369K', by: 'name', exact: false }])!
  assert.equal(fill.art, 'BH0369G')
  assert.equal(fill.colour, 'BKRD') // "BLACK RED", not "BLACK"
  assert.equal(fill.size, '10') // the number on the line under SIZE
  assert.equal(fill.mrp, '144.50')
  assert.equal(`${fill.mfgMonth}/${fill.mfgYear}`, '10/2026')
  assert.deepEqual(fill.otherArticles, ['BH0369K'])
})

test('MRP only when the article is known at that price (OCR read 144.50 as 44.50)', () => {
  const text = 'BH0369G BHG 369 MRP 44.50'
  assert.equal(labelFormFill(parseLabelText(text), text, [BH])!.mrp, '')
})

test('no master match and no size → nothing to fill; no internet → says so', () => {
  const text = 'RELAXO XQ1234Z MRP 99.00'
  assert.equal(labelFormFill(parseLabelText(text), text, []), null)
  const t2 = 'XQ1234Z SIZE: 7'
  const off = labelFormFill(parseLabelText(t2), t2, null)!
  assert.equal(off.art, '')
  assert.equal(off.size, '7')
  assert.match(off.message, /not checked \(no internet\)/)
})

test('size: only right after SIZE, never a stray digit further on', () => {
  assert.equal(parseLabelText('SIZE IRISH 1 CREAM/HONEY').size, null)
  assert.equal(parseLabelText('SIZE 8 26.20 cm').size, '8')
  assert.equal(parseLabelText('SIZE 26.20 cm').size, null)
})
