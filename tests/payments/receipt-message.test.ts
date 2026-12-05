// Receipt / correction text sent to the shopkeeper (salesman collections, migration 0031).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { correctionText, dayWords, receiptText, testInboxText, textToHtml, type ReceiptFacts } from '../../lib/payments/receipt-message'

const base: ReceiptFacts = {
  shopName: 'SHAYONA SHOE PALACE', shopPhone: '98250 00000', partyName: 'Om Shoes', receiptNo: 'R12',
  amountPaise: 500000, mode: 'cash', receivedOn: '2026-11-27', salesmanName: 'Ramesh',
}

test('cash receipt names the amount, mode, day, salesman, receipt no. and whom to call', () => {
  const m = receiptText(base)
  assert.equal(m.subject, 'SHAYONA SHOE PALACE: ₹5,000.00 received, receipt R12')
  assert.match(m.text, /^Dear Om Shoes,/)
  assert.match(m.text, /has received ₹5,000\.00 in cash from you on 27 Nov 2026, collected by Ramesh\./)
  assert.match(m.text, /Receipt no\.: R12/)
  assert.match(m.text, /call us at 98250 00000 straight away/)
})

test('cheque receipt carries the cheque and says it counts when cleared; UPI shows its reference', () => {
  const c = receiptText({ ...base, mode: 'cheque', chequeNo: '004512', chequeBank: 'HDFC', chequeDate: '2026-11-30' }).text
  assert.match(c, /by cheque/)
  assert.match(c, /Cheque no\. 004512, HDFC, dated 30 Nov 2026\. It is counted when the cheque is cleared\./)
  const u = receiptText({ ...base, mode: 'upi', reference: '631548102209' }).text
  assert.match(u, /by UPI/)
  assert.match(u, /UPI reference: 631548102209/)
})

test('no shop phone: asks to call the office', () => {
  assert.match(receiptText({ ...base, shopPhone: '' }).text, /call our office straight away/)
})

test('correction says the office has NOT received it, with the reason', () => {
  const m = correctionText({ ...base, reason: 'Salesman did not hand it over' })
  assert.match(m.subject, /receipt R12 not received by the office/)
  assert.match(m.text, /Our office has NOT received the ₹5,000\.00 recorded in cash on receipt R12 \(27 Nov 2026, collected by Ramesh\)\./)
  assert.match(m.text, /Reason: Salesman did not hand it over/)
  assert.match(m.text, /not counted as paid/)
})

test('test inbox heading shows where it would have gone; html is escaped', () => {
  const m = testInboxText({ subject: 'S', text: 'T' }, 'om@shop.in')
  assert.equal(m.subject, '[TEST] S')
  assert.match(m.text, /^\[TEST — would go to om@shop\.in\]/)
  assert.match(testInboxText({ subject: 'S', text: 'T' }, '').text, /no email on file/)
  assert.match(textToHtml('<b>&'), /&lt;b&gt;&amp;/)
})

test('dayWords', () => {
  assert.equal(dayWords('2026-01-05'), '5 Jan 2026')
  assert.equal(dayWords('bad'), 'bad')
})
