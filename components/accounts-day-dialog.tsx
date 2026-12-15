'use client'

// Biller → Receipts → Day to accounts (owner, 15 Dec 2026): one bill date's bills (Shayona, Sai, Cash —
// untick a series to leave it out) as ONE PDF to the old ERP's accounts email (Master → Settings →
// Bill email). The same email also goes by itself every evening when that is switched on there.

import { useEffect, useState, useTransition } from 'react'
import { Mail, X } from 'lucide-react'
import { getAccountsDay, mailDayToAccounts, type AccountsDay } from '@/app/actions/bill-email'
import { BILL_KINDS, BILL_KIND_LABEL, istDay, type BillKind } from '@/lib/billing/bill-kind'
import { DialogKeys } from '@/components/dialog-keys'

const OFFLINE = 'Could not reach the server. Check the connection, refresh the page and try again.'
const rs = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })

export function AccountsDayDialog({ initialDate, initialKind, onClose }: { initialDate: string; initialKind: BillKind | 'all'; onClose: () => void }) {
  const [date, setDate] = useState(initialDate)
  const [kinds, setKinds] = useState<Set<BillKind>>(() => new Set(initialKind === 'all' ? BILL_KINDS : [initialKind]))
  const [d, setD] = useState<AccountsDay | null>(null)
  const [loadErr, setLoadErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, start] = useTransition()

  // One call per date chosen (3 small queries).
  useEffect(() => {
    let live = true
    setD(null); setLoadErr(null); setMsg(null)
    getAccountsDay(date).then((x) => { if (live) setD(x) }).catch(() => { if (live) setLoadErr(OFFLINE) })
    return () => { live = false }
  }, [date])

  const chosen = d ? d.counts.filter((c) => kinds.has(c.kind)) : []
  const bills = chosen.reduce((s, c) => s + c.bills, 0)
  const pairs = chosen.reduce((s, c) => s + c.pairs, 0)
  const total = chosen.reduce((s, c) => s + c.totalPaise, 0)
  const problem = d && (!d.senderReady ? 'Bill email is not set up yet. An admin adds the sender Gmail in Master → Settings → Bill email.'
    : d.to.length === 0 ? 'No accounts email saved yet. An admin adds it in Master → Settings → Bill email.' : null)
  const sent = msg?.ok === true

  const toggle = (k: BillKind) => setKinds((prev) => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n })

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={() => !busy && onClose()}>
      <DialogKeys onClose={() => !busy && onClose()} />
      <section role="dialog" aria-modal="true" aria-labelledby="acc-h" onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md space-y-4 rounded-t-2xl border border-border bg-card p-5 shadow-2xl sm:rounded-2xl">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/15 text-primary"><Mail className="h-4 w-4" aria-hidden /></span>
          <div className="min-w-0 flex-1">
            <h2 id="acc-h" className="text-base font-bold">Day&apos;s bills to accounts</h2>
            <p className="truncate text-xs text-muted-foreground" data-no-translate>{d ? (d.to.length ? `To ${d.to.join(', ')} · one PDF` : 'No accounts email saved') : 'Loading…'}</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="flex h-9 w-9 items-center justify-center rounded-lg border border-border hover:bg-muted disabled:opacity-50"><X className="h-4 w-4" aria-hidden /></button>
        </div>

        <label className="block text-sm font-medium">Bill date
          <input type="date" value={date} max={istDay()} onChange={(e) => e.target.value && setDate(e.target.value)} disabled={busy || sent}
            className="mt-1 h-11 w-full rounded-xl border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring" />
        </label>

        <div role="group" aria-label="Series to send" className="grid grid-cols-3 gap-2">
          {BILL_KINDS.map((k) => {
            const c = d?.counts.find((x) => x.kind === k)
            const on = kinds.has(k)
            return (
              <button key={k} type="button" aria-pressed={on} onClick={() => toggle(k)} disabled={busy || sent}
                className={`rounded-xl border px-2 py-2 text-left transition-colors disabled:opacity-60 ${on ? 'border-primary bg-primary/10' : 'border-border bg-background opacity-70'}`}>
                <span className="flex items-center gap-1.5 text-sm font-semibold">
                  <span className={`flex h-4 w-4 items-center justify-center rounded border text-[10px] ${on ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`} aria-hidden>{on ? '✓' : ''}</span>
                  {BILL_KIND_LABEL[k]}
                </span>
                <span className="mt-0.5 block text-[11px] tabular-nums text-muted-foreground">{c ? `${c.bills} bill${c.bills === 1 ? '' : 's'} · ${rs(c.totalPaise)}` : '…'}</span>
              </button>
            )
          })}
        </div>

        {d && <p className="text-sm" role="status">{bills ? <><b>{bills}</b> bill{bills === 1 ? '' : 's'} · {pairs} pairs · <b>{rs(total)}</b></> : <span className="text-muted-foreground">No bills on this day for the series ticked.</span>}</p>}
        {d?.auto && (
          <p className="text-xs text-muted-foreground">Also sent by itself every evening (bills made since the last evening email).{d.last ? ` Last: ${when(d.last.at)}${d.last.error ? ` — not sent: ${d.last.error}` : `, ${d.last.bills} bill${d.last.bills === 1 ? '' : 's'}${d.last.auto ? '' : ` (by ${d.last.byName})`}`}.` : ''}</p>
        )}
        {problem && <p className="rounded-lg bg-amber-500/15 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">{problem}</p>}
        {loadErr && <p className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-700 dark:text-red-300">{loadErr}</p>}
        {msg && <p role="status" className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200' : 'bg-red-500/15 text-red-700 dark:text-red-300'}`}>{msg.text}</p>}

        {sent ? (
          <button type="button" onClick={onClose} className="h-12 w-full rounded-xl border border-border text-sm font-bold hover:bg-muted">Done</button>
        ) : (
          <button data-primary type="button" disabled={busy || !d || !!problem || bills === 0}
            onClick={() => start(async () => {
              setMsg(null)
              try {
                const r = await mailDayToAccounts({ date, kinds: [...kinds] })
                setMsg(r.ok ? { ok: true, text: `Sent ${r.bills} bill${r.bills === 1 ? '' : 's'} as one PDF to ${r.sentTo.join(', ')}.` } : { ok: false, text: r.error })
              } catch { setMsg({ ok: false, text: OFFLINE }) }
            })}
            className="h-12 w-full rounded-xl bg-primary text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
            {busy ? 'Sending…' : `Send ${bills || ''} bill${bills === 1 ? '' : 's'} to accounts`}
          </button>
        )}
      </section>
    </div>
  )
}
