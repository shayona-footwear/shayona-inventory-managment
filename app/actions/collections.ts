'use server'

// Salesman collections and day sheets (migrations 0031, 0033; lib/payments/collections.ts,
// lib/payments/day-sheets.ts). Collect, expenses, other firm's money: salesman + admin
// (payments.collect), sent from the phone's outbox. Not handed over / resend: the office
// (payments.record). Counting is done from the bank statement. Each write is one transaction; the
// receipt email is sent after the answer (next/server after), so the salesman never waits for Gmail.

import { after } from 'next/server'
import { db } from '@/lib/db'
import { requirePermission } from '@/lib/authz'
import { hasPermission } from '@/lib/permissions'
import { notHandedOver, recordCollection, sendMessage, type MessageStatus, type RecordedCollection } from '@/lib/payments/collections'
import { addDayEntry, removeDayEntry } from '@/lib/payments/day-sheets'
import { assertSavedBy, sendFailure, type SendResult } from '@/lib/outbox-server'

const actorOf = (u: { id: string; name: string }) => ({ id: u.id, name: u.name })
const idOf = (v: unknown, what = 'Collection') => {
  const n = Number(v)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${what} not found.`)
  return n
}
const sendLater = (messageId: number | null, status: MessageStatus | null) => {
  if (messageId && status === 'queued') {
    after(async () => {
      const r = await sendMessage(db, messageId)
      if (r.status === 'failed') console.error('[collections] receipt message', messageId, r.error)
    })
  }
}

/** From the phone's outbox (lib/outbox.ts): answers instead of throwing (lib/outbox-server.ts). */
export async function sendCollectionAction(input: unknown): Promise<SendResult<RecordedCollection>> {
  try {
    const u = await requirePermission('payments.collect')
    assertSavedBy(u, input)
    const r = await db.transaction((tx) => recordCollection(tx, actorOf(u), input))
    if (!r.repeated) sendLater(r.messageId, r.messageStatus)
    return { ok: true, value: r }
  } catch (e) {
    return sendFailure(e)
  }
}

/** An expense or another firm's money, from the phone's outbox. */
export async function sendDayEntryAction(input: unknown): Promise<SendResult<{ id: number; day: string; repeated: boolean }>> {
  try {
    const u = await requirePermission('payments.collect')
    assertSavedBy(u, input)
    return { ok: true, value: await db.transaction((tx) => addDayEntry(tx, actorOf(u), input)) }
  } catch (e) {
    return sendFailure(e)
  }
}

/** Take off a wrong expense / other firm's money (the salesman his own; the office any), while not deposited. */
export async function removeDayEntryAction(id: number): Promise<void> {
  const u = await requirePermission('payments.view')
  const office = hasPermission(u.roles, 'payments.record')
  if (!office && !hasPermission(u.roles, 'payments.collect')) throw new Error('Forbidden')
  await db.transaction((tx) => removeDayEntry(tx, actorOf(u), idOf(id, 'Entry'), { office }))
}

export async function notHandedOverAction(paymentId: number, reason: string): Promise<{ receiptNo: string; messageStatus: MessageStatus }> {
  const u = await requirePermission('payments.record')
  const r = await db.transaction((tx) => notHandedOver(tx, actorOf(u), idOf(paymentId), reason))
  sendLater(r.messageId, r.messageStatus)
  return { receiptNo: r.receiptNo, messageStatus: r.messageStatus }
}

/** Send a failed / waiting message again, now (the office waits ~2 s for Gmail). */
export async function resendMessageAction(messageId: number): Promise<{ status: MessageStatus; error: string; sentTo: string }> {
  await requirePermission('payments.record')
  return sendMessage(db, idOf(messageId, 'Message'))
}
