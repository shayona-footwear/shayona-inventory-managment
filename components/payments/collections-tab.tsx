'use client'

// Payments → Collections: salesmen's day sheets (owner, 6 Dec 2026; migrations 0031, 0033).
// A day = cash / UPI / cheque collected − expenses + other firms' money = what to deposit in the bank.
// Nothing is accepted here: the bank statement counts it (Payments → Bank statement — a UPI / cheque
// line links its collection, a cash-deposit line counts the salesman's day). Here the salesman adds
// collections, expenses and other firms' money; the office sees every salesman's days (or every day
// still to deposit), opens one, and can mark a collection "Not handed over" or resend a receipt.
// Reads: GET /api/payments?view=daysheets (1 query) and ?view=day for an opened day (2 queries).

import { Fragment, useCallback, useEffect, useRef, useState, useTransition } from 'react'
import { notHandedOverAction, removeDayEntryAction, resendMessageAction, resendWhatsAppAction } from '@/app/actions/collections'
import { formatRs } from '@/lib/billing/bill-amounts'
import { onOutboxChange, readOutbox, removeItem, type OutboxItem } from '@/lib/outbox'
import { flushOutbox } from '@/lib/outbox-send'
import type { CollectionRow, MessageStatus } from '@/lib/payments/collections'
import type { DayEntry, DayEntryKind, DaySheet } from '@/lib/payments/day-sheets'
import { DayEntrySheet } from './day-entry'
import { MobileBox, useMobileBox } from '@/components/whatsapp-text-dialog'
import { dayText, istToday } from './print'

const inputCls = 'h-10 rounded-xl border border-border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring'
const MSG: Record<MessageStatus, { label: string; cls: string }> = {
  queued: { label: 'Sending', cls: 'text-muted-foreground' },
  sent: { label: 'Sent', cls: 'text-emerald-700 dark:text-emerald-400' },
  failed: { label: 'Not sent', cls: 'text-red-600 dark:text-red-400' },
  no_address: { label: 'No email', cls: 'text-amber-700 dark:text-amber-400' },
}
const WA: Record<MessageStatus, { label: string; cls: string }> = {
  queued: { label: 'Waiting for the WhatsApp laptop', cls: 'text-muted-foreground' },
  sent: MSG.sent,
  failed: MSG.failed,
  no_address: { label: 'No mobile number', cls: 'text-amber-700 dark:text-amber-400' },
}
const timeText = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const istDayOf = (ms: number) => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10)
const daysAgo = (day: string) => Math.round((Date.parse(istToday()) - Date.parse(day)) / 86_400_000)

function statusOf(r: CollectionRow): { label: string; cls: string } {
  if (r.status === 'returned') return { label: 'Not handed over', cls: 'bg-red-500/15 text-red-700 dark:text-red-300' }
  if (r.status === 'active') return { label: `Counted${r.bankName ? ` · ${r.bankName}` : ''}${r.countedOn ? ` · ${dayText(r.countedOn)}` : ''}`, cls: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' }
  if (r.status === 'pending') return r.mode === 'cash'
    ? { label: 'To deposit', cls: 'bg-amber-500/15 text-amber-800 dark:text-amber-300' }
    : { label: 'Waiting for bank', cls: 'bg-amber-500/15 text-amber-800 dark:text-amber-300' }
  return { label: r.status, cls: 'bg-muted text-muted-foreground' }
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: 'no-store' })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error((j as { error?: string }).error || 'Could not load. Check the connection.')
  return j as T
}

