// Reports → Old ERP check (lib/old-erp; owner, 15 Dec 2026): reading the old software's PDFs (as printed
// lines) and comparing its bills with production. Lines below are in the shape pdf-lines.ts rebuilds.

import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { fileKind, parseLedger, parseRegister, periodOf } from '../../lib/old-erp/parse'
import { aliasKeys, articleKey } from '../../lib/old-erp/articles'
import { checkOldErp, differences, oldBillsFrom, sameName, type OldBill, type ProdBill } from '../../lib/old-erp/compare'
import { computeBillTotals, ratePaise, type TaxType } from '../../lib/billing/bill-totals'

const REGISTER = [
  'SHAYONA SHOE PALACE [26-27]',
  'Sales:- Bill Party+Deliverywise @Cost Rate Detail',
  'GST NO:24ABEPA6540L1ZV Period:20/11/26 To 15/12/26 Page No.:1/73',
  '|SrNo| Bill |Date |Book Name |Item Name |Unit| Nos.| Quantity| Rate| Gross Amount|',
  'Party : OM FOOTWEAR RAMNAGAR',
  'Delvry: OM FOOTWEAR RAMNAGAR',
  '| 1| 5757|20/11/26|SALE RETAIL (|pul205 |BOX | | 9.000| 217.030| 1953.29|',
  '| 2| 5757|20/11/26|SALE RETAIL (|PU BELLY 38 370 |BOX | | 5.000| 224.030| 1120.17|',
  '| | | | | | | | 14.000| | 3073.46|',
  'Party : SUNIL FOOT WEAR (VAROD)',
  '| 3| 6127|11/12/26|SALE RETAIL (|sfg204 300 |BOX | | 6.000| 238.060| 1428.36|',
]

const LEDGER = [
  'SHAYONA SHOE PALACE [26-27]',
  'LEDGER ACCOUNT',
  'GST NO:24ABEPA6540L1ZV Period:30/11/26 To 14/12/26 PageNo.:1/327',
  '<<** 011011 **>> Name:-SALE RETAIL (GST)',
  "30/11/26 |SAL02 | 5904|RAJESHWAR FOOTWEAR | | 17202.00| 50733580.00|C",
  '<<** 78C001 **>> Name:-CGST',
  "30/11/26 |SAL02 | 5904|RAJESHWAR FOOTWEAR | | 430.00| 9000.00|C",
  '<<** 78S001 **>> Name:-SGST',
  "30/11/26 |SAL02 | 5904|RAJESHWAR FOOTWEAR | | 430.00| 9000.00|C",
  '<<** 35R010 **>> Name:-RAJESHWAR FOOTWEAR',
  'RAKHOLI',
  "30/11/26 |SAL02 | 5904|SALE RETAIL (GST) | 18062.00| | 18062.00|D",
  '| | |PUC24 22.00| | | |',
  '| | |PUC21 16.00| | | |',
  "'' |SLR02 | 147|SALE RETAIL (GST) | | 420.00| 17642.00|D",
  '| | |sfg204 300 1.00| | | |',
  '14/12/26| | |CLOSING BALANCE | 18062.00| 420.00| 17642.00|D',
]

