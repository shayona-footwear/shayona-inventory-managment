'use server'

// Salesman collections (migration 0031; lib/payments/collections.ts).
// Record: salesman + admin (payments.collect). Accept / not handed over / resend: the office
// (payments.record). Each write is one transaction; the receipt email is sent after the answer
// (next/server after), so the salesman's screen shows "Saved" without waiting for Gmail.

import { after } from 'next/server'
import { db } from '@/lib/db'
import { requirePermission } from '@/lib/authz'
import {
  acceptCollection, notHandedOver, recordCollection, sendMessage,
  type MessageStatus, type RecordedCollection,
} from '@/lib/payments/collections'
import type { PartySummary } from '@/lib/payments/payments'
import { assertSavedBy, sendFailure, type SendResult } from '@/lib/outbox-server'
import type { SlipInto } from '@/lib/payments/slips'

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

export async function acceptCollectionAction(paymentId: number, into: SlipInto, day: string): Promise<{ receiptNo: string; slipNo: string; allocatedPaise: number; party: PartySummary }> {
  const u = await requirePermission('payments.record')
  const i: SlipInto = into?.kind === 'bank' ? { kind: 'bank', bankAccountId: idOf(into.bankAccountId, 'Bank') } : { kind: 'cash' }
  return db.transaction((tx) => acceptCollection(tx, actorOf(u), idOf(paymentId), i, String(day ?? '')))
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
