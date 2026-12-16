// Bills as files (lib/billing/bill-files.ts): file names, the WhatsApp text, several bills as one PDF.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { billCaption, billFileName, billPdfs, cleanBillIds, mergePdfs, type BillForFile } from '../../lib/billing/bill-files'
import { amountsFromLines } from '../../lib/billing/bill-amounts'
import { normalizeBillTemplate } from '../../lib/bill-template'

const template = { ...normalizeBillTemplate(undefined), shopName: 'SHAYONA FOOTWEAR', phone: '98765 43210' }

function bill(no: string, over: Partial<BillForFile> = {}): BillForFile {
  const lines = [{ artNumber: 'PUG183G', mrp: 299, qty: 12, hsn: '6402', disc: 30 }]
  return {
    id: 1, no, party: 'Om Shoes', partyKey: 'r:W1', retailerId: 'W1', phone: null, address: null, partyGstin: null,
    mobile: '9825012345', billedAt: '2026-12-14T06:30:00Z', lines, disc: 30, amounts: amountsFromLines(lines, 30, 'intra_state'), ...over,
  }
}

test('file names: party name and bill no. (owner, 15 Dec 2026)', () => {
  assert.equal(billFileName([bill('S117')]), 'Om Shoes - Bill S117.pdf')
  assert.equal(billFileName([bill('S117'), bill('S118'), bill('S/120')]), 'Om Shoes - Bills S117, S118, S-120.pdf')
  assert.equal(billFileName([bill('S117'), bill('S118'), bill('S119'), bill('S130')]), 'Om Shoes - Bills S117 to S130.pdf')
  assert.equal(billFileName([bill('S117'), bill('S118', { party: 'Raj Footwear' })]), 'Bills S117, S118 (2 parties).pdf')
  assert.equal(billFileName([bill('W5', { party: 'A/B: "Shoe" *House*?' })]), 'A-B Shoe House - Bill W5.pdf')
})

test('ids: numbers only, once each', () => {
  assert.deepEqual(cleanBillIds([3, '4', 3, -1, 0, 'x', 2.5]), [3, 4])
  assert.deepEqual(cleanBillIds(null), [])
})

test('the WhatsApp text names the party, each bill, pairs, amount and the shop', () => {
  const one = billCaption([bill('S117')], template)
  assert.match(one, /^Dear Om Shoes,\n\nYour bill from SHAYONA FOOTWEAR:\nBill S117, 14 Dec 2026: 12 pairs, Rs\. [\d,]+\.\d\d\n\nRegards,\nSHAYONA FOOTWEAR\nPh 98765 43210$/)
  const two = billCaption([bill('S117'), bill('S118')], template)
  assert.match(two, /Your bills from SHAYONA FOOTWEAR:\nBill S117, .*\nBill S118, /)
})

test('a Sai (no GST) bill names the Sai shop', () => {
  const lines = [{ artNumber: 'X1', mrp: 199, qty: 6, hsn: null, disc: 30 }]
  const sai = bill('E5', { lines, amounts: amountsFromLines(lines, 30, 'untaxed') })
  assert.doesNotMatch(billCaption([sai], template), /SHAYONA FOOTWEAR:/)
})

test('several bills become one PDF with every page', async () => {
  const pdfs = await billPdfs([bill('S117'), bill('S118')], template)
  const one = await mergePdfs(pdfs.slice(0, 1), 'x')
  assert.equal(one, pdfs[0], 'one bill is returned as it is')
  const merged = await PDFDocument.load(await mergePdfs(pdfs, 'Bills S117, S118'))
  const pages = (await Promise.all(pdfs.map(async (p) => (await PDFDocument.load(p)).getPageCount()))).reduce((a, b) => a + b, 0)
  assert.equal(merged.getPageCount(), pages)
})

test('bills sent to someone else (several parties / one number) name each bill\'s party, no "Dear"', () => {
  const text = billCaption([bill('S117'), bill('S118', { party: 'Raj Footwear' })], template, true)
  assert.match(text, /^Bills from SHAYONA FOOTWEAR:\nBill S117, Om Shoes, 14 Dec 2026: 12 pairs, Rs\. [\d,.]+\nBill S118, Raj Footwear, /)
  assert.doesNotMatch(text, /Dear/)
  assert.match(billCaption([bill('S117')], template, true), /^Bill from SHAYONA FOOTWEAR:\nBill S117, Om Shoes,/)
})