describe('reading the old software PDFs', () => {
  test('which report and its dates', () => {
    assert.equal(fileKind(REGISTER), 'register')
    assert.equal(fileKind(LEDGER), 'ledger')
    assert.equal(fileKind(['Something else']), null)
    assert.deepEqual(periodOf(REGISTER), { from: '2026-11-20', to: '2026-12-15' })
  })
  test('sales register: bills with party, items, pairs and rate', () => {
    const r = parseRegister(REGISTER)
    assert.equal(r.bills.length, 2)
    assert.deepEqual(r.bills[0], { no: '5757', date: '2026-11-20', party: 'OM FOOTWEAR RAMNAGAR', lines: [
      { item: 'pul205', qty: 9, rate: 217.03 }, { item: 'PU BELLY 38 370', qty: 5, rate: 224.03 }] })
    assert.equal(r.bills[1].party, 'SUNIL FOOT WEAR (VAROD)')
  })
  test('ledger: party code, total, items, GST, returns', () => {
    const l = parseLedger(LEDGER)
    const sale = l.docs.find((d) => d.kind === 'sale')!
    assert.deepEqual({ ...sale, items: sale.items.length }, { kind: 'sale', no: '5904', date: '2026-11-30', code: '35R010', party: 'RAJESHWAR FOOTWEAR', amount: 18062, items: 2 })
    const ret = l.docs.find((d) => d.kind === 'return')!
    assert.equal(ret.no, '147'); assert.equal(ret.date, '2026-11-30'); assert.equal(ret.amount, 420)
    assert.deepEqual(l.tax['5904'], { taxable: 17202, cgst: 430, sgst: 430, igst: 0 })
    // The sales account lists the bill under the party's name: not a second document.
    assert.equal(l.docs.filter((d) => d.no === '5904').length, 1)
  })
})

describe('article names', () => {
  test('old short names and production codes give the same key', () => {
    const same: Array<[string, string]> = [['pug190', 'PUG190G'], ['sfg204 300', 'SF0204G'], ['PU BELLY 38 370', 'PUB038L'], ['sm1072', 'SX1072G'],
      ['CUSHION 25', 'CU0025G'], ['FL512(184)', 'FL0512G'], ['SFG2115 500', 'SFG-2115'], ['PFG07', 'PFG007G'], ['FL370 320', 'FLN370G']]
    for (const [a, b] of same) assert.equal(articleKey(a), articleKey(b), `${a} = ${b}`)
    assert.notEqual(articleKey('PUG190'), articleKey('PUL190'))
  })
  test('a letter slip with the same number is taken as that article only when it is the one choice', () => {
    assert.deepEqual([...aliasKeys(['PFL3', 'PUG90'], ['PUC3', 'PUG90'])], [['PUC3', 'PFL3']])
    assert.equal(aliasKeys(['PFL3', 'PFG3'], ['PUC3']).size, 0)
  })
  test('party names: same, or cut short by the register', () => {
    assert.ok(sameName('GOPAL FOOT WEAR MARUTI CHOWK(VARACHH', 'GOPAL FOOT WEAR MARUTI CHOWK(VARACHHA ROAD)'))
    assert.ok(!sameName('OM SHOES', 'OM SHOES BHATAR'))
  })
})

// ── comparing ────────────────────────────────────────────────────────────────

let nextId = 1
function prod(billNo: string, billDate: string, party: string, code: string, lines: Array<[string, number, number]>, opts: { tax?: TaxType; disc?: number; lineDisc?: number; walkIn?: boolean } = {}): ProdBill {
  const tax = opts.tax ?? 'intra_state', lineDisc = opts.lineDisc ?? 30
  const L = lines.map(([art, mrp, qty]) => ({ art, mrp, qty, disc: lineDisc }))
  const t = computeBillTotals(L.map((l) => ({ mrp: l.mrp, qty: l.qty })), lineDisc, tax, opts.disc != null ? { discountBp: Math.round(opts.disc * 100) } : {})
  return { id: nextId++, billNo, billDate, party, partyCode: code, walkIn: !!opts.walkIn, taxType: tax, discountPct: t.discountBp / 100,
    grossPaise: t.grossPaise, discountPaise: t.discountPaise, cgstPaise: t.cgstPaise, sgstPaise: t.sgstPaise, igstPaise: t.igstPaise,
    roundOffPaise: t.roundOffPaise, totalPaise: t.grandTotalPaise, lines: L }
}
/** The old bill as the register prints it: rate after bill discount and with GST, plus a little round off. */
function old(no: string, date: string, party: string, code: string, lines: Array<[string, number, number]>, opts: { disc?: number; gst?: number; totalPaise?: number | null; tax?: TaxType | null } = {}): OldBill {
  const f = (1 - (opts.disc ?? 4.75) / 100) * (1 + (opts.gst ?? 0.05))
  return { no, date, party, code, lines: lines.map(([item, rate, qty]) => ({ item, qty, rate: Math.round(rate * f * 1.0001 * 100) / 100 })),
    totalPaise: opts.totalPaise ?? null, taxablePaise: null, taxPaise: null, gst: opts.tax ?? null }
}
const rate = (mrp: number, disc = 30) => ratePaise(mrp, disc) / 100
const P = { from: '2026-12-01', to: '2026-12-15' }

