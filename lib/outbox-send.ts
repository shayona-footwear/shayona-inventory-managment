'use client'

// Sending the phone's outbox (lib/outbox.ts). Used by the screens right after saving (so online it
// feels instant) and by components/outbox-sync.tsx for whatever is still waiting.
//
// No answer at all (no signal, or a page from an older version of the app calling an action that no
// longer exists) → the item keeps waiting. The server's answer decides the rest: sent → removed;
// "try later" (no session, database asleep) → waiting; refused → kept as refused with the reason.

import { sendCollectionAction } from '@/app/actions/collections'
import { isNetworkError, markRefused, readOutbox, removeItem, type OutboxItem } from './outbox'
import type { SendResult } from './outbox-server'

export type SendOutcome =
  | { state: 'sent'; value: unknown }
  | { state: 'waiting'; signIn: boolean; message: string }
  | { state: 'refused'; message: string }

const inFlight = new Set<string>()

function callServer(item: OutboxItem): Promise<SendResult<unknown>> {
  switch (item.kind) {
    case 'collection': return sendCollectionAction(item.payload)
    default: return Promise.resolve({ ok: false, retry: true, signIn: false, message: 'This app version cannot send it yet: open the app again later.' })
  }
}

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
    if (r.ok) { removeItem(userId, item.clientId); return { state: 'sent', value: r.value } }
    if (r.retry) return { state: 'waiting', signIn: r.signIn, message: r.message }
    markRefused(userId, item.clientId, r.message)
    return { state: 'refused', message: r.message }
  } finally {
    inFlight.delete(item.clientId)
  }
}

export interface FlushResult { sent: number; waiting: number; refused: number; signIn: boolean }

/** Sends every waiting item, oldest first, one after another; stops at the first "no signal". */
export async function flushOutbox(userId: string): Promise<FlushResult> {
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
