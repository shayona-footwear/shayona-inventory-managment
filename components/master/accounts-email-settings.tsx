'use client'

// Master → Settings → Accounts email (admin; owner, 15 Dec 2026): where the day's bills go for the old
// ERP's accounts (one PDF, Shayona + Sai + Cash), and whether they go by themselves every evening.
// Sent from the Bill email Gmail above. By hand: Biller → Receipts → Day to accounts.

import { useEffect, useState, useTransition } from 'react'
import { getAccountsMailSetup, saveAccountsMailSetup } from '@/app/actions/bill-email'
import type { AccountsMailSetting } from '@/lib/billing/accounts-mail'

const inputCls = 'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring'
const OFFLINE = 'Could not reach the server. Check the connection, refresh the page and try again.'
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })

export function AccountsEmailSettings() {
  const [s, setS] = useState<AccountsMailSetting | null>(null)
  const [to, setTo] = useState('')
  const [auto, setAuto] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, start] = useTransition()

  useEffect(() => {
    getAccountsMailSetup().then((x) => { setS(x); setTo(x.to.join(', ')); setAuto(x.auto) }).catch(() => setMsg({ ok: false, text: OFFLINE }))
  }, [])

  const changed = s ? to.trim() !== s.to.join(', ') || auto !== s.auto : false

  return (
    <section data-form className="space-y-3 rounded-xl border border-border bg-card p-4" aria-labelledby="acc-email-h">
      <div className="flex items-center gap-2">
        <h3 id="acc-email-h" className="flex-1 text-sm font-semibold">Accounts email (old ERP)</h3>
        {s && (
          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${s.auto ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-muted text-muted-foreground'}`}>
            {s.auto ? 'Every evening' : 'By hand only'}
          </span>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        The day&apos;s bills (Shayona, Sai and Cash) go here as <b>one PDF</b>, from the Bill email Gmail. By hand: Biller → Receipts → Day to accounts.
      </p>
      <label className="block text-xs font-medium text-muted-foreground">Accounts email
        <input value={to} onChange={(e) => setTo(e.target.value)} type="text" inputMode="email" autoComplete="off" placeholder="accounts@example.com (several: separate with commas)" className={`${inputCls} mt-1`} />
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} className="mt-0.5 h-4 w-4 accent-primary" />
        <span>Send automatically every evening (around 8:30–9:30 pm)
          <span className="block text-xs text-muted-foreground">Every bill made since the last evening email, plus bills edited or cancelled since. A bill made later goes the next evening.</span>
        </span>
      </label>
      {s?.last && (
        <p className="text-[11px] text-muted-foreground">
          {`Last email: ${when(s.last.at)}${s.last.auto ? ' (automatic)' : ` by ${s.last.byName}`} — `}
          {s.last.error ? <span className="text-red-700 dark:text-red-300">{`not sent: ${s.last.error}`}</span> : `${s.last.bills} bill${s.last.bills === 1 ? '' : 's'}${s.last.cancelled ? `, ${s.last.cancelled} cancelled` : ''}`}
        </p>
      )}
      <button data-primary type="button" disabled={busy || !changed}
        onClick={() => start(async () => {
          setMsg(null)
          try {
            const r = await saveAccountsMailSetup(to, auto)
            if (!r.ok) { setMsg({ ok: false, text: r.error }); return }
            setS(r.setting); setTo(r.setting.to.join(', ')); setAuto(r.setting.auto)
            setMsg({ ok: true, text: r.setting.auto ? 'Saved. Today\'s bills go this evening.' : 'Saved.' })
          } catch { setMsg({ ok: false, text: OFFLINE }) }
        })}
        className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-50">
        {busy ? 'Saving…' : 'Save accounts email'}
      </button>
      {msg && <p role="status" className={`rounded-lg px-3 py-2 text-xs ${msg.ok ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200' : 'bg-red-500/15 text-red-700 dark:text-red-300'}`}>{msg.text}</p>}
    </section>
  )
}