describe('comparing bills', () => {
  test('same articles, pairs and rates: same (the register’s discount, GST and round off spread are taken out)', () => {
    const p = prod('10', '2026-12-02', 'OM SHOES', '35O001', [['PUG190G', 394.5, 8], ['SF0204G', 339.5, 6]])
    const o = old('6001', '2026-12-03', 'OM SHOES', '35O001', [['pug190', rate(394.5), 8], ['sfg204 300', rate(339.5), 6]])
    const r = checkOldErp([p], [o], P)
    assert.equal(r.same.length, 1)
    assert.equal(r.same[0].status, 'same')
    assert.equal(r.enter.length, 0)
  })
  test('a bill with 0% discount: its register rates are 5% above the bill rates, still the same (bill 14)', () => {
    const p = prod('14', '2026-12-01', 'GUNJAN', '35G001', [['SF0249G', 999, 6], ['SF0192G', 499.5, 16]], { disc: 0 })
    const o = old('5903', '2026-11-30', 'GUNJAN', '35G001', [['SFG249', 700, 6], ['sfg192', 350, 16]], { disc: 0 })
    assert.deepEqual(differences([p], [o]).steps, [])
  })
  test('one line at another rate: CHANGE with the old and the right rate', () => {
    const p = prod('85', '2026-12-09', 'SHREE NATH', '35S001', [['PUG190G', 394.5, 8], ['SF0215G', 799.5, 6]])
    const o = old('6100', '2026-12-09', 'SHREE NATH', '35S001', [['pug190', 214, 8], ['sfg215', 560, 6]])
    const s = differences([p], [o]).steps
    assert.equal(s.length, 1)
    assert.equal(s[0].text, 'CHANGE PUG190G (old: pug190) · 8 pairs · rate 214 → 277')
    assert.equal(s[0].effectPaise, (214 - 277) * 8 * 100)
  })
  test('pairs missing, extra, and entered under another article', () => {
    const p = prod('42', '2026-12-02', 'ANGEL', '35A001', [['FLN370G', 319.5, 6], ['PUL061L', 309.5, 8], ['PFG001G', 599.5, 6]])
    const o = old('5938', '2026-12-02', 'ANGEL', '35A001', [['FL370 320', 224, 10], ['pul61', 217, 4]])
    const texts = differences([p], [o]).steps.map((s) => s.text)
    assert.deepEqual(texts.sort(), [
      'ADD PFG001G · 6 pairs · rate 420',
      'ADD PUL061L (old: pul61) · 4 pairs · rate 217',
      'REMOVE FLN370G (old: FL370 320) · 4 pairs · rate 224',
    ])
  })
  test('a different item discount on every line is named once, then each rate (40% for 30%)', () => {
    const p = prod('15', '2026-12-01', 'RAJESHWAR', '35R010', [['PUC021G', 524.5, 16], ['PUC024G', 699.5, 22]], { tax: 'inter_state' })
    const o = old('5904', '2026-11-30', 'RAJESHWAR', '35R010', [['PUC21', rate(524.5, 40), 16], ['PUC24', rate(699.5, 40), 22]])
    const s = differences([p], [o]).steps
    assert.match(s[0].text, /Item discount: the old bill has 40%, production 30%/)
    assert.deepEqual(s.slice(1).map((x) => x.text), ['CHANGE PUC021G (old: PUC21) · 16 pairs · rate 315 → 368', 'CHANGE PUC024G (old: PUC24) · 22 pairs · rate 420 → 490'])
  })
  test('with the ledger: GST type and a ₹1 round off', () => {
    const p = prod('101', '2026-12-10', 'HAVELI', '35H028', [['SF0204G', 339.5, 24]], { tax: 'inter_state' })
    const same = old('6116', '2026-12-10', 'HAVELI', '35H028', [['sfg204', 238, 24]], { totalPaise: p.totalPaise - 100, tax: 'inter_state' })
    const r1 = checkOldErp([p], [same], P)
    assert.equal(r1.same[0].status, 'roundoff')
    const intra = { ...same, gst: 'intra_state' as const }
    const r2 = checkOldErp([p], [intra], P)
    assert.equal(r2.correct.length, 1)
    assert.equal(r2.correct[0].steps[0].text, 'GST: the old bill has CGST + SGST, production has IGST.')
  })
  test('not in the old software: enter; old bills with no production bill are listed', () => {
    const p = prod('112', '2026-12-14', 'ARBUDA', '35A081', [['PUL046L', 284.5, 7]])
    const o = old('6170', '2026-12-14', 'SOMEONE ELSE', '35S999', [['FL20', 161, 4]])
    const r = checkOldErp([p], [o], P)
    assert.deepEqual(r.enter.map((e) => [e.bill.billNo, e.pairs, e.lines[0].rate]), [['112', 7, 200]])
    assert.deepEqual(r.oldOnly.map((x) => x.ref.no), ['6170'])
  })
  test('found under another party, or 8 days later: party or date differs', () => {
    const p1 = prod('44', '2026-12-02', 'VINAYAK FOOTWEAR', '', [['PUG123G', 339.5, 6], ['SF0192G', 499.5, 12]])
    const o1 = old('5940', '2026-12-02', 'VINAYAK FOOTWEAR(8530585661)KADODRA', '35V036', [['PUG123', 238, 6], ['sfg192', 350, 12]])
    const p2 = prod('37', '2026-12-02', 'ANIL BOOTHOUSE', '35A056', [['SF0192G', 499.5, 8]])
    const o2 = old('6110', '2026-12-10', 'ANIL BOOTHOUSE', '35A056', [['sfg192', 350, 8]])
    const r = checkOldErp([p1, p2], [o1, o2], P)
    assert.equal(r.partyDate.length, 2)
    assert.match(r.partyDate.find((m) => m.prod[0].no === '44')!.notes[0], /under another party: “VINAYAK FOOTWEAR\(8530585661\)KADODRA”/)
    assert.match(r.partyDate.find((m) => m.prod[0].no === '37')!.notes[0], /8 days apart/)
  })
  test('one production bill entered as two old bills', () => {
    const p = prod('109', '2026-12-12', 'STAR', '35S100', [['FL0544L', 249.5, 6], ['FL2064G', 439.5, 16], ['PFG006G', 489.5, 16]])
    const o1 = old('6146', '2026-12-11', 'STAR', '35S100', [['pfg06', 343, 16], ['FL2064', 308, 8]])
    const o2 = old('6161', '2026-12-12', 'STAR', '35S100', [['fl544', 175, 6], ['FL2064', 308, 8]])
    const r = checkOldErp([p], [o1, o2], P)
    assert.deepEqual(r.same.map((m) => m.old.map((b) => b.no)), [['6146', '6161']])
  })
  test('old bills: code and total from the ledger, joined by bill no.', () => {
    const { bills } = oldBillsFrom(parseRegister([...REGISTER.slice(0, 4), 'Party : RAJESHWAR FOOTWEAR', '| 1| 5904|30/11/26|SALE RETAIL (|PUC24 |BOX | | 22.000| 420.050| 9241.10|']), parseLedger(LEDGER))
    assert.deepEqual({ code: bills[0].code, total: bills[0].totalPaise, gst: bills[0].gst }, { code: '35R010', total: 1806200, gst: 'intra_state' })
  })
})
