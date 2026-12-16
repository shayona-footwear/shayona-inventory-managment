import { test } from 'node:test'
import assert from 'node:assert/strict'
import { indianMobile, mobileInText, otherMobileFor } from '../../lib/payments/mobile'

test('another number for a bill: empty = the saved number; typed forms; wrong numbers refused', () => {
  assert.deepEqual(otherMobileFor('', ['p1']), { ok: true, mobile: null })
  assert.deepEqual(otherMobileFor('  ', ['p1', 'p2']), { ok: true, mobile: null })
  assert.deepEqual(otherMobileFor('+91 98250 12345', ['p1']), { ok: true, mobile: '9825012345' })
  assert.deepEqual(otherMobileFor('098250 12345', ['p1', 'p1']), { ok: true, mobile: '9825012345' })
  for (const bad of ['12345', '0000012345', '5825012345', '0261-2345678']) {
    const r = otherMobileFor(bad, ['p1'])
    assert.ok(!r.ok && /10-digit mobile/.test(r.error), bad)
  }
})

test("another number only for one party's bills", () => {
  const r = otherMobileFor('9825012345', ['p1', 'p2'])
  assert.ok(!r.ok && /one party/.test(r.error))
})

test('indianMobile is the same rule the server uses (re-exported by whatsapp.ts)', () => {
  assert.equal(indianMobile('0000012345'), '')
  assert.equal(indianMobile('9712345678'), '9712345678')
})

test('a mobile written in the party name fills the WhatsApp box (owner, 15 Dec 2026)', () => {
  assert.equal(mobileInText('APESVAR FOOTWEAR(ARJUN)9725154759'), '9725154759')
  assert.equal(mobileInText('Om Shoes +91 98250-12345'), '9825012345')
  assert.equal(mobileInText('Om Shoes 098250 12345'), '9825012345')
  // A cut-off number, a landline, a longer number or none at all: nothing.
  assert.equal(mobileInText('SHREE VASUDEVKRUPA FOOTWEAR(9909652'), '')
  assert.equal(mobileInText('Raj Footwear 0261-2345678'), '')
  assert.equal(mobileInText('GST 24ABCDE1234F1Z5 / 972515475912'), '')
  assert.equal(mobileInText('Shayona Mart (SD)'), '')
})

test('"All to one number": several parties\' bills to one typed number (owner, 15 Dec 2026)', () => {
  assert.deepEqual(otherMobileFor('98250 12345', ['p1', 'p2'], true), { ok: true, mobile: '9825012345' })
  const bad = otherMobileFor('12345', ['p1', 'p2'], true)
  assert.ok(!bad.ok && /10-digit mobile/.test(bad.error))
})
