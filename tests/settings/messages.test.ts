// Master → Settings checks (lib/settings/messages.ts): stored values made safe, typed values
// checked, the office PC's status cleaned.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanMessageSettings, cleanStatus, normalizeMessageSettings } from '../../lib/settings/messages'

test('nothing saved yet: test mode, 9:00–21:00, 300 a day (the old env switches still count)', () => {
  const before = { e: process.env.RECEIPT_EMAIL_TO_PARTIES, w: process.env.WHATSAPP_TO_PARTIES }
  try {
    delete process.env.RECEIPT_EMAIL_TO_PARTIES
    delete process.env.WHATSAPP_TO_PARTIES
    assert.deepEqual(normalizeMessageSettings(null), { emailToParties: false, whatsappToParties: false, sendFrom: 9, sendTo: 21, dailyLimit: 300 })
    process.env.RECEIPT_EMAIL_TO_PARTIES = 'on'
    assert.equal(normalizeMessageSettings(undefined).emailToParties, true)
    assert.equal(normalizeMessageSettings({ emailToParties: false }).emailToParties, false, 'a saved choice wins')
  } finally {
    if (before.e === undefined) delete process.env.RECEIPT_EMAIL_TO_PARTIES; else process.env.RECEIPT_EMAIL_TO_PARTIES = before.e
    if (before.w === undefined) delete process.env.WHATSAPP_TO_PARTIES; else process.env.WHATSAPP_TO_PARTIES = before.w
  }
})

test('a broken stored value falls back part by part', () => {
  const n = normalizeMessageSettings({ whatsappToParties: true, sendFrom: 22, sendTo: 6, dailyLimit: 'lots' })
  assert.equal(n.whatsappToParties, true)
  assert.deepEqual([n.sendFrom, n.sendTo, n.dailyLimit], [9, 21, 300])
  assert.deepEqual(normalizeMessageSettings({ sendFrom: 0, sendTo: 24, dailyLimit: 1000 }).dailyLimit, 1000)
})

test('what an admin types is checked', () => {
  assert.deepEqual(cleanMessageSettings({ emailToParties: true, whatsappToParties: 'yes', sendFrom: '8', sendTo: '20', dailyLimit: '150' }),
    { emailToParties: true, whatsappToParties: false, sendFrom: 8, sendTo: 20, dailyLimit: 150 })
  assert.throws(() => cleanMessageSettings({ sendFrom: 20, sendTo: 8, dailyLimit: 10 }), /start before they end/)
  assert.throws(() => cleanMessageSettings({ sendFrom: 9, sendTo: 9, dailyLimit: 10 }), /start before they end/)
  assert.throws(() => cleanMessageSettings({ sendFrom: -1, sendTo: 9, dailyLimit: 10 }), /sending hours/)
  assert.throws(() => cleanMessageSettings({ sendFrom: 9, sendTo: 21, dailyLimit: 0 }), /daily limit/)
  assert.throws(() => cleanMessageSettings({ sendFrom: 9, sendTo: 21, dailyLimit: 1001 }), /daily limit/)
  assert.throws(() => cleanMessageSettings({ sendFrom: 9, sendTo: 21, dailyLimit: 2.5 }), /daily limit/)
})

test('the PC status: known states only; a QR only while linking; phone as digits', () => {
  assert.deepEqual(cleanStatus({ state: 'connected', phone: '+91 96625 81704', qr: 'x' }), { state: 'connected', phone: '919662581704', qr: '', linkRequestedAt: '' })
  assert.equal(cleanStatus({ state: 'linking', qr: '2@abc' }).qr, '2@abc')
  assert.throws(() => cleanStatus({ state: 'whatever' }), /Unknown state/)
  assert.throws(() => cleanStatus(null), /Unknown state/)
})
