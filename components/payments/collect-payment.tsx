'use client'

// Collect (migration 0031): the salesman, at the shop, records the cash / UPI / cheque the shopkeeper
// handed him. He cannot edit or delete it afterwards. The shopkeeper is sent a receipt (email now —
// to the shop's own inbox until it is switched on for parties — WhatsApp later); the office then
// accepts it in Payments → Collections. Phone first: big buttons, the amount keypad opens by itself.

import { useState, useTransition } from 'react'
import { DialogKeys } from '@/components/dialog-keys'
import { PartyPicker } from './party-picker'
import { formatRs } from '@/lib/billing/bill-amounts'
import { toPaise } from '@/lib/billing/bill-totals'
import { putItem, removeItem, uuid, type OutboxItem } from '@/lib/outbox'
import { sendItem } from '@/lib/outbox-send'
import type { PartyChoice } from '@/lib/payments/queries'
import type { RecordedCollection } from '@/lib/payments/collections'
import type { CollectMode } from '@/lib/payments/receipt-message'
import { dayText, istToday } from './print'

const MODES: Array<{ id: CollectMode; label: string }> = [{ id: 'cash', label: 'Cash' }, { id: 'upi', label: 'UPI' }, { id: 'cheque', label: 'Cheque' }]
const inputCls = 'mt-1 h-12 w-full rounded-xl border border-border bg-background px-3 text-base focus:outline-none focus:ring-2 focus:ring-ring'

function paiseOf(text: string): number | null {
  const t = text.replace(/,/g, '').trim()
  if (!t) return null
  try { const p = toPaise(t); return p > 0 ? p : null } catch { return null }
}

/** What the salesman is told about the shopkeeper's receipt. */
export function messageLine(r: Pick<RecordedCollection, 'messageStatus' | 'toAddress' | 'testInbox'>): string {
  if (r.messageStatus === 'no_address') return 'No email for this party: no receipt sent. Ask the office to add it.'
  if (r.testInbox) return `Receipt email is going to the shop inbox for now${r.toAddress ? `, not to ${r.toAddress}` : ' — this party has no email'}.`
  return `Receipt email is going to ${r.toAddress}.`
}

/** The WhatsApp copy ('' = WhatsApp is off). */
export function whatsappLine(w: RecordedCollection['whatsapp']): string {
  if (!w) return ''
  if (w.status === 'no_address') return 'No mobile number for this party: no WhatsApp receipt. Ask the office to add it.'
  if (w.testInbox) return `WhatsApp receipt is going to the shop's own WhatsApp for now${w.toAddress ? `, not to ${w.toAddress}` : ' — this party has no mobile number'}.`
  return `WhatsApp receipt is going to ${w.toAddress}.`
}

