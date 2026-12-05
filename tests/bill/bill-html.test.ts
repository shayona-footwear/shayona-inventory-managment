import { test } from 'node:test'
import assert from 'node:assert/strict'
import { billTotals, buildInvoiceHtml } from '../../lib/bill-html'
import { DEFAULT_BILL_TEMPLATE, checkBillTemplate, normalizeBillTemplate } from '../../lib/bill-template'

const lines = [{ artNumber: 'SS-101', mrp: 649, qty: 4 }, { artNumber: 'FL-48', mrp: 299, qty: 6 }]

test('totals use the billing screen arithmetic (line discount, 4.75 %, GST)', () => {
  const t = billTotals(lines, 30, 'city')
  // rate = ceil(649 × 0.7) = 455, ceil(299 × 0.7) = 210 → 1820 + 1260
  assert.equal(t.subTotal, 3080)
  assert.equal(t.discAmt, 146.3)
  assert.equal(t.cgstAmt, 73.34)
  assert.equal(t.netAmt, Math.round((3080 - 146.3 + 73.34 + 73.34) * 100) / 100)
  assert.equal(billTotals(lines, 30, 'outside').igstAmt, 146.69)
})

test('template text and retailer names are never HTML', () => {
  const html = buildInvoiceHtml({
    vendor: { name: '<script>x</script>' }, order: { orderNumber: 'DB-1' }, lines,
    template: { ...DEFAULT_BILL_TEMPLATE, shopName: 'A & B <b>', footer: '"quoted"' },
  })
  assert.ok(!html.includes('<script>x'))
  assert.ok(html.includes('A &amp; B &lt;b&gt;'))
  assert.ok(html.includes('&quot;quoted&quot;'))
})

test('saved template is cleaned: defaults fill gaps, odd values are refused', () => {
  const t = normalizeBillTemplate({ shopName: '  ', showQr: 'yes', qrImage: 'javascript:alert(1)', defaultPageSize: 'A3', terms: 'a\r\nb' })
  assert.equal(t.shopName, DEFAULT_BILL_TEMPLATE.shopName)
  assert.equal(t.showQr, true)
  assert.equal(t.qrImage, '')
  assert.equal(t.defaultPageSize, 'A4')
  assert.equal(t.terms, 'a\nb')
  assert.deepEqual(checkBillTemplate({ ...t, gstin: 'BAD', ifsc: 'X', upiId: 'nope' }).length, 3)
})

test('bill pages like the old ERP: page script, page height per paper size, article on every line', () => {
  const many = Array.from({ length: 50 }, (_, i) => ({ artNumber: 'PUG' + (i % 5), mrp: 299, qty: 1 }))
  const a4 = buildInvoiceHtml({ vendor: { name: 'X' }, order: { orderNumber: 'B-1' }, lines: many, template: DEFAULT_BILL_TEMPLATE })
  const a5 = buildInvoiceHtml({ vendor: { name: 'X' }, order: { orderNumber: 'B-1' }, lines: many, pageSize: 'A5', template: DEFAULT_BILL_TEMPLATE })
  assert.ok(a4.includes('data-ph="276"') && a5.includes('data-ph="195"'))
  assert.ok(a4.includes('<script>') && a4.includes("'Continued on page '"))
  assert.equal((a4.match(/data-art="PUG0"/g) ?? []).length, 10)   // the name to repeat at the top of a page
})

