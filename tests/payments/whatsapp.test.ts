// WhatsApp receipts (lib/payments/whatsapp.ts): which number a party's phone field gives, the PC's
// secret check, and the test-chat header.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { indianMobile, senderTokenOk, testHeader } from '../../lib/payments/whatsapp'

test('a mobile in any usual form gives 10 digits', () => {
  assert.equal(indianMobile('9825012345'), '9825012345')
  assert.equal(indianMobile('+91 98250 12345'), '9825012345')
  assert.equal(indianMobile('91-98250-12345'), '9825012345')
  assert.equal(indianMobile('098250 12345'), '9825012345')
})

test('the first mobile wins; landlines and junk are skipped; the second field is a fallback', () => {
  assert.equal(indianMobile('0261-2345678 / 98250 12345'), '9825012345')
  assert.equal(indianMobile('9825012345, 9712345678'), '9825012345')
  assert.equal(indianMobile('0261 2345678'), '', 'landline')
  assert.equal(indianMobile('12345'), '')
  assert.equal(indianMobile('5825012345'), '', 'Indian mobiles start 6–9')
  assert.equal(indianMobile('', '97123 45678'), '9712345678')
  assert.equal(indianMobile(''), '')
})

test('the PC secret must match exactly; no secret on the server = nobody gets in', () => {
  const before = process.env.WHATSAPP_SENDER_TOKEN
  try {
    delete process.env.WHATSAPP_SENDER_TOKEN
    assert.equal(senderTokenOk('Bearer anything'), false)
    process.env.WHATSAPP_SENDER_TOKEN = 's3cret-token'
    assert.equal(senderTokenOk('Bearer s3cret-token'), true)
    assert.equal(senderTokenOk('s3cret-token'), true)
    assert.equal(senderTokenOk('Bearer s3cret-tokeN'), false)
    assert.equal(senderTokenOk('Bearer s3cret'), false)
    assert.equal(senderTokenOk(null), false)
    assert.equal(senderTokenOk('Bearer '), false)
  } finally {
    if (before === undefined) delete process.env.WHATSAPP_SENDER_TOKEN
    else process.env.WHATSAPP_SENDER_TOKEN = before
  }
})

test('the test chat says where the message would have gone', () => {
  assert.equal(testHeader('9825012345'), '[TEST — would go to +91 9825012345]')
  assert.match(testHeader(''), /no mobile number for this party/)
})