export function CollectPayment({ userId, parties, initialPartyId, onClose, onSaved }: {
  /** The phone's outbox belongs to this user (lib/outbox.ts). */
  userId: string
  parties: PartyChoice[]
  initialPartyId?: string | null
  onClose: () => void
  /** Sent, or saved on the phone to send later. */
  onSaved: () => void
}) {
  const [clientId, setClientId] = useState(uuid)
  const [party, setParty] = useState<PartyChoice | null>(() => parties.find((p) => p.id === initialPartyId) ?? null)
  const [mode, setMode] = useState<CollectMode>('cash')
  const [amount, setAmount] = useState('')
  const [chequeNo, setChequeNo] = useState('')
  const [chequeBank, setChequeBank] = useState('')
  const [chequeDate, setChequeDate] = useState(istToday())
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<RecordedCollection | null>(null)
  /** Saved on the phone, not sent yet. */
  const [waiting, setWaiting] = useState<{ partyName: string; amountPaise: number; mode: CollectMode; message: string; signIn: boolean } | null>(null)
  const [saving, start] = useTransition()

  const amountPaise = paiseOf(amount)
  const problem = !party ? 'Choose the party.'
    : !amountPaise ? 'Type the amount.'
      : mode === 'cheque' && (!chequeNo.trim() || !chequeBank.trim() || !chequeDate) ? 'Type the cheque number, date and bank.'
        : ''

  // Saved on the phone first, then sent: with no signal it waits in the outbox and goes by itself
  // (components/outbox-sync.tsx). The phone's time is the day the money was taken.
  const save = () => {
    if (problem || saving || !party || !amountPaise) { setError(problem); return }
    setError('')
    const item: OutboxItem = {
      clientId, kind: 'collection', savedAt: Date.now(), label: party.name, summary: `${formatRs(amountPaise)} ${mode.toUpperCase()}`, status: 'waiting',
      payload: {
        clientId, savedBy: userId, collectedAt: Date.now(), retailerId: party.id, mode, amountPaise,
        chequeNo: mode === 'cheque' ? chequeNo : undefined, chequeBank: mode === 'cheque' ? chequeBank : undefined,
        chequeDate: mode === 'cheque' ? chequeDate : undefined, reference: mode === 'upi' ? reference : undefined, note,
      },
    }
    const kept = putItem(userId, item)
    start(async () => {
      const o = await sendItem(userId, item)
      if (o.state === 'sent') {
        setSaved(o.value as RecordedCollection)
        onSaved()
      } else if (o.state === 'refused') {
        // He is here: show why and let him correct it (nothing was saved on the server).
        removeItem(userId, clientId)
        setError(o.message)
      } else if (kept) {
        setWaiting({ partyName: party.name, amountPaise, mode, message: o.message, signIn: o.signIn })
        onSaved()
      } else {
        setError('No signal, and this phone would not keep it (storage full or private window). Write it down and save it again later.')
      }
    })
  }
  const another = () => {
    setClientId(uuid()); setSaved(null); setWaiting(null); setParty(null); setAmount(''); setChequeNo(''); setChequeBank('')
    setChequeDate(istToday()); setReference(''); setNote(''); setMode('cash'); setError('')
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <DialogKeys onClose={onClose} label="Collect payment" />
      <section role="dialog" aria-modal="true" aria-label="Collect payment" onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-lg flex-col border-l border-border bg-card shadow-2xl">
        <div className="flex items-center gap-3 border-b border-border px-4 py-3">
          <h2 className="flex-1 text-lg font-bold">Collect payment</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-10 w-10 items-center justify-center rounded-lg border border-border hover:bg-muted">✕</button>
        </div>

        {waiting ? (
          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            <div role="status" className="rounded-2xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/30">
              <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">Saved on this phone — not sent yet</p>
              <p className="mt-1 text-2xl font-bold tabular-nums">{formatRs(waiting.amountPaise)}</p>
              <p className="mt-1 text-sm" data-no-translate>{waiting.partyName}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{`${waiting.mode.toUpperCase()} · ${dayText(istToday())}`}</p>
            </div>
            <p className="text-sm">{waiting.signIn
              ? 'Sign in again and it will be sent. The receipt number and the shopkeeper\'s receipt come then.'
              : 'It will send itself when the phone has signal. The receipt number and the shopkeeper\'s receipt come then.'}</p>
            <p className="text-xs text-muted-foreground">Do not clear this browser&apos;s data until it is sent.</p>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={another} className="h-12 rounded-xl bg-primary text-sm font-bold text-primary-foreground">Collect another</button>
              <button type="button" onClick={onClose} className="h-12 rounded-xl border border-border text-sm font-semibold hover:bg-muted">Done</button>
            </div>
          </div>
        ) : saved ? (
          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            <div role="status" className="rounded-2xl border border-emerald-300 bg-emerald-50 p-4 dark:border-emerald-800 dark:bg-emerald-950/30">
              <p className="text-sm text-emerald-900 dark:text-emerald-200">{saved.repeated ? 'Already saved (nothing new)' : 'Saved — hand this money to the office'}</p>
              <p className="mt-1 text-2xl font-bold tabular-nums">{`${saved.receiptNo} · ${formatRs(saved.amountPaise)}`}</p>
              <p className="mt-1 text-sm" data-no-translate>{saved.partyName}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{`${saved.mode.toUpperCase()} · ${dayText(saved.receivedOn)}`}</p>
            </div>
            <p className="text-sm">{messageLine(saved)}</p>
            {whatsappLine(saved.whatsapp) && <p className="text-sm">{whatsappLine(saved.whatsapp)}</p>}
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={another} className="h-12 rounded-xl bg-primary text-sm font-bold text-primary-foreground">Collect another</button>
              <button type="button" onClick={onClose} className="h-12 rounded-xl border border-border text-sm font-semibold hover:bg-muted">Done</button>
            </div>
          </div>
        ) : (
          <form className="flex-1 space-y-4 overflow-y-auto p-4" onSubmit={(e) => { e.preventDefault(); save() }}>
            <PartyPicker parties={parties} value={party} onChange={setParty} autoFocus={!party} />

            <div role="radiogroup" aria-label="How it was paid" className="grid grid-cols-3 gap-2">
              {MODES.map((m) => (
                <button key={m.id} type="button" role="radio" aria-checked={mode === m.id} onClick={() => setMode(m.id)}
                  className={`h-12 rounded-xl border text-sm font-semibold ${mode === m.id ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:bg-muted'}`}>
                  {m.label}
                </button>
              ))}
            </div>

            <label className="block text-xs font-medium text-muted-foreground">Amount (₹)
              <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" autoFocus={!!party} placeholder="0"
                className={`${inputCls} text-2xl font-bold tabular-nums`} />
            </label>

            {mode === 'cheque' && (
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs font-medium text-muted-foreground">Cheque no.
                  <input value={chequeNo} onChange={(e) => setChequeNo(e.target.value)} inputMode="numeric" maxLength={20} className={inputCls} />
                </label>
                <label className="block text-xs font-medium text-muted-foreground">Cheque date
                  <input type="date" value={chequeDate} onChange={(e) => setChequeDate(e.target.value)} className={inputCls} />
                </label>
                <label className="col-span-2 block text-xs font-medium text-muted-foreground">Cheque&apos;s bank
                  <input value={chequeBank} onChange={(e) => setChequeBank(e.target.value)} maxLength={60} placeholder="e.g. HDFC, Udhna branch" className={inputCls} />
                </label>
              </div>
            )}
            {mode === 'upi' && (
              <label className="block text-xs font-medium text-muted-foreground">UPI reference (optional)
                <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} placeholder="From the shopkeeper's payment screen" className={inputCls} />
              </label>
            )}
            <label className="block text-xs font-medium text-muted-foreground">Note (optional)
              <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} className={inputCls} />
            </label>

            <p className="text-xs text-muted-foreground">It cannot be changed afterwards — check the amount. The shopkeeper gets a receipt. No signal? It is kept on the phone and sent later.</p>
            {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
            <div className="sticky bottom-0 -mx-4 border-t border-border bg-card px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3">
              <button type="submit" data-primary disabled={saving}
                className="h-12 w-full rounded-xl bg-primary px-4 text-base font-bold text-primary-foreground disabled:opacity-50">
                {saving ? 'Saving…' : `Save${amountPaise ? ` ${formatRs(amountPaise)}` : ''}`}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  )
}