test('saved amounts print exactly: without GST, round-off, walk-in (migration 0017)', async () => {
  const { amountsFromLines } = await import('../../lib/billing/bill-amounts')
  const { computeBillTotals } = await import('../../lib/billing/bill-totals')
  const base = { vendor: { name: 'Ramesh' }, order: { orderNumber: 'ORD-1', billNo: 'E7' }, lines, lineDiscPct: 30, template: DEFAULT_BILL_TEMPLATE }
  // Within state, rounded to the rupee: CGST, SGST and a Round off line; words = the rounded total.
  const t = computeBillTotals(lines, 30, 'intra_state')
  const taxed = buildInvoiceHtml({ ...base, amounts: { ...amountsFromLines(lines, 30, 'intra_state'), roundOffPaise: t.roundOffPaise, grandTotalPaise: t.grandTotalPaise, frozen: true } })
  assert.ok(taxed.includes('TAX INVOICE') && taxed.includes('CGST 2.5%') && taxed.includes('Discount 4.75%'))
  if (t.roundOffPaise !== 0) assert.ok(taxed.includes('Round off'))
  assert.ok(taxed.includes(`₹${(t.grandTotalPaise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`))
  // Without GST: the template's heading, no GST rows, no 4.75 %.
  const untaxed = buildInvoiceHtml({ ...base, amounts: amountsFromLines(lines, 30, 'untaxed') })
  assert.ok(!untaxed.includes('TAX INVOICE') && untaxed.includes('>BILL<'))
  assert.ok(!/CGST|SGST|IGST|Discount 4\.75/.test(untaxed.replace(/<style>[\s\S]*?<\/style>/, '')))
  // Walk-in: no "M/s."; a party bill keeps it.
  assert.ok(!buildInvoiceHtml({ ...base, amounts: { ...amountsFromLines(lines, 30, 'untaxed'), walkIn: true } }).includes('M/s. Ramesh'))
  assert.ok(untaxed.includes('M/s. Ramesh'))
  // The heading can never be set to "TAX INVOICE" for a bill without GST.
  assert.equal(normalizeBillTemplate({ untaxedHeading: 'Tax  Invoice' }).untaxedHeading, 'BILL')
  assert.equal(normalizeBillTemplate({ untaxedHeading: 'ESTIMATE' }).untaxedHeading, 'ESTIMATE')
})

test('Sai bills print SAI, walk-in bills SHREEJI UDHNA, both without GSTIN; GST bills print the shop (2 Dec 2026)', async () => {
  const { amountsFromLines } = await import('../../lib/billing/bill-amounts')
  const { templateForBill } = await import('../../lib/bill-template')
  const base = { vendor: { name: 'Ramesh' }, order: { orderNumber: 'ORD-1', billNo: 'E7' }, lines, lineDiscPct: 30, template: DEFAULT_BILL_TEMPLATE }
  const body = (h: string) => h.replace(/<style>[\s\S]*?<\/style>/, '')
  const sai = body(buildInvoiceHtml({ ...base, amounts: amountsFromLines(lines, 30, 'untaxed') }))
  assert.ok(sai.includes('>SAI<') && sai.includes('For SAI') && !sai.includes('SHAYONA SHOE PALACE') && !sai.includes('GSTIN'))
  const gst = body(buildInvoiceHtml({ ...base, amounts: amountsFromLines(lines, 30, 'intra_state') }))
  assert.ok(gst.includes('SHAYONA SHOE PALACE') && gst.includes('GSTIN') && !gst.includes('>SAI<'))
  const walk = body(buildInvoiceHtml({ ...base, amounts: { ...amountsFromLines(lines, 30, 'untaxed'), walkIn: true } }))
  assert.ok(walk.includes('>SHREEJI UDHNA<') && walk.includes('For SHREEJI UDHNA') && !walk.includes('SHAYONA SHOE PALACE') && !walk.includes('GSTIN') && !walk.includes('>SAI<'))
  // The names are editable in Master; empty falls back to the default.
  assert.equal(templateForBill(normalizeBillTemplate({ saiShopName: 'Sai Footwear' }), { taxType: 'untaxed' }).shopName, 'Sai Footwear')
  assert.equal(templateForBill(normalizeBillTemplate({ walkInShopName: 'Shreeji' }), { taxType: 'untaxed', walkIn: true }).shopName, 'Shreeji')
  assert.equal(normalizeBillTemplate({ saiShopName: '  ' }).saiShopName, 'SAI')
  assert.equal(normalizeBillTemplate({ walkInShopName: '' }).walkInShopName, 'SHREEJI UDHNA')
})

