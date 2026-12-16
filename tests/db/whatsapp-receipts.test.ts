// WhatsApp receipts (lib/payments/whatsapp.ts): off = nothing queued; on = a WhatsApp copy next to the
// email, to the shop's own chat while testing; the PC's outbox; sent / retry / failed; Resend; a
// correction for "not handed over"; old messages are not sent; email sending never touches a WhatsApp row;
// Master → Settings switches (lib/settings/messages.ts), the PC's config and status.

import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { createHarness, harnessEnabled, type Harness } from './_harness'
import { istDay, listCollections, notHandedOver, recordCollection, sendMessage } from '../../lib/payments/collections'
import { MAX_ATTEMPTS, reportWhatsApp, requeueWhatsApp, senderGmail, whatsappOutbox } from '../../lib/payments/whatsapp'
import { loadMessagesPage, requestLink, saveMessageSettings, saveStatus } from '../../lib/settings/messages'
import { saveSender } from '../../lib/bill-email'
import type { Actor } from '../../lib/db/types'

process.env.BETTER_AUTH_SECRET ||= 'test-secret-for-secret-box-only'

describe('WhatsApp receipts (integration)', { skip: !harnessEnabled() && 'set TEST_DB_ENV_FILE=.env.local to run' }, () => {
  let h: Harness
  const sales: Actor = { id: 'u-sales', name: 'Ramesh' }
  const acct: Actor = { id: 'u-acct', name: 'Accountant' }
  const env = { token: process.env.WHATSAPP_SENDER_TOKEN, parties: process.env.WHATSAPP_TO_PARTIES, email: process.env.RECEIPT_EMAIL_TO_PARTIES }
  const q = async <T = Record<string, unknown>>(s: ReturnType<typeof sql>) => (await h.db.execute(s)).rows as T[]
  const collect = (retailerId: string, amountPaise = 100000) =>
    h.db.transaction((tx) => recordCollection(tx, sales, { clientId: randomUUID(), mode: 'cash', retailerId, amountPaise }))
  const outbox = async () => (await whatsappOutbox(h.db)).messages
  const settings = (x: Record<string, unknown>) => saveMessageSettings(h.db, acct, { emailToParties: false, whatsappToParties: false, sendFrom: 9, sendTo: 21, dailyLimit: 300, ...x })
  const row = async (id: number) => (await q<{ status: string; attempts: number; lastError: string; sentTo: string; sentAt: string | null; kind: string; channel: string }>(sql`
    SELECT status, attempts, "lastError", "sentTo", "sentAt", kind, channel FROM receipt_messages WHERE id = ${id}`))[0]

  before(async () => {
    delete process.env.WHATSAPP_SENDER_TOKEN
    delete process.env.WHATSAPP_TO_PARTIES
    delete process.env.RECEIPT_EMAIL_TO_PARTIES
    h = await createHarness()
    await h.db.execute(sql`INSERT INTO "user" (id, name, email, role) VALUES ('u-sales', 'Ramesh', 'rs@test.local', 'salesman'), ('u-acct', 'Accountant', 'ac@test.local', 'accountant')`)
    await h.db.execute(sql`INSERT INTO retailers (id, "partyName", "taxType", email, phone, "shopPhone") VALUES
      ('W1', 'Om Shoes', 'untaxed', 'om@shop.test', '+91 98250 12345', ''),
      ('W2', 'No Phone Shop', 'untaxed', '', '0261 2345678', ''),
      ('W3', 'Shop Phone Only', 'untaxed', '', '', '97123 45678')`)
  })
  after(async () => {
    for (const [k, v] of [['WHATSAPP_SENDER_TOKEN', env.token], ['WHATSAPP_TO_PARTIES', env.parties], ['RECEIPT_EMAIL_TO_PARTIES', env.email]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
    await h?.close()
  })

  test('WhatsApp off: no WhatsApp row, nothing in the outbox', async () => {
    const r = await collect('W1')
    assert.equal(r.whatsapp, null)
    assert.equal((await q(sql`SELECT 1 FROM receipt_messages WHERE "paymentId" = ${r.paymentId} AND channel = 'whatsapp'`)).length, 0)
    assert.deepEqual(await outbox(), [])
    const [listed] = (await listCollections(h.db, { day: istDay() })).filter((x) => x.paymentId === r.paymentId)
    assert.equal(listed.whatsapp, null)
    assert.equal(listed.message?.status, 'queued', 'the email is still queued as before')
  })

  test('testing: a copy for the shop\'s own chat, headed with the party\'s mobile; email untouched', async () => {
    process.env.WHATSAPP_SENDER_TOKEN = 'tok'
    const r = await collect('W1', 250000)
    assert.deepEqual(r.whatsapp && { ...r.whatsapp, messageId: 0 }, { messageId: 0, status: 'queued', toAddress: '9825012345', testInbox: true })
    assert.equal(r.messageStatus, 'queued', 'the email is queued as before')
    const out = await outbox()
    assert.equal(out.length, 1)
    assert.equal(out[0].id, r.whatsapp!.messageId)
    assert.equal(out[0].to, 'self')
    assert.match(out[0].text, /^\[TEST — would go to \+91 9825012345\]\n\nDear Om Shoes,/)
    assert.match(out[0].text, /₹2,500\.00 in cash/)

    // No mobile on file: while testing it still goes to the shop's own chat (so it can be checked).
    const n = await collect('W2')
    assert.equal(n.whatsapp?.status, 'queued')
    assert.equal(n.whatsapp?.toAddress, '')
    // The shop-sign-in phone is used when the party phone is empty.
    const s = await collect('W3')
    assert.equal(s.whatsapp?.toAddress, '9712345678')

    const [listed] = (await listCollections(h.db, { day: istDay() })).filter((x) => x.paymentId === r.paymentId)
    assert.equal(listed.message?.id, r.messageId, 'the email line stays the email')
    assert.equal(listed.whatsapp?.id, r.whatsapp!.messageId)
    assert.equal(listed.whatsapp?.status, 'queued')

    // Emailing never touches the WhatsApp row.
    const e = await sendMessage(h.db, r.whatsapp!.messageId)
    assert.equal(e.status, 'failed')
    assert.equal((await row(r.whatsapp!.messageId)).status, 'queued')

    for (const m of await outbox()) assert.equal(await reportWhatsApp(h.db, { id: m.id, result: 'sent', sentTo: 'self' }), true)
  })

  test('to parties (Master → Settings): real mobile, no header; no mobile = no_address (never queued)', async () => {
    await settings({ whatsappToParties: true })
    const r = await collect('W1')
    const n = await collect('W2')
    assert.equal(n.whatsapp?.status, 'no_address')
    const out = await outbox()
    assert.deepEqual(out.map((m) => m.id), [r.whatsapp!.messageId])
    assert.equal(out[0].to, '9825012345')
    assert.match(out[0].text, /^Dear Om Shoes,/)

    assert.equal(await reportWhatsApp(h.db, { id: r.whatsapp!.messageId, result: 'sent', sentTo: '919825012345' }), true)
    const m = await row(r.whatsapp!.messageId)
    assert.equal(m.status, 'sent')
    assert.equal(m.sentTo, '919825012345')
    assert.ok(m.sentAt)
    assert.equal(await reportWhatsApp(h.db, { id: r.whatsapp!.messageId, result: 'failed', error: 'late' }), false, 'a sent message never changes')
    assert.equal((await row(r.whatsapp!.messageId)).status, 'sent')
    assert.deepEqual(await outbox(), [])
    assert.equal(await requeueWhatsApp(h.db, r.whatsapp!.messageId), false, 'a sent message is not sent twice')
    assert.equal(await requeueWhatsApp(h.db, r.whatsapp!.messageId, '9712345678'), false, 'not even to another number')

    // No mobile number: Resend with a typed number sends it there (owner, 15 Dec 2026); without one it stays.
    const nid = n.whatsapp!.messageId
    assert.equal(await requeueWhatsApp(h.db, nid), false)
    assert.equal((await row(nid)).status, 'no_address')
    assert.equal(await requeueWhatsApp(h.db, nid, '9712345678'), true)
    assert.deepEqual((await outbox()).map((m) => [m.id, m.to]), [[nid, '9712345678']])
    await reportWhatsApp(h.db, { id: nid, result: 'failed', error: 'Not on WhatsApp' })
    // A failed one keeps its number unless another is typed.
    assert.equal(await requeueWhatsApp(h.db, nid), true)
    assert.deepEqual((await outbox()).map((m) => m.to), ['9712345678'])
    await reportWhatsApp(h.db, { id: nid, result: 'failed', error: 'Not on WhatsApp' })
    assert.equal(await requeueWhatsApp(h.db, nid, '9825012345'), true)
    assert.deepEqual((await outbox()).map((m) => m.to), ['9825012345'])
    await reportWhatsApp(h.db, { id: nid, result: 'sent' })
  })

  test('a temporary problem retries, then gives up; Resend puts it back with fresh tries', async () => {
    const r = await collect('W1')
    const id = r.whatsapp!.messageId
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      await reportWhatsApp(h.db, { id, result: 'retry', error: 'No internet' })
      assert.equal((await row(id)).status, 'queued')
    }
    await reportWhatsApp(h.db, { id, result: 'retry', error: 'No internet' })
    assert.deepEqual((({ status, attempts, lastError }) => ({ status, attempts, lastError }))(await row(id)), { status: 'failed', attempts: MAX_ATTEMPTS, lastError: 'No internet' })
    assert.deepEqual(await outbox(), [])
    assert.equal(await requeueWhatsApp(h.db, id), true)
    assert.deepEqual((({ status, attempts, lastError }) => ({ status, attempts, lastError }))(await row(id)), { status: 'queued', attempts: 0, lastError: '' })
    await reportWhatsApp(h.db, { id, result: 'failed', error: 'Not on WhatsApp' })
    assert.equal((await row(id)).status, 'failed', 'a permanent failure stops at once')
  })

  test('not handed over: the shopkeeper gets a WhatsApp correction too', async () => {
    const r = await collect('W1')
    await reportWhatsApp(h.db, { id: r.whatsapp!.messageId, result: 'sent' })
    const c = await h.db.transaction((tx) => notHandedOver(tx, acct, r.paymentId, 'Money not given'))
    assert.equal(c.whatsappQueued, true)
    const out = await outbox()
    assert.equal(out.length, 1)
    assert.match(out[0].text, /has NOT received/)
    const [listed] = (await listCollections(h.db, { day: istDay() })).filter((x) => x.paymentId === r.paymentId)
    assert.equal(listed.whatsapp?.kind, 'correction')
    await reportWhatsApp(h.db, { id: out[0].id, result: 'sent' })
  })

  test('a message older than 30 days is not sent any more; 29 days still goes', async () => {
    const r = await collect('W1')
    const id = r.whatsapp!.messageId
    await h.db.execute(sql`UPDATE receipt_messages SET "createdAt" = now() - interval '29 days' WHERE id = ${id}`)
    assert.deepEqual((await outbox()).map((m) => m.id), [id], 'the laptop was off for weeks: still sent')
    await h.db.execute(sql`UPDATE receipt_messages SET "createdAt" = now() - interval '31 days' WHERE id = ${id}`)
    assert.deepEqual(await outbox(), [])
  })

  test('settings: the PC gets hours, limit and Link again with its outbox; the page shows its status', async () => {
    await settings({ whatsappToParties: false, sendFrom: 8, sendTo: 20, dailyLimit: 120 })
    let c = (await whatsappOutbox(h.db)).config
    assert.deepEqual({ ...c, gmailAt: '' }, { sendFrom: 8, sendTo: 20, dailyLimit: 120, linkRequestedAt: '', gmailAt: '' })
    await assert.rejects(settings({ sendFrom: 21, sendTo: 9 }), /start before they end/)
    await assert.rejects(settings({ dailyLimit: 0 }), /daily limit/)

    // Test mode again: a new receipt goes to the shop's own chat.
    const r = await collect('W1')
    assert.equal(r.whatsapp?.testInbox, true)

    const at = await requestLink(h.db, acct)
    c = (await whatsappOutbox(h.db)).config
    assert.equal(c.linkRequestedAt, at)

    let page = await loadMessagesPage(h.db, 30)
    assert.equal(page.status, null, 'the PC has not reported')
    assert.equal(page.linkRequestedAt, at)
    assert.equal(page.waiting, 1)
    assert.deepEqual(page.settings, { emailToParties: false, whatsappToParties: false, sendFrom: 8, sendTo: 20, dailyLimit: 120 })

    await saveStatus(h.db, { state: 'linking', qr: '2@abc', linkRequestedAt: at })
    page = await loadMessagesPage(h.db, 30)
    assert.equal(page.status?.state, 'linking')
    assert.equal(page.status?.qr, '2@abc')
    await saveStatus(h.db, { state: 'connected', phone: '+91 96625 81704', qr: 'ignored when connected', linkRequestedAt: at })
    page = await loadMessagesPage(h.db, 30)
    assert.deepEqual({ ...page.status, at: '' }, { state: 'connected', phone: '919662581704', qr: '', at: '', linkRequestedAt: at })
    await assert.rejects(saveStatus(h.db, { state: 'hacked' }), /Unknown state/)
    await reportWhatsApp(h.db, { id: r.whatsapp!.messageId, result: 'sent' })
    page = await loadMessagesPage(h.db, 30)
    assert.equal(page.waiting, 0)
    assert.ok(page.lastSent)
  })

  test('the PC watches the bill-email Gmail; a change moves gmailAt', async () => {
    assert.equal(await senderGmail(h.db), null, 'no Gmail set up yet')
    await saveSender(h.db, acct, 'shop@gmail.com', 'abcdabcdabcdabcd')
    const g = await senderGmail(h.db)
    assert.equal(g?.user, 'shop@gmail.com')
    assert.equal(g?.password, 'abcdabcdabcdabcd')
    assert.equal((await whatsappOutbox(h.db)).config.gmailAt, g?.gmailAt)
  })
})
