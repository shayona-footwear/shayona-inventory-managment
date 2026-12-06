'use client'

// New orders saved on this phone and not sent yet (no signal), or refused when sent (credit hold …).
// They live in the phone's outbox (lib/outbox.ts) and go by themselves (components/outbox-sync.tsx).
// A refused one — or a waiting one the salesman wants to change — goes back to Drafts.

import { useEffect, useState } from 'react'
import { onOutboxChange, readOutbox, removeItem, type OutboxItem } from '@/lib/outbox'
import { flushOutbox, isSending } from '@/lib/outbox-send'
import { saveDraft, type OrderDraft } from '@/lib/orders/drafts'

const timeText = (ms: number) => new Date(ms).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })

export function PhoneOrders({ userId, draftKey, onDraftsChanged }: {
  userId: string
  /** lib/orders/drafts.ts storage key of this salesman. */
  draftKey: string
  onDraftsChanged: () => void
}) {
  const [items, setItems] = useState<OutboxItem[]>([])
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const read = () => setItems(readOutbox(userId).filter((x) => x.kind === 'order'))
    read()
    return onOutboxChange(read)
  }, [userId])
  if (!items.length) return null

  const backToDraft = (x: OutboxItem) => {
    setError('')
    if (isSending(x.clientId)) { setError('It is being sent right now. Try again in a moment.'); return }
    const d = x.restore as OrderDraft | undefined
    if (!d || !saveDraft(draftKey, { ...d, savedAt: Date.now() })) { setError('Could not put it back in Drafts on this phone.'); return }
    removeItem(userId, x.clientId)
    onDraftsChanged()
  }
  const sendNow = async () => { setSending(true); try { await flushOutbox(userId) } finally { setSending(false) } }

  return (
    <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 text-sm font-semibold text-amber-900 dark:text-amber-200">{`${items.length} order${items.length === 1 ? '' : 's'} on this phone, not sent yet`}</p>
        {items.some((x) => x.status === 'waiting') && (
          <button type="button" onClick={() => void sendNow()} disabled={sending} className="h-9 rounded-lg border border-amber-400 px-3 text-sm font-semibold disabled:opacity-50 dark:border-amber-700">
            {sending ? 'Sending…' : 'Send now'}
          </button>
        )}
      </div>
      <ul className="mt-2 space-y-1.5">
        {items.map((x) => (
          <li key={x.clientId} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
            <span className="font-medium" data-no-translate>{x.label}</span>
            <span className="tabular-nums">{x.summary}</span>
            <span className="text-xs text-muted-foreground">{`saved ${timeText(x.savedAt)}`}</span>
            {x.status === 'refused'
              ? <span className="basis-full text-xs text-red-600 dark:text-red-400">{`Not accepted: ${x.error ?? ''}`}</span>
              : <span className="text-xs text-amber-800 dark:text-amber-300">waiting for signal</span>}
            <span className="basis-full" />
            <button type="button" onClick={() => backToDraft(x)} className="text-xs font-semibold underline">Back to Drafts</button>
            {x.status === 'refused' && <button type="button" onClick={() => removeItem(userId, x.clientId)} className="text-xs font-semibold text-red-700 underline dark:text-red-300">Remove</button>}
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="mt-1 text-sm text-red-600 dark:text-red-400">{error}</p>}
    </div>
  )
}
