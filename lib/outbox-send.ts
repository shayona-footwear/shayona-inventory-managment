'use client'

// Sending the phone's outbox (lib/outbox.ts). Used by the screens right after saving (so online it
// feels instant) and by components/outbox-sync.tsx for whatever is still waiting.
//
// No answer at all (no signal, or a page from an older version of the app calling an action that no
// longer exists) → the item keeps waiting. The server's answer decides the rest: sent → removed;
// "try later" (no session, database asleep) → waiting; refused → kept as refused with the reason.

import { sendCollectionAction, sendDayEntryAction } from '@/app/actions/collections'
import { sendOrderAction } from '@/app/actions/orders'
import type { CreateOrderInput } from './orders/new-order'
import { isNetworkError, markRefused, readOutbox, removeItem, type OutboxItem } from './outbox'
import type { SendResult } from './outbox-server'

export type SendOutcome =
  | { state: 'sent'; value: unknown }
  | { state: 'waiting'; signIn: boolean; message: string }
  | { state: 'refused'; message: string }

const inFlight = new Set<string>()

const SENT_EVENT = 'shayona-outbox-sent'
interface SentDetail { kind: OutboxItem['kind']; clientId: string; value: unknown }

/** Calls `fn` with what the server saved for each item sent from this tab (e.g. the new order's row). */
export function onItemSent(fn: (d: SentDetail) => void): () => void {
  const h = (e: Event) => fn((e as CustomEvent<SentDetail>).detail)
  window.addEventListener(SENT_EVENT, h)
  return () => window.removeEventListener(SENT_EVENT, h)
}

function callServer(item: OutboxItem): Promise<SendResult<unknown>> {
  switch (item.kind) {
    case 'collection': return sendCollectionAction(item.payload)
    case 'order': return sendOrderAction(item.payload as unknown as CreateOrderInput)
    case 'day_entry': return sendDayEntryAction(item.payload)
    default: return Promise.resolve({ ok: false, retry: true, signIn: false, message: 'This app version cannot send it yet: open the app again later.' })
  }
}

/** This item is being sent from this tab right now. */
export const isSending = (clientId: string) => inFlight.has(clientId)

export async function sendItem(userId: string, item: OutboxItem): Promise<SendOutcome> {
  if (inFlight.has(item.clientId)) return { state: 'waiting', signIn: false, message: 'Sending…' }
  inFlight.add(item.clientId)
  try {
    let r: SendResult<unknown>
    try {
      r = await callServer(item)
    } catch (e) {
      return { state: 'waiting', signIn: false, message: isNetworkError(e) ? 'No signal: it will be sent when the phone is online.' : 'Could not reach the server: it will be sent again.' }
    }
    if (r.ok) {
      removeItem(userId, item.clientId)
      window.dispatchEvent(new CustomEvent<SentDetail>(SENT_EVENT, { detail: { kind: item.kind, clientId: item.clientId, value: r.value } }))
      return { state: 'sent', value: r.value }
    }
    if (r.retry) return { state: 'waiting', signIn: r.signIn, message: r.message }
    markRefused(userId, item.clientId, r.message)
    return { state: 'refused', message: r.message }
  } finally {
    inFlight.delete(item.clientId)
  }
}

export interface FlushResult { sent: number; waiting: number; refused: number; signIn: boolean }

/**
 * Sends every waiting item, oldest first, one after another; stops at the first "no signal". Every
 * open tab of the app runs this when the phone comes online: a browser lock lets one tab send while
 * the others skip (the server would save each item once anyway).
 */
export async function flushOutbox(userId: string): Promise<FlushResult> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!locks) return flushNow(userId)
  const r = await locks.request(`shayona-outbox:${userId}`, { ifAvailable: true }, (lock) => (lock ? flushNow(userId) : null))
  return r ?? { sent: 0, waiting: readOutbox(userId).filter((x) => x.status === 'waiting').length, refused: 0, signIn: false }
}

async function flushNow(userId: string): Promise<FlushResult> {
  const res: FlushResult = { sent: 0, waiting: 0, refused: 0, signIn: false }
  const waiting = readOutbox(userId).filter((x) => x.status === 'waiting')
  for (let i = 0; i < waiting.length; i++) {
    const o = await sendItem(userId, waiting[i])
    if (o.state === 'sent') res.sent++
    else if (o.state === 'refused') res.refused++
    else {
      res.signIn ||= o.signIn
      res.waiting += waiting.length - i
      break
    }
  }
  return res
}
