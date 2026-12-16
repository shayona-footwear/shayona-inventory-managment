// Bill PDF names and print titles (lib/billing/bill-file-name.ts): party name and bill no.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attachmentHeader, billPdfName, billTitle, fileSafe, orderTitle, partyTitle } from '../../lib/billing/bill-file-name'
import { pickListHtml, printTitle } from '../../lib/orders/pick-list-print'
import { billsTitle } from '../../lib/bill-html'

test('one bill: "Party - Bill no"', () => {
  assert.equal(billPdfName([{ no: 'S117', party: 'Om Shoes' }]), 'Om Shoes - Bill S117.pdf')
  assert.equal(billTitle([{ no: '', party: 'Om Shoes' }]), 'Om Shoes - Bill')
  assert.equal(billTitle([{ no: 'S117', party: '  ' }]), 'Bill S117')
})

test('same party in any case counts as one party', () => {
  assert.equal(billTitle([{ no: 'S1', party: 'Om Shoes' }, { no: 'S2', party: 'OM SHOES ' }]), 'Om Shoes - Bills S1, S2')
})

test('characters a file name cannot have are dropped, long names cut', () => {
  assert.equal(fileSafe('  ..A\\B:C*D?"E"<F>|G\n  '), 'A-B C D E F G')
  assert.ok(billTitle([{ no: 'S1', party: 'X'.repeat(200) }]).length < 80)
})

test('print title (Save as PDF) uses the bill no., else the order no.', () => {
  assert.equal(billsTitle([{ vendor: { name: 'Om Shoes' }, order: { orderNumber: 'ORD-9', billNo: 'S117' } }]), 'Om Shoes - Bill S117')
  assert.equal(billsTitle([{ vendor: { name: 'Om Shoes' }, order: { orderNumber: 'ORD-9', billNo: null } }]), 'Om Shoes - Bill ORD-9')
})

test('download header: plain ASCII filename for the office WhatsApp, UTF-8 copy for browsers', () => {
  assert.equal(attachmentHeader('Om Shoes - Bill S117.pdf'), `attachment; filename="Om Shoes - Bill S117.pdf"; filename*=UTF-8''Om%20Shoes%20-%20Bill%20S117.pdf`)
  assert.match(attachmentHeader('राम - Bill S1.pdf'), /^attachment; filename="___ - Bill S1\.pdf"; filename\*=UTF-8''%E0/)
})

test('orders, receipts and statements are named like the bills (owner, 15 Dec 2026)', () => {
  assert.equal(orderTitle([{ no: 'ORD-12', party: 'Om Shoes' }]), 'Om Shoes - Order ORD-12')
  assert.equal(orderTitle([{ no: 'ORD-12', party: 'Om Shoes' }, { no: 'ORD-13', party: 'Raj' }]), 'Orders ORD-12, ORD-13 (2 parties)')
  assert.equal(printTitle([{ orderNumber: 'ORD-1', shopkeeperName: 'Om Shoes' }, { orderNumber: 'ORD-2', shopkeeperName: 'Om Shoes' }]), 'Om Shoes - Orders ORD-1, ORD-2')
  assert.equal(partyTitle('Receipt', [{ no: 'R5', party: 'Om Shoes' }]), 'Om Shoes - Receipt R5')
  assert.equal(partyTitle('Credit note', [{ no: 'CN/3', party: 'Om Shoes' }]), 'Om Shoes - Credit note CN-3')
})

test('the order print page carries the name as its title', () => {
  const html = pickListHtml([{ orderNumber: 'ORD-12', shopkeeperName: 'Om & Co', orderedAt: '2026-12-15', items: [] }], 'A5', 'portrait', { autoPrint: false })
  assert.match(html, /<title>Om &amp; Co - Order ORD-12<\/title>/)
  assert.doesNotMatch(html, /document\.title/)
})
