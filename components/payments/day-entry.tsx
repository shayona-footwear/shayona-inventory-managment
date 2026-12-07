'use client'

// A salesman's expense or another firm's money for his day sheet (owner, 6 Dec 2026; migration 0033).
// No approval: it is taken off (expense) or added to (other firm) what he deposits. Saved on the phone
// first and sent from the outbox (lib/outbox.ts), so it works with no signal; the day is the phone's.

import { useState, useTransition } from 'react'
import { DialogKeys } from '@/components/dialog-keys'
import { formatRs } from '@/lib/billing/bill-amounts'
import { toPaise } from '@/lib/billing/bill-totals'
import { putItem, removeItem, uuid, type OutboxItem } from '@/lib/outbox'
import { sendItem } from '@/lib/outbox-send'
import type { DayEntryKind } from '@/lib/payments/day-sheets'

const EXPENSES = ['Diesel / petrol', 'Food', 'Bus / auto', 'Phone', 'Courier']
const inputCls = 'mt-1 h-12 w-full rounded-xl border border-border bg-background px-3 text-base focus:outline-none focus:ring-2 focus:ring-ring'

function paiseOf(text: string): number | null {
  const t = text.replace(/,/g, '').trim()
  if (!t) return null
  try { const p = toPaise(t); return p > 0 ? p : null } catch { return null }
}

export function DayEntrySheet({ userId, kind, onClose, onSaved }: { userId: string; kind: DayEntryKind; onClose: () => void; onSaved: () => void }) {
  const [clientId, setClientId] = useState(uuid)
  const [label, setLabel] = useState(kind === 'expense' ? EXPENSES[0] : '')
  const [other, setOther] = useState('')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState<{ sent: boolean; text: string } | null>(null)
  const [saving, start] = useTransition()
  const title = kind === 'expense' ? 'Expense' : 'Other firm\'s money'
  const what = kind === 'expense' ? (label === 'Other' ? other.trim() : label) : label.trim()
  const amountPaise = paiseOf(amount)
  const problem = !what ? (kind === 'expense' ? 'Type what the expense was.' : 'Type whose money it is.') : !amountPaise ? 'Type the amount.' : ''

  const save = () => {
    if (problem || saving || !amountPaise) { setError(problem); return }
    setError('')
    const item: OutboxItem = {
      clientId, kind: 'day_entry', savedAt: Date.now(), label: `${kind === 'expense' ? 'Expense' : 'Other firm'}: ${what}`, summary: formatRs(amountPaise), status: 'waiting',
      payload: { clientId, savedBy: userId, savedAt: Date.now(), kind, label: what, amountPaise, note },
    }
    const kept = putItem(userId, item)
    start(async () => {
      const o = await sendItem(userId, item)
      if (o.state === 'sent') { setDone({ sent: true, text: `${title} saved: ${what} ${formatRs(amountPaise)}.` }); onSaved() }
      else if (o.state === 'refused') { removeItem(userId, clientId); setError(o.message) }
      else if (kept) { setDone({ sent: false, text: `Saved on this phone: ${what} ${formatRs(amountPaise)}. It will send itself when there is signal.` }); onSaved() }
      else setError('No signal, and this phone would not keep it. Write it down and save it again later.')
    })
  }
  const another = () => { setClientId(uuid()); setDone(null); setAmount(''); setNote(''); setOther(''); setError(''); if (kind === 'other_firm') setLabel('') }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <DialogKeys onClose={onClose} label={title} />
      <section role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-lg flex-col border-l border-border bg-card shadow-2xl">
        <div className="flex items-center gap-3 border-b border-border px-4 py-3">
          <h2 className="flex-1 text-lg font-bold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-10 w-10 items-center justify-center rounded-lg border border-border hover:bg-muted">✕</button>
        </div>
        {done ? (
          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            <p role="status" className={`rounded-2xl border p-4 text-sm ${done.sent ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200' : 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200'}`}>{done.text}</p>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={another} className="h-12 rounded-xl bg-primary text-sm font-bold text-primary-foreground">Add another</button>
              <button type="button" onClick={onClose} className="h-12 rounded-xl border border-border text-sm font-semibold hover:bg-muted">Done</button>
            </div>
          </div>
        ) : (
          <form className="flex-1 space-y-4 overflow-y-auto p-4" onSubmit={(e) => { e.preventDefault(); save() }}>
            {kind === 'expense' ? (
              <div>
                <span className="text-xs font-medium text-muted-foreground" id="exp-what">What for</span>
                <div role="radiogroup" aria-labelledby="exp-what" className="mt-1 grid grid-cols-2 gap-2">
                  {[...EXPENSES, 'Other'].map((x) => (
                    <button key={x} type="button" role="radio" aria-checked={label === x} onClick={() => setLabel(x)}
                      className={`h-11 rounded-xl border text-sm font-semibold ${label === x ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:bg-muted'}`}>{x}</button>
                  ))}
                </div>
                {label === 'Other' && <input value={other} onChange={(e) => setOther(e.target.value)} maxLength={60} placeholder="What was it?" aria-label="What was it?" className={inputCls} />}
              </div>
            ) : (
              <label className="block text-xs font-medium text-muted-foreground">Whose money (firm or person)
                <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} autoFocus className={inputCls} />
              </label>
            )}
            <label className="block text-xs font-medium text-muted-foreground">Amount (₹)
              <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0" className={`${inputCls} text-2xl font-bold tabular-nums`} />
            </label>
            <label className="block text-xs font-medium text-muted-foreground">Note (optional)
              <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} className={inputCls} />
            </label>
            <p className="text-xs text-muted-foreground">{kind === 'expense' ? 'Taken off what you deposit today.' : 'Added to what you deposit today. It is not any party\'s payment.'}</p>
            {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
            <div className="sticky bottom-0 -mx-4 border-t border-border bg-card px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3">
              <button type="submit" data-primary disabled={saving} className="h-12 w-full rounded-xl bg-primary px-4 text-base font-bold text-primary-foreground disabled:opacity-50">
                {saving ? 'Saving…' : `Save${amountPaise ? ` ${formatRs(amountPaise)}` : ''}`}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  )
}