export function CollectionsTab({ userId, office, version, onCollect, onChanged }: {
  /** Whose phone outbox to show (saved here, not sent yet). */
  userId: string
  /** The office (payments.record): every salesman's days; Not handed over / Resend. */
  office: boolean
  version: number
  /** Opens Collect (salesman / admin); undefined when the user cannot collect. */
  onCollect?: () => void
  onChanged: () => void
}) {
  const [day, setDay] = useState(istToday())
  const [open, setOpen] = useState(false)
  const [sheets, setSheets] = useState<DaySheet[] | null>(null)
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(false)
  const [entry, setEntry] = useState<DayEntryKind | null>(null)
  const [opened, setOpened] = useState<string | null>(null)
  const [reloadDay, setReloadDay] = useState(0)

  const load = useCallback(async () => {
    setLoading(true); setErr('')
    try {
      setSheets(await getJson<DaySheet[]>(`/api/payments?view=daysheets&${open ? 'open=1' : `date=${day}`}`))
      setReloadDay((n) => n + 1)
    } catch (e) {
      setErr(navigator.onLine === false ? 'No signal: showing only what is saved on this phone.' : e instanceof Error ? e.message : 'Could not load.')
    } finally { setLoading(false) }
  }, [day, open])
  useEffect(() => { void load() }, [load, version])

  // The phone's outbox: when something on it was sent, the day is loaded again (1 query).
  const [onPhone, setOnPhone] = useState<OutboxItem[]>([])
  const [sending, setSending] = useState(false)
  const phoneCount = useRef(0)
  useEffect(() => {
    const read = () => {
      const mine = readOutbox(userId).filter((x) => x.kind !== 'order')
      if (mine.length < phoneCount.current) void load()
      phoneCount.current = mine.length
      setOnPhone(mine)
    }
    read()
    return onOutboxChange(read)
  }, [userId, load])
  const sendNow = async () => { setSending(true); try { await flushOutbox(userId) } finally { setSending(false) } }
  const saved = () => { void load(); onChanged() }

  const mine = !office ? sheets?.[0] ?? null : null
  return (
    // Room at the bottom on phones for the fixed buttons.
    <div className={`space-y-3 ${onCollect ? 'pb-20 md:pb-0' : ''}`}>
      <DayBar day={day} onDay={setDay} open={open} loading={loading} onRefresh={() => void load()} />
      {office && (
        <div role="radiogroup" aria-label="Which days" className="grid grid-cols-2 gap-1 rounded-xl border border-border bg-muted/40 p-1 md:inline-grid md:w-auto">
          {[[false, 'This day'], [true, 'Not deposited yet']].map(([v, label]) => (
            <button key={String(v)} type="button" role="radio" aria-checked={open === v} onClick={() => { setOpen(v as boolean); setOpened(null) }}
              className={`h-9 rounded-lg px-3 text-sm font-semibold ${open === v ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground'}`}>{label as string}</button>
          ))}
        </div>
      )}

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

      {err && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{err}</p>}

      {!office ? (
        <>
          <SheetSummary s={mine} />
          <DayDetail key={`${day}-${reloadDay}`} day={day} salesmanId={null} office={false} onChanged={saved} />
        </>
      ) : (
        <OfficeSheets sheets={sheets} open={open} opened={opened} onOpen={(k) => setOpened((x) => (x === k ? null : k))} reloadDay={reloadDay} onChanged={saved} />
      )}

      {onCollect && <ActionBar onCollect={onCollect} onExpense={() => setEntry('expense')} onOther={() => setEntry('other_firm')} />}
      {entry && <DayEntrySheet userId={userId} kind={entry} onClose={() => setEntry(null)} onSaved={saved} />}
    </div>
  )
}

const shiftDay = (iso: string, n: number) => new Date(Date.parse(iso) + n * 86_400_000).toISOString().slice(0, 10)

