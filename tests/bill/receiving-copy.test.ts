import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildInvoiceHtml } from '../../lib/bill-html'
import { DEFAULT_BILL_TEMPLATE, normalizeBillTemplate } from '../../lib/bill-template'
import { amountsFromLines } from '../../lib/billing/bill-amounts'

const lines = [{ artNumber: 'SS-101', mrp: 649, qty: 4 }, { artNumber: 'FL-48', mrp: 299, qty: 6 }]
const strip = (h: string) => h.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<script>[\s\S]*?<\/script>/g, '')
const base = { vendor: { name: 'Om Shoes', area: 'Bhatar', gstin: ' 24abcde1234f1z5 ' }, order: { orderNumber: 'ORD-1', billNo: 'E12' }, lines, lineDiscPct: 30, template: DEFAULT_BILL_TEMPLATE }

test('receiving copy: tear-off summary at the bottom of the last page (4 Dec 2026)', () => {
  const html = strip(buildInvoiceHtml({ ...base, order: { ...base.order, bundles: 4 }, amounts: amountsFromLines(lines, 30, 'intra_state') }))
  const [rc] = html.match(/<div class="rc">[\s\S]*?Name, signature &amp; stamp<\/div>/)!
  assert.ok(rc.includes('RECEIVING COPY') && rc.includes('Tear here'))
  assert.ok(rc.includes('>E12<'))                 // bill no
  assert.ok(rc.includes('M/s. Om Shoes') && rc.includes('Bhatar'))
  assert.ok(rc.includes('>10<'))                  // pairs
  assert.ok(rc.includes('class="v">4<'))          // bundles
  // In the totals block (.end), which the page script puts on the LAST page only — not in the repeated header.
  const [end] = html.match(/<div class="end">[\s\S]*<\/section>/)!
  assert.ok(end.includes('class="rc"'))
  const [top] = html.match(/<div class="bill-top">[\s\S]*?<table class="lines">/)!
  assert.ok(!top.includes('class="rc"'))
  // The full party name prints: wrapped, never clamped or cut with "…" (9 Dec 2026).
  const longName = 'Shree Ganesh Footwear And General Stores Main Bazaar Branch'
  const full = buildInvoiceHtml({ ...base, vendor: { ...base.vendor, name: longName } })
  assert.ok(strip(full).includes(`M/s. ${longName}`))
  // On its own line across the strip, under the figures (15 Dec 2026).
  assert.match(strip(full), new RegExp(`</div>\\s*<div class="rc-party"><span class="k">Party </span><span class="v">M/s. ${longName}</span>`))
  const [rcCss] = full.match(/\.rc-party \{[^}]*\}/)!
  assert.ok(!/line-clamp|ellipsis|nowrap/.test(rcCss))
  // No bundles given: a blank for the driver to write in.
  assert.ok(strip(buildInvoiceHtml(base)).includes('class="rc-blank"'))
})

test('receiving copy: Sai bills print SAI; not on walk-in bills; can be switched off', () => {
  const sai = strip(buildInvoiceHtml({ ...base, amounts: amountsFromLines(lines, 30, 'untaxed') }))
  assert.match(sai, /RECEIVING COPY<\/div><div class="rc-shop">SAI</)
  const walk = strip(buildInvoiceHtml({ ...base, amounts: { ...amountsFromLines(lines, 30, 'untaxed'), walkIn: true } }))
  assert.ok(!walk.includes('class="rc"'))
  const off = strip(buildInvoiceHtml({ ...base, template: { ...DEFAULT_BILL_TEMPLATE, showReceivingCopy: false } }))
  assert.ok(!off.includes('class="rc"'))
  // Saved templates from before the switch existed get it on; a saved false stays off.
  assert.equal(normalizeBillTemplate({}).showReceivingCopy, true)
  assert.equal(normalizeBillTemplate({ showReceivingCopy: false }).showReceivingCopy, false)
})

test("party GSTIN under the party on GST bills, every page; not on bills without GST", async () => {
  const gst = strip(buildInvoiceHtml({ ...base, amounts: amountsFromLines(lines, 30, 'inter_state') }))
  const [top] = gst.match(/<div class="bill-top">[\s\S]*?<table class="lines">/)!
  assert.match(top, /class="party-gst"><span class="k">GSTIN <\/span><span class="v">24ABCDE1234F1Z5</)
  const sai = strip(buildInvoiceHtml({ ...base, amounts: amountsFromLines(lines, 30, 'untaxed') }))
  assert.ok(!sai.includes('party-gst') && !sai.includes('24ABCDE1234F1Z5'))
  const none = strip(buildInvoiceHtml({ ...base, vendor: { name: 'Om Shoes' } }))
  assert.ok(!none.includes('party-gst'))
  assert.ok(strip(buildInvoiceHtml({ ...base, vendor: { name: 'X', gstin: '<i>' } })).includes('class="v">&lt;I&gt;<'))

  const { buildBillPdf } = await import('../../lib/bill-pdf')
  const pdf = await buildBillPdf({ ...base, amounts: amountsFromLines(lines, 30, 'intra_state') })
  assert.ok(pdf.length > 1000)
})
