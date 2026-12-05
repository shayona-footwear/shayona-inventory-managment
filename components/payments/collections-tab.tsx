'use client'

// Payments → Collections (migration 0031). A salesman sees his own collections of a day
// with totals; the office sees every salesman's, a summary per salesman (what he should hand over),
// and on each waiting line: Accept (counted, onto the cash / bank slip), Not handed over (never
// counted; the shopkeeper is sent a correction) and Resend for a receipt that did not go.
// One GET per load (/api/payments?view=collections); actions update the list in place.

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { acceptCollectionAction, notHandedOverAction, resendMessageAction } from '@/app/actions/collections'
import { formatRs } from '@/lib/billing/bill-amounts'
import { onOutboxChange, readOutbox, removeItem, type OutboxItem } from '@/lib/outbox'
import { flushOutbox } from '@/lib/outbox-send'
import type { CollectionRow, MessageStatus } from '@/lib/payments/collections'
import type { BankAccount, SlipInto } from '@/lib/payments/slips'
import { dayText, istToday } from './print'

const inputCls = 'h-10 rounded-xl border border-border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring'
const STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'With salesman', cls: 'bg-amber-500/15 text-amber-800 dark:text-amber-300' },
  active: { label: 'Accepted', cls: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' },
  returned: { label: 'Not handed over', cls: 'bg-red-500/15 text-red-700 dark:text-red-300' },
}
const MSG: Record<MessageStatus, { label: string; cls: string }> = {
  queued: { label: 'Sending', cls: 'text-muted-foreground' },
  sent: { label: 'Sent', cls: 'text-emerald-700 dark:text-emerald-400' },
  failed: { label: 'Not sent', cls: 'text-red-600 dark:text-red-400' },
  no_address: { label: 'No email', cls: 'text-amber-700 dark:text-amber-400' },
}
const timeText = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const istDayOf = (ms: number) => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10)

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: 'no-store' })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error((j as { error?: string }).error || 'Could not load. Check the connection.')
  return j as T
}

interface Totals { cash: number; upi: number; cheque: number; waiting: number; accepted: number; notHanded: number; count: number }
function totalsOf(rows: CollectionRow[]): Totals {
  const t: Totals = { cash: 0, upi: 0, cheque: 0, waiting: 0, accepted: 0, notHanded: 0, count: 0 }
  for (const r of rows) {
    if (r.status === 'returned') { t.notHanded += r.amountPaise; continue }
    t[r.mode] += r.amountPaise
    t.count++
    if (r.status === 'pending') t.waiting += r.amountPaise
    if (r.status === 'active') t.accepted += r.amountPaise
  }
  return t
}