/** ‹ Today, 7 Dec › — tap the middle to pick any day. */
function DayBar({ day, onDay, open, loading, onRefresh }: { day: string; onDay: (d: string) => void; open: boolean; loading: boolean; onRefresh: () => void }) {
  const today = istToday()
  const label = open ? 'Every day not deposited' : day === today ? `Today, ${dayText(day)}` : day === shiftDay(today, -1) ? `Yesterday, ${dayText(day)}` : dayText(day)
  const arrow = 'flex h-11 w-11 shrink-0 items-center justify-center text-xl font-bold disabled:opacity-30'
  return (
    <div className="flex items-center gap-2">
      <div className="flex min-w-0 flex-1 items-center rounded-xl border border-border bg-card md:max-w-sm">
        <button type="button" aria-label="Day before" disabled={open} onClick={() => onDay(shiftDay(day, -1))} className={arrow}>‹</button>
        <label className="relative flex h-11 min-w-0 flex-1 items-center justify-center">
          <span className="truncate text-sm font-semibold">{label}</span>
          <input type="date" aria-label="Choose the day" value={day} max={today} disabled={open}
            onClick={(e) => { try { e.currentTarget.showPicker?.() } catch { /* not supported: the field still opens */ } }}
            onChange={(e) => e.target.value && onDay(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
        </label>
        <button type="button" aria-label="Next day" disabled={open || day >= today} onClick={() => onDay(shiftDay(day, 1))} className={arrow}>›</button>
      </div>
      <button type="button" aria-label="Refresh" onClick={onRefresh} disabled={loading}
        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border text-lg hover:bg-muted ${loading ? 'animate-spin' : ''}`}>↻</button>
    </div>
  )
}

/** Collect / Expense / Other firm: fixed above the phone's menu bar, under the thumb; inline on computers. */
function ActionBar({ onCollect, onExpense, onOther }: { onCollect: () => void; onExpense: () => void; onOther: () => void }) {
  return (
    <div className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 border-t border-border bg-background/95 px-3 py-2 backdrop-blur md:static md:z-auto md:border-0 md:bg-transparent md:p-0 md:backdrop-blur-none">
      <div className="mx-auto grid max-w-md grid-cols-[1fr_auto_auto] gap-2 md:mx-0 md:flex md:max-w-none">
        <button type="button" data-primary onClick={onCollect} className="h-12 rounded-xl bg-primary px-5 text-base font-bold text-primary-foreground hover:bg-primary/90">+ Collect</button>
        <button type="button" onClick={onExpense} className="h-12 rounded-xl border border-border bg-card px-3 text-sm font-semibold hover:bg-muted">Expense</button>
        <button type="button" onClick={onOther} className="h-12 rounded-xl border border-border bg-card px-3 text-sm font-semibold hover:bg-muted">Other firm</button>
      </div>
    </div>
  )
}

/** A salesman's own day: what to deposit, and how it is made up. */
function SheetSummary({ s }: { s: DaySheet | null }) {
  const v = s ?? { cashPaise: 0, upiPaise: 0, chequePaise: 0, expensesPaise: 0, otherPaise: 0, toDepositPaise: 0, deposits: [] as DaySheet['deposits'] }
  return (
    <div className={`rounded-2xl border p-4 ${v.toDepositPaise > 0 ? 'border-primary/50 bg-primary/5' : 'border-border bg-card'}`}>
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Deposit in bank</p>
      <p className="text-3xl font-bold tabular-nums">{formatRs(Math.max(0, v.toDepositPaise))}</p>
      <p className="mt-1 text-sm tabular-nums">
        {`Cash ${formatRs(v.cashPaise)}`}
        {v.expensesPaise > 0 && <span className="text-red-600 dark:text-red-400">{` − Expenses ${formatRs(v.expensesPaise)}`}</span>}
        {v.otherPaise > 0 && <span className="text-sky-700 dark:text-sky-300">{` + Other firm ${formatRs(v.otherPaise)}`}</span>}
      </p>
      {v.toDepositPaise < 0 && <p className="text-xs text-amber-700 dark:text-amber-300">{`Expenses are ${formatRs(-v.toDepositPaise)} more than the cash collected.`}</p>}
      {(v.upiPaise > 0 || v.chequePaise > 0) && (
        <p className="mt-1 text-xs text-muted-foreground">{`UPI ${formatRs(v.upiPaise)} · Cheque ${formatRs(v.chequePaise)} — these reach the bank by themselves.`}</p>
      )}
      {v.deposits.map((d, i) => <p key={i} className="mt-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">{`✓ Deposited ${formatRs(d.amountPaise)} on ${dayText(d.date)} · ${d.bank}`}</p>)}
    </div>
  )
}

/** Computer (md and up) or phone: the office list is a table on one, cards on the other. */
function useWide(): boolean {
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const m = window.matchMedia('(min-width: 768px)')
    const on = () => setWide(m.matches)
    on()
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return wide
}

/** The office: one row (computer) or card (phone) per salesman's day; it opens the day. */
function OfficeSheets({ sheets, open, opened, onOpen, reloadDay, onChanged }: {
  sheets: DaySheet[] | null; open: boolean; opened: string | null; onOpen: (k: string) => void; reloadDay: number; onChanged: () => void
}) {
  const wide = useWide()
  if (!sheets) return <p className="text-sm text-muted-foreground">Loading…</p>
  if (!sheets.length) return <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{open ? 'Every salesman\'s day is deposited.' : 'No collections on this day.'}</p>
  const total = (k: keyof Pick<DaySheet, 'cashPaise' | 'upiPaise' | 'chequePaise' | 'expensesPaise' | 'otherPaise' | 'toDepositPaise'>) => sheets.reduce((t, s) => t + s[k], 0)
  const detail = (s: DaySheet, k: string) => <DayDetail key={`${k}-${reloadDay}`} day={s.day} salesmanId={s.salesmanId} office onChanged={onChanged} />

  if (!wide) {
    return (
      <div className="space-y-2">
        {sheets.length > 1 && <p className="px-1 text-sm">{`To deposit, all: `}<b className="tabular-nums">{formatRs(total('toDepositPaise'))}</b></p>}
        {sheets.map((s) => {
          const k = `${s.salesmanId}|${s.day}`, late = s.toDepositPaise > 0 && daysAgo(s.day) >= 2, on = opened === k
          return (
            <div key={k} className={`rounded-xl border bg-card ${late ? 'border-red-400/60' : 'border-border'}`}>
              <button type="button" aria-expanded={on} onClick={() => onOpen(k)} className="w-full p-3 text-left">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold" data-no-translate>{s.salesmanName || '—'}</p>
                    <p className="text-xs text-muted-foreground">{dayText(s.day)}</p>
                  </div>
                  <div className="text-right">
                    <p className={`text-lg font-bold tabular-nums ${late ? 'text-red-600 dark:text-red-400' : ''}`}>{formatRs(s.toDepositPaise)}</p>
                    <p className="text-[11px] text-muted-foreground">{late ? `not deposited · ${daysAgo(s.day)} days` : s.toDepositPaise > 0 ? 'to deposit' : 'deposited'}</p>
                  </div>
                </div>
                <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                  {`Cash ${formatRs(s.cashPaise)} · UPI ${formatRs(s.upiPaise)} · Cheque ${formatRs(s.chequePaise)}`}
                  {s.expensesPaise > 0 && ` · Exp ${formatRs(s.expensesPaise)}`}{s.otherPaise > 0 && ` · Other ${formatRs(s.otherPaise)}`}
                </p>
                {s.deposits.length > 0 && <p className="text-xs text-emerald-700 dark:text-emerald-300">{s.deposits.map((d) => `✓ ${formatRs(d.amountPaise)} ${dayText(d.date)} ${d.bank}`).join(' · ')}</p>}
              </button>
              {on && <div className="border-t border-border p-3">{detail(s, k)}</div>}
            </div>
          )
        })}
      </div>
    )
  }
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-card">
      <table className="w-full min-w-[860px] text-sm">
        <thead className="border-b border-border bg-muted/30 text-[11px] uppercase tracking-wide text-muted-foreground">
          <tr><th className="px-3 py-2 text-left">Salesman</th><th className="px-2 py-2 text-left">Day</th><th className="px-2 py-2 text-right">Cash</th><th className="px-2 py-2 text-right">UPI</th>
            <th className="px-2 py-2 text-right">Cheque</th><th className="px-2 py-2 text-right">Expenses</th><th className="px-2 py-2 text-right">Other firm</th>
            <th className="px-2 py-2 text-right">To deposit</th><th className="px-3 py-2 text-left">Deposited</th></tr>
        </thead>
        <tbody className="divide-y divide-border">
          {sheets.map((s) => {
            const k = `${s.salesmanId}|${s.day}`, late = s.toDepositPaise > 0 && daysAgo(s.day) >= 2
            return (
              <Fragment key={k}>
                <tr data-list-row className={`cursor-pointer tabular-nums hover:bg-muted/30 ${late ? 'bg-red-500/5' : ''}`} onClick={() => onOpen(k)}>
                  <td className="px-3 py-2 font-medium"><button type="button" data-row-open aria-expanded={opened === k} className="text-left hover:underline" data-no-translate>{s.salesmanName || '—'}</button></td>
                  <td className="px-2 py-2 text-xs">{dayText(s.day)}</td>
                  <td className="px-2 py-2 text-right">{formatRs(s.cashPaise)}</td><td className="px-2 py-2 text-right">{formatRs(s.upiPaise)}</td>
                  <td className="px-2 py-2 text-right">{formatRs(s.chequePaise)}</td><td className="px-2 py-2 text-right">{formatRs(s.expensesPaise)}</td>
                  <td className="px-2 py-2 text-right">{formatRs(s.otherPaise)}</td>
                  <td className={`px-2 py-2 text-right font-semibold ${late ? 'text-red-600 dark:text-red-400' : ''}`}>{formatRs(s.toDepositPaise)}
                    {late && <span className="block text-[11px] font-normal">{`not deposited · ${daysAgo(s.day)} days`}</span>}</td>
                  <td className="px-3 py-2 text-xs">{s.deposits.length ? s.deposits.map((d) => `${formatRs(d.amountPaise)} ${dayText(d.date)} ${d.bank}`).join(', ') : '—'}</td>
                </tr>
                {opened === k && <tr><td colSpan={9} className="bg-muted/10 px-3 py-3">{detail(s, k)}</td></tr>}
              </Fragment>
            )
          })}
          {sheets.length > 1 && (
            <tr className="bg-muted/20 font-semibold tabular-nums">
              <td className="px-3 py-2" colSpan={2}>Total</td>
              <td className="px-2 py-2 text-right">{formatRs(total('cashPaise'))}</td><td className="px-2 py-2 text-right">{formatRs(total('upiPaise'))}</td>
              <td className="px-2 py-2 text-right">{formatRs(total('chequePaise'))}</td><td className="px-2 py-2 text-right">{formatRs(total('expensesPaise'))}</td>
              <td className="px-2 py-2 text-right">{formatRs(total('otherPaise'))}</td><td className="px-2 py-2 text-right">{formatRs(total('toDepositPaise'))}</td><td />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

/** One salesman's day: his collections, expenses and other firms' money (2 queries). */
function DayDetail({ day, salesmanId, office, onChanged }: { day: string; salesmanId: string | null; office: boolean; onChanged: () => void }) {
  const [data, setData] = useState<{ collections: CollectionRow[]; entries: DayEntry[] } | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    let live = true
    getJson<{ collections: CollectionRow[]; entries: DayEntry[] }>(`/api/payments?view=day&date=${day}${salesmanId ? `&salesman=${encodeURIComponent(salesmanId)}` : ''}`)
      .then((d) => { if (live) setData(d) })
      .catch((e) => { if (live) setErr(navigator.onLine === false ? '' : e instanceof Error ? e.message : 'Could not load.') })
    return () => { live = false }
  }, [day, salesmanId])
  const patch = (paymentId: number, p: Partial<CollectionRow>) =>
    setData((d) => (d ? { ...d, collections: d.collections.map((r) => (r.paymentId === paymentId ? { ...r, ...p } : r)) } : d))
  if (err) return <p role="alert" className="text-sm text-red-600 dark:text-red-400">{err}</p>
  if (!data) return <p className="text-sm text-muted-foreground">Loading…</p>
  return (
    <div className="space-y-3">
      {data.collections.some((r) => r.message?.testInbox || r.whatsapp?.testInbox) && (
        <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          Receipts go to the shop&apos;s own email inbox{data.collections.some((r) => r.whatsapp?.testInbox) ? ' and WhatsApp' : ''} for now, not to shopkeepers.
        </p>
      )}
      {data.collections.length === 0 && data.entries.length === 0 && (
        <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{`Nothing on ${dayText(day)}.`}</p>
      )}
      {data.collections.length > 0 && (
        <ul className="space-y-2" aria-label="Collections">
          {data.collections.map((r) => (
            <CollectionItem key={r.paymentId} r={r} office={office} onDone={(p) => { patch(r.paymentId, p); if (p.status) onChanged() }} />
          ))}
        </ul>
      )}
      {data.entries.length > 0 && (
        <div className="rounded-xl border border-border bg-card p-3">
          <p className="mb-1 text-sm font-semibold">Expenses and other firms&apos; money</p>
          <ul className="divide-y divide-border">
            {data.entries.map((e) => <EntryItem key={e.id} e={e} onRemoved={() => { setData((d) => (d ? { ...d, entries: d.entries.filter((x) => x.id !== e.id) } : d)); onChanged() }} />)}
          </ul>
        </div>
      )}
    </div>
  )
}

function EntryItem({ e, onRemoved }: { e: DayEntry; onRemoved: () => void }) {
  const [err, setErr] = useState('')
  const [busy, start] = useTransition()
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm">
      <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${e.kind === 'expense' ? 'bg-muted text-muted-foreground' : 'bg-sky-500/15 text-sky-800 dark:text-sky-300'}`}>{e.kind === 'expense' ? 'Expense' : 'Other firm'}</span>
      <span className="font-medium" data-no-translate>{e.label}</span>
      {e.note && <span className="text-xs text-muted-foreground">{e.note}</span>}
      <span className="flex-1" />
      <span className="font-semibold tabular-nums">{`${e.kind === 'expense' ? '− ' : '+ '}${formatRs(e.amountPaise)}`}</span>
      {e.deposited ? <span className="text-xs text-emerald-700 dark:text-emerald-300">deposited</span> : (
        <button type="button" disabled={busy} onClick={() => start(async () => { setErr(''); try { await removeDayEntryAction(e.id); onRemoved() } catch (x) { setErr(x instanceof Error ? x.message : 'Not removed.') } })}
          className="text-xs font-semibold text-red-700 underline disabled:opacity-50 dark:text-red-300">{busy ? 'Removing…' : 'Remove'}</button>
      )}
      {err && <span role="alert" className="basis-full text-xs text-red-600 dark:text-red-400">{err}</span>}
    </li>
  )
}

function CollectionItem({ r, office, onDone }: { r: CollectionRow; office: boolean; onDone: (patch: Partial<CollectionRow>) => void }) {
  const [refusing, setRefusing] = useState(false)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, start] = useTransition()
  const st = statusOf(r)
  const msg = r.message ? MSG[r.message.status] : null
  const wa = r.whatsapp ? WA[r.whatsapp.status] : null

  const run = (fn: () => Promise<void>) => { setError(''); start(async () => { try { await fn() } catch (e) { setError(e instanceof Error ? e.message : 'Not saved.') } }) }
  const refuse = () => run(async () => {
    if (!reason.trim()) throw new Error('Type the reason.')
    const res = await notHandedOverAction(r.paymentId, reason)
    setRefusing(false)
    onDone({
      status: 'returned', reason,
      message: r.message ? { ...r.message, kind: 'correction', status: res.messageStatus, attempts: 0, error: '' } : null,
      whatsapp: r.whatsapp && res.whatsappQueued ? { ...r.whatsapp, kind: 'correction', status: 'queued', attempts: 0, error: '' } : r.whatsapp,
    })
  })
  const resend = () => run(async () => {
    if (!r.message) return
    const res = await resendMessageAction(r.message.id)
    onDone({ message: { ...r.message, status: res.status, error: res.error, attempts: r.message.attempts + 1 } })
    if (res.status === 'failed') throw new Error(res.error)
  })
  // Resend WhatsApp: the number box, filled with the number it had, can be changed (owner, 15 Dec 2026).
  const [waBox, setWaBox] = useState(false)
  const box = useMobileBox(r.whatsapp?.toAddress ?? '')
  const resendWhatsApp = () => run(async () => {
    if (!r.whatsapp) return
    if (!box.mobile) throw new Error('Enter a 10-digit mobile number (starting 6, 7, 8 or 9).')
    const res = await resendWhatsAppAction(r.whatsapp.id, box.mobile)
    setWaBox(false)
    onDone({ whatsapp: { ...r.whatsapp, status: res.status, toAddress: res.toAddress || r.whatsapp.toAddress, error: '', attempts: 0 } })
  })
  const arrived = istDayOf(Date.parse(r.createdAt))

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
          {arrived > r.receivedOn && <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">{`Sent late from the phone: taken ${dayText(r.receivedOn)}, arrived ${dayText(arrived)}`}</p>}
          {r.note && <p className="text-xs text-muted-foreground">{r.note}</p>}
          {r.status === 'returned' && r.reason && <p className="text-xs text-red-600 dark:text-red-400">{`Reason: ${r.reason}`}</p>}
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
      {r.whatsapp && wa && (
        <p className="mt-0.5 text-xs">
          <span className="text-muted-foreground">{r.whatsapp.kind === 'correction' ? 'WhatsApp correction: ' : 'WhatsApp: '}</span>
          <span className={wa.cls}>{wa.label}</span>
          {r.whatsapp.testInbox && <span className="text-muted-foreground"> (shop&apos;s own WhatsApp)</span>}
          {r.whatsapp.status !== 'sent' && r.whatsapp.error && <span className="block text-red-600 dark:text-red-400">{r.whatsapp.error}</span>}
        </p>
      )}
      {office && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {r.status === 'pending' && !refusing && (
            <button type="button" onClick={() => setRefusing(true)} disabled={busy} className="h-9 rounded-xl border border-red-300 px-3 text-sm font-semibold text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/30">
              Not handed over
            </button>
          )}
          {refusing && (
            <>
              <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Reason (the shopkeeper is told)" className={`${inputCls} min-w-0 flex-1`} />
              <button type="button" onClick={refuse} disabled={busy} className="h-10 rounded-xl bg-red-600 px-3 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Confirm'}</button>
              <button type="button" onClick={() => setRefusing(false)} className="h-10 rounded-xl border border-border px-3 text-sm">Cancel</button>
            </>
          )}
          {(r.whatsapp?.status === 'failed' || r.whatsapp?.status === 'no_address') && !waBox && (
            <button type="button" onClick={() => setWaBox(true)} disabled={busy} className="h-9 rounded-xl border border-border px-3 text-sm font-semibold hover:bg-muted disabled:opacity-50">{r.whatsapp.status === 'no_address' ? 'Send WhatsApp' : 'Resend WhatsApp'}</button>
          )}
          {waBox && (
            <div className="w-full max-w-sm space-y-2">
              <MobileBox box={box} id={`col-wa-${r.paymentId}`} disabled={busy} savedNote="The number it was sent to. Change it to send somewhere else." />
              <div className="flex gap-2">
                <button type="button" onClick={resendWhatsApp} disabled={busy || !box.mobile} className="h-10 flex-1 rounded-xl bg-emerald-600 px-3 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Sending…' : 'Send'}</button>
                <button type="button" onClick={() => setWaBox(false)} className="h-10 rounded-xl border border-border px-3 text-sm">Cancel</button>
              </div>
            </div>
          )}
          {r.message && (r.message.status === 'failed' || r.message.status === 'queued') && (
            <button type="button" onClick={resend} disabled={busy} className="h-9 rounded-xl border border-border px-3 text-sm font-semibold hover:bg-muted disabled:opacity-50">Resend</button>
          )}
        </div>
      )}
      {error && <p role="alert" className="mt-1 text-sm text-red-600 dark:text-red-400">{error}</p>}
    </li>
  )
}