test('item-wise discount: a Disc column only when rows differ, each row at its own rate (2 Dec 2026)', async () => {
  const { buildBillPdf } = await import('../../lib/bill-pdf')
  const base = { vendor: { name: 'Om Shoes' }, order: { orderNumber: 'ORD-9', billNo: 'E9' }, lineDiscPct: 30, template: DEFAULT_BILL_TEMPLATE }
  const strip = (h: string) => h.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<script>[\s\S]*?<\/script>/g, '')
  const plain = strip(buildInvoiceHtml({ ...base, lines: [{ artNumber: 'A1', mrp: 400, qty: 2, disc: 30 }, { artNumber: 'B1', mrp: 200, qty: 1 }] }))
  assert.ok(plain.includes('Disc 30%') && !plain.includes('>Disc<'))
  const mixed = strip(buildInvoiceHtml({ ...base, lines: [{ artNumber: 'A1', mrp: 400, qty: 2, disc: 25 }, { artNumber: 'B1', mrp: 200, qty: 1 }] }))
  assert.ok(mixed.includes('>Disc<') && mixed.includes('>25%<') && mixed.includes('>30%<') && !mixed.includes('Disc 30%'))
  assert.ok(mixed.includes('300.00'))  // 400 less 25 % = 300 a pair (not 280)
  // Same columns in every row: header, body and total row.
  const cells = (row: string) => (row.match(/<t[hd]\b/g) ?? []).length
  const [head] = mixed.match(/<thead>[\s\S]*?<\/thead>/)!
  const [foot] = mixed.match(/<tfoot>[\s\S]*?<\/tfoot>/)!
  const [firstRow] = mixed.match(/<tr data-art[\s\S]*?<\/tr>/)!
  assert.equal(cells(head), cells(foot)); assert.equal(cells(head), cells(firstRow))
  const pdf = await buildBillPdf({ ...base, lines: [{ artNumber: 'A1', mrp: 400, qty: 2, disc: 25 }, { artNumber: 'B1', mrp: 200, qty: 1 }] })
  assert.ok(pdf.length > 1000)
})

test('total bundles print big at the top of the bill, only when given (4 Dec 2026)', async () => {
  const { cleanBundles } = await import('../../lib/billing/bundles')
  assert.equal(cleanBundles(''), null); assert.equal(cleanBundles(0), null); assert.equal(cleanBundles('abc'), null)
  assert.equal(cleanBundles('4'), 4); assert.equal(cleanBundles(2.7), 2); assert.equal(cleanBundles(5000), 999)
  const strip = (h: string) => h.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<script>[\s\S]*?<\/script>/g, '')
  const base = { vendor: { name: 'X' }, lines, template: DEFAULT_BILL_TEMPLATE }
  const withB = strip(buildInvoiceHtml({ ...base, order: { orderNumber: 'B-1', bundles: 7 } }))
  assert.match(withB, /class="bundles"><div class="bl">BUNDLES<\/div><div class="bn">7<\/div>/)
  // Inside the header block that every page repeats.
  const [top] = withB.match(/<div class="bill-top">[\s\S]*?<table class="lines">/)!
  assert.ok(top.includes('class="bundles"'))
  for (const b of [null, 0, undefined]) {
    assert.ok(!strip(buildInvoiceHtml({ ...base, order: { orderNumber: 'B-1', bundles: b } })).includes('class="bundles"'))
  }
  const a5 = buildInvoiceHtml({ ...base, pageSize: 'A5', order: { orderNumber: 'B-1', bundles: 3 } })
  assert.ok(a5.includes('class="bn">3<'))
})

test('cartons print with the bundles as 7B/2K (5 Dec 2026)', () => {
  const strip = (h: string) => h.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<script>[\s\S]*?<\/script>/g, '')
  const base = { vendor: { name: 'X' }, lines, template: DEFAULT_BILL_TEMPLATE }
  assert.match(strip(buildInvoiceHtml({ ...base, order: { orderNumber: 'B-1', bundles: 7, cartons: 2 } })),
    /class="bundles"><div class="bl">PACKAGES<\/div><div class="bn">7B\/2K<\/div>/)
  // Cartons only.
  assert.match(strip(buildInvoiceHtml({ ...base, order: { orderNumber: 'B-1', cartons: 2 } })), /<div class="bn">2K<\/div>/)
  // No cartons: the bundles box as before.
  assert.match(strip(buildInvoiceHtml({ ...base, order: { orderNumber: 'B-1', bundles: 7, cartons: null } })), /<div class="bl">BUNDLES<\/div><div class="bn">7<\/div>/)
})