export function CollectionsTab({ userId, banks, office, version, onCollect, onChanged }: {
  /** Whose phone outbox to show (collections saved here, not sent yet). */
  userId: string
  banks: BankAccount[]
  /** The office (payments.record): every salesman, with Accept / Not handed over / Resend. */
  office: boolean
  version: number
  /** Opens Collect (salesman / admin); undefined when the user cannot collect. */
  onCollect?: () => void
  onChanged: () => void
}) {
  const [day, setDay] = useState(istToday())
  const [pendingOnly, setPendingOnly] = useState(false)
  const [rows, setRows] = useState<CollectionRow[] | null>(null)
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(false)
  const [onPhone, setOnPhone] = useState<OutboxItem[]>([])
  const [sending, setSending] = useState(false)

  const load = useCallback(async () => {
    setLoading(true); setErr('')
    try {
      setRows(await getJson<CollectionRow[]>(`/api/payments?view=collections&date=${day}${pendingOnly ? '&pending=1' : ''}`))
    } catch (e) {
      setErr(navigator.onLine === false ? 'No signal: showing only what is saved on this phone.' : e instanceof Error ? e.message : 'Could not load.')
    } finally { setLoading(false) }
  }, [day, pendingOnly])
  useEffect(() => { void load() }, [load, version])

  // The phone's outbox: when something on it was sent, the list is loaded again (1 query).
  const phoneCount = useRef(0)
  useEffect(() => {
    const read = () => {
      const mine = readOutbox(userId).filter((x) => x.kind === 'collection')
      if (mine.length < phoneCount.current) void load()
      phoneCount.current = mine.length
      setOnPhone(mine)
    }
    read()
    return onOutboxChange(read)
  }, [userId, load])
  const sendNow = async () => { setSending(true); try { await flushOutbox(userId) } finally { setSending(false) } }

  const totals = useMemo(() => totalsOf(rows ?? []), [rows])
  const bySalesman = useMemo(() => {
    const m = new Map<string, { name: string; rows: CollectionRow[] }>()
    for (const r of rows ?? []) {
      const k = r.salesmanId ?? r.salesmanName
      if (!m.has(k)) m.set(k, { name: r.salesmanName || '—', rows: [] })
      m.get(k)!.rows.push(r)
    }
    return [...m.values()].map((g) => ({ name: g.name, t: totalsOf(g.rows) }))
  }, [rows])
  const replace = (paymentId: number, patch: Partial<CollectionRow>) =>
    setRows((rs) => rs?.map((r) => (r.paymentId === paymentId ? { ...r, ...patch } : r)) ?? rs)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs font-medium text-muted-foreground">Day
          <input type="date" value={day} max={istToday()} onChange={(e) => e.target.value && setDay(e.target.value)} disabled={pendingOnly} className={`${inputCls} mt-1 block`} />
        </label>
        {office && (
          <label className="flex h-10 items-center gap-2 text-sm">
            <input type="checkbox" checked={pendingOnly} onChange={(e) => setPendingOnly(e.target.checked)} />
            All waiting (any day)
          </label>
        )}
        <button type="button" onClick={() => void load()} disabled={loading} className="h-10 rounded-xl border border-border px-3 text-sm font-semibold hover:bg-muted disabled:opacity-50">
          {loading ? 'Loading…' : 'Refresh'}
        </button>
        <span className="flex-1" />
        {onCollect && (
          <button type="button" onClick={onCollect} className="h-10 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90">+ Collect</button>
        )}
      </div>

      {onPhone.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
          <div className="flex flex-wrap items-center gap-2">
            <p className="flex-1 text-sm font-semibold text-amber-900 dark:text-amber-200">On this phone, not sent yet</p>
            {onPhone.some((x) => x.status === 'waiting') && (
              <button type="button" onClick={() => void sendNow()} disabled={sending} className="h-9 rounded-lg border border-amber-400 px-3 text-sm font-semibold disabled:opacity-50 dark:border-amber-700">
                {sending ? 'Sending…' : 'Send now'}
              </button>
            )}
          </div>
          <ul className="mt-2 space-y-1">
            {onPhone.map((x) => (
              <li key={x.clientId} className="flex flex-wrap items-center gap-x-2 text-sm">
                <span className="font-medium" data-no-translate>{x.label}</span>
                <span className="tabular-nums">{x.summary}</span>
                <span className="text-xs text-muted-foreground">{`saved ${dayText(istDayOf(x.savedAt))} ${timeText(new Date(x.savedAt).toISOString())}`}</span>
                {x.status === 'refused' ? (
                  <>
                    <span className="basis-full text-xs text-red-600 dark:text-red-400">{`Not accepted: ${x.error ?? ''}`}</span>
                    <button type="button" onClick={() => removeItem(userId, x.clientId)} className="text-xs font-semibold underline">Remove from phone</button>
                  </>
                ) : <span className="text-xs text-amber-800 dark:text-amber-300">waiting</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {rows?.some((r) => r.message?.testInbox) && (
        <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          Receipts go to the shop&apos;s own email inbox for now, not to shopkeepers.
        </p>
      )}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          ['Cash', totals.cash], ['UPI', totals.upi], ['Cheque', totals.cheque],
          [office ? 'Waiting to accept' : 'To hand over', totals.waiting],
        ].map(([label, v]) => (
          <div key={label as string} className="rounded-xl border border-border bg-card p-3">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="text-lg font-bold tabular-nums">{formatRs(v as number)}</p>
          </div>
        ))}
      </div>
      {totals.notHanded > 0 && <p className="text-sm text-red-600 dark:text-red-400">{`Not handed over: ${formatRs(totals.notHanded)}`}</p>}

      {office && bySalesman.length > 1 && (
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 text-xs text-muted-foreground">
              <tr><th className="px-3 py-2 text-left">Salesman</th><th className="px-3 py-2 text-right">Cash</th><th className="px-3 py-2 text-right">UPI</th><th className="px-3 py-2 text-right">Cheque</th><th className="px-3 py-2 text-right">Waiting</th></tr>
            </thead>
            <tbody>
              {bySalesman.map((g) => (
                <tr key={g.name} className="border-t border-border tabular-nums">
                  <td className="px-3 py-2 font-medium" data-no-translate>{g.name}</td>
                  <td className="px-3 py-2 text-right">{formatRs(g.t.cash)}</td><td className="px-3 py-2 text-right">{formatRs(g.t.upi)}</td>
                  <td className="px-3 py-2 text-right">{formatRs(g.t.cheque)}</td><td className="px-3 py-2 text-right font-semibold">{formatRs(g.t.waiting)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {err && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{err}</p>}
      {rows && rows.length === 0 && !loading && (
        <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          {pendingOnly ? 'Nothing waiting.' : `No collections on ${dayText(day)}.`}
        </p>
      )}
      <ul className="space-y-2">
        {(rows ?? []).map((r) => (
          <CollectionItem key={r.paymentId} r={r} office={office} banks={banks}
            onDone={(patch) => { replace(r.paymentId, patch); if (patch.status) onChanged() }} />
        ))}
      </ul>
    </div>
  )
}

function CollectionItem({ r, office, banks, onDone }: { r: CollectionRow; office: boolean; banks: BankAccount[]; onDone: (patch: Partial<CollectionRow>) => void }) {
  const [bank, setBank] = useState<number | null>(banks[0]?.id ?? null)
  const [refusing, setRefusing] = useState(false)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, start] = useTransition()
  const st = STATUS[r.status] ?? { label: r.status, cls: 'bg-muted text-muted-foreground' }
  const msg = r.message ? MSG[r.message.status] : null

  const run = (fn: () => Promise<void>) => { setError(''); start(async () => { try { await fn() } catch (e) { setError(e instanceof Error ? e.message : 'Not saved.') } }) }
  const accept = () => run(async () => {
    const into: SlipInto = r.mode === 'cash' ? { kind: 'cash' } : { kind: 'bank', bankAccountId: bank ?? 0 }
    if (into.kind === 'bank' && !into.bankAccountId) throw new Error('Add a bank in Master → Banks first.')
    const res = await acceptCollectionAction(r.paymentId, into, istToday())
    onDone({ status: 'active', slipNo: res.slipNo, countedOn: istToday() })
  })
  const refuse = () => run(async () => {
    if (!reason.trim()) throw new Error('Type the reason.')
    const res = await notHandedOverAction(r.paymentId, reason)
    setRefusing(false)
    onDone({ status: 'returned', reason, message: r.message ? { ...r.message, kind: 'correction', status: res.messageStatus, attempts: 0, error: '' } : null })
  })
  const resend = () => run(async () => {
    if (!r.message) return
    const res = await resendMessageAction(r.message.id)
    onDone({ message: { ...r.message, status: res.status, error: res.error, attempts: r.message.attempts + 1 } })
    if (res.status === 'failed') throw new Error(res.error)
  })

  return (
    <li className="rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold" data-no-translate>{r.partyName}</p>
          <p className="text-xs text-muted-foreground">
            {`${r.receiptNo} · ${timeText(r.createdAt)}${office ? ` · ${r.salesmanName}` : ''} · ${r.mode.toUpperCase()}`}
            {r.mode === 'cheque' && ` no. ${r.chequeNo}, ${r.chequeBank}${r.chequeDate ? `, ${dayText(r.chequeDate)}` : ''}`}
            {r.mode === 'upi' && r.reference && ` ref ${r.reference}`}
          </p>
          {istDayOf(Date.parse(r.createdAt)) > r.receivedOn && (
            <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">{`Sent late from the phone: taken ${dayText(r.receivedOn)}, arrived ${dayText(istDayOf(Date.parse(r.createdAt)))}`}</p>
          )}
          {r.note && <p className="text-xs text-muted-foreground">{r.note}</p>}
          {r.status === 'returned' && r.reason && <p className="text-xs text-red-600 dark:text-red-400">{`Reason: ${r.reason}`}</p>}
          {r.status === 'active' && r.slipNo && <p className="text-xs text-muted-foreground">{`On slip ${r.slipNo}${r.countedOn ? `, ${dayText(r.countedOn)}` : ''}`}</p>}
        </div>
        <div className="text-right">
          <p className="text-lg font-bold tabular-nums">{formatRs(r.amountPaise)}</p>
          <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${st.cls}`}>{st.label}</span>
        </div>
      </div>
      {r.message && msg && (
        <p className="mt-1 text-xs">
          <span className="text-muted-foreground">{r.message.kind === 'correction' ? 'Correction: ' : 'Receipt: '}</span>
          <span className={msg.cls}>{msg.label}</span>
          {r.message.testInbox && <span className="text-muted-foreground"> (shop inbox)</span>}
          {r.message.status === 'failed' && r.message.error && <span className="block text-red-600 dark:text-red-400">{r.message.error}</span>}
        </p>
      )}

      {office && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {r.status === 'pending' && !refusing && (
            <>
              {r.mode !== 'cash' && (
                <select aria-label="Into bank" value={bank ?? ''} onChange={(e) => setBank(Number(e.target.value) || null)} className={inputCls}>
                  {banks.length === 0 && <option value="">No banks</option>}
                  {banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              )}
              <button type="button" onClick={accept} disabled={busy} className="h-10 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                {busy ? 'Saving…' : r.mode === 'cash' ? 'Accept cash' : 'Accept into bank'}
              </button>
              <button type="button" onClick={() => setRefusing(true)} disabled={busy} className="h-10 rounded-xl border border-red-300 px-3 text-sm font-semibold text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/30">
                Not handed over
              </button>
            </>
          )}
          {refusing && (
            <>
              <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Reason (the shopkeeper is told)" className={`${inputCls} min-w-0 flex-1`} />
              <button type="button" onClick={refuse} disabled={busy} className="h-10 rounded-xl bg-red-600 px-3 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Confirm'}</button>
              <button type="button" onClick={() => setRefusing(false)} className="h-10 rounded-xl border border-border px-3 text-sm">Cancel</button>
            </>
          )}
          {r.message && (r.message.status === 'failed' || r.message.status === 'queued') && (
            <button type="button" onClick={resend} disabled={busy} className="h-10 rounded-xl border border-border px-3 text-sm font-semibold hover:bg-muted disabled:opacity-50">Resend</button>
          )}
        </div>
      )}
      {error && <p role="alert" className="mt-1 text-sm text-red-600 dark:text-red-400">{error}</p>}
    </li>
  )
}
