'use client'

// Master → Settings (admin; owner 10 Dec 2026): WhatsApp on the sender laptop (status, Link again with
// its QR shown here), where receipts go (test or parties), WhatsApp sending hours and daily limit,
// and the Gmail that sends bills and wakes the WhatsApp laptop. lib/settings/messages.ts.
// Reads: 1 query on open; while a link is under way, 1 query every 5 s for at most 3 minutes.

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import QRCode from 'qrcode'
import { getMessagesPage, linkWhatsAppAction, saveMessagesSettingsAction } from '@/app/actions/settings'
import type { MessageSettings, MessagesPage } from '@/lib/settings/messages'
import { BillEmailSettings } from '@/components/master/bill-email-settings'
import { AccountsEmailSettings } from '@/components/master/accounts-email-settings'
import { askConfirm } from '@/components/confirm-dialog'

const inputCls = 'rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring'
const OFFLINE = 'Could not reach the server. Check the connection, refresh the page and try again.'
const POLL_MS = 5_000
const POLL_FOR_MS = 3 * 60_000
/** The laptop normally answers a Link again within seconds (the wake email); after this, say so. */
const NO_ANSWER_MS = 60_000

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '')
const phoneText = (digits: string) => (digits.startsWith('91') && digits.length === 12 ? `+91 ${digits.slice(2, 7)} ${digits.slice(7)}` : digits ? `+${digits}` : '')
const hourText = (h: number) => `${String(h).padStart(2, '0')}:00`

export function SettingsTab() {
  const [page, setPage] = useState<MessagesPage | null>(null)
  const [err, setErr] = useState('')
  const load = useCallback(() => getMessagesPage().then((p) => { setPage(p); setErr('') }).catch(() => setErr(OFFLINE)), [])
  useEffect(() => { load() }, [load])

  if (err && !page) return <p role="alert" className="text-sm text-red-600 dark:text-red-400">{err}</p>
  if (!page) return <p className="text-sm text-muted-foreground">Loading…</p>
  return (
    <div className="grid max-w-5xl gap-4 lg:grid-cols-2">
      <div className="space-y-4">
        <WhatsAppCard page={page} reload={load} />
        <MessagesForm page={page} onSaved={(settings) => setPage({ ...page, settings })} />
      </div>
      <div className="space-y-4">
        <BillEmailSettings />
        <p className="px-1 text-xs text-muted-foreground">
          The WhatsApp laptop watches this Gmail for new receipts. After a change it moves to the new Gmail by itself within a minute.
        </p>
        <AccountsEmailSettings />
      </div>
    </div>
  )
}

function WhatsAppCard({ page, reload }: { page: MessagesPage; reload: () => Promise<void> }) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, start] = useTransition()
  const [qrImg, setQrImg] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const pollUntil = useRef(0)
  const st = page.status

  // A link asked for but not yet answered by the laptop, or a QR on show: keep asking (5 s, ≤ 3 min).
  // Answered = the PC reported this request, or anything at all after it (e.g. it was off, then linked by its own QR).
  const awaitingPc = Boolean(page.linkRequestedAt && (!st || (st.linkRequestedAt !== page.linkRequestedAt && (!st.at || st.at < page.linkRequestedAt))))
  const linking = st?.state === 'linking'
  const live = awaitingPc || linking
  useEffect(() => {
    if (!live) return
    if (!pollUntil.current) pollUntil.current = Date.now() + POLL_FOR_MS
    const t = setInterval(() => {
      setNow(Date.now())
      if (Date.now() > pollUntil.current) { clearInterval(t); return }
      reload()
    }, POLL_MS)
    return () => clearInterval(t)
  }, [live, reload])
  useEffect(() => { if (!live) pollUntil.current = 0 }, [live])

  useEffect(() => {
    if (!linking || !st?.qr) { setQrImg(''); return }
    QRCode.toDataURL(st.qr, { width: 280, margin: 1 }).then(setQrImg).catch(() => setQrImg(''))
  }, [linking, st?.qr])

  const linkAgain = async () => {
    const connected = st?.state === 'connected'
    if (connected && !(await askConfirm({
      message: `WhatsApp is linked to ${phoneText(st.phone)}. The WhatsApp laptop will log it out and show a new QR here to scan. Receipts wait until it is linked again.`,
      confirmLabel: 'Log out and link again', destructive: true,
    }))) return
    start(async () => {
      setMsg(null)
      try {
        const r = await linkWhatsAppAction()
        if (!r.ok) { setMsg({ ok: false, text: r.error }); return }
        pollUntil.current = Date.now() + POLL_FOR_MS
        setNow(Date.now())
        await reload()
      } catch { setMsg({ ok: false, text: OFFLINE }) }
    })
  }

  const noAnswer = awaitingPc && now - Date.parse(page.linkRequestedAt) > NO_ANSWER_MS
  const stale = page.waiting > 0 && page.oldestWaiting && now - Date.parse(page.oldestWaiting) > 30 * 60_000
  const badge = !page.whatsappOn ? { label: 'Off', cls: 'bg-muted text-muted-foreground' }
    : st?.state === 'connected' ? { label: 'Linked', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' }
    : linking ? { label: 'Scan the QR', cls: 'bg-blue-500/15 text-blue-700 dark:text-blue-300' }
    : { label: 'Not linked', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' }

  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4" aria-labelledby="wa-h">
      <div className="flex items-center gap-2">
        <h3 id="wa-h" className="flex-1 text-sm font-semibold">WhatsApp (sender laptop)</h3>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}>{badge.label}</span>
      </div>
      {!page.whatsappOn ? (
        <p className="text-xs text-muted-foreground">WhatsApp receipts are not switched on for this site yet (the WhatsApp laptop&apos;s secret is not set).</p>
      ) : (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Number</dt>
            <dd className="font-medium tabular-nums">{st?.phone ? phoneText(st.phone) : '—'}</dd>
            <dt className="text-muted-foreground">Status</dt>
            <dd>
              {st?.state === 'connected' && `Linked${st.at ? ` since ${when(st.at)}` : ''}`}
              {linking && 'Waiting for the QR to be scanned'}
              {st?.state === 'logged_out' && 'Logged out — press Link again'}
              {st?.state === 'link_expired' && 'The QR was not scanned in time — press Link again'}
              {!st && 'The WhatsApp laptop has not reported yet'}
            </dd>
            <dt className="text-muted-foreground">Waiting</dt>
            <dd className={stale ? 'font-semibold text-amber-700 dark:text-amber-400' : ''}>
              {page.waiting === 0 ? 'Nothing waiting' : `${page.waiting} receipt${page.waiting === 1 ? '' : 's'} since ${when(page.oldestWaiting)}`}
              {stale && ' — is the WhatsApp laptop on and online?'}
            </dd>
            <dt className="text-muted-foreground">Last sent</dt>
            <dd>{page.lastSent ? when(page.lastSent) : '—'}</dd>
          </dl>

          {linking && (
            <div className="space-y-2 rounded-lg border border-blue-300 bg-blue-50 p-3 text-center dark:border-blue-800 dark:bg-blue-950/30">
              {qrImg ? <img src={qrImg} alt="WhatsApp link QR code" width={280} height={280} className="mx-auto rounded bg-white p-2" /> : <p className="text-sm">Loading the QR…</p>}
              <p className="text-xs text-blue-900 dark:text-blue-200">On the shop phone: WhatsApp → <b>Linked devices</b> → <b>Link a device</b>, then scan. The QR changes every ~20 seconds; this picture follows it.</p>
            </div>
          )}
          {awaitingPc && !noAnswer && <p role="status" className="text-xs text-muted-foreground">Asked the WhatsApp laptop… the QR appears here in a few seconds.</p>}
          {noAnswer && <p role="alert" className="rounded-lg bg-amber-500/15 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">The WhatsApp laptop has not answered. Check that it is switched on and online — it answers as soon as it is.</p>}

          <button type="button" onClick={linkAgain} disabled={busy || linking}
            className="w-full rounded-lg border border-border px-4 py-2.5 text-sm font-semibold hover:bg-muted disabled:opacity-50">
            {busy ? 'Asking the WhatsApp laptop…' : st?.state === 'connected' ? 'Link again (another phone or after a problem)' : 'Link WhatsApp'}
          </button>
        </>
      )}
      {msg && <p role="status" className={`rounded-lg px-3 py-2 text-xs ${msg.ok ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200' : 'bg-red-500/15 text-red-700 dark:text-red-300'}`}>{msg.text}</p>}
    </section>
  )
}

function MessagesForm({ page, onSaved }: { page: MessagesPage; onSaved: (s: MessageSettings) => void }) {
  const [s, setS] = useState<MessageSettings>(page.settings)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, start] = useTransition()
  const saved = page.settings
  const dirty = JSON.stringify(s) !== JSON.stringify(saved)
  const set = (p: Partial<MessageSettings>) => { setS((x) => ({ ...x, ...p })); setMsg(null) }

  const save = async () => {
    const goingLive = (s.emailToParties && !saved.emailToParties) || (s.whatsappToParties && !saved.whatsappToParties)
    if (goingLive && !(await askConfirm({
      message: 'From now on shopkeepers themselves get the receipts (not only the shop). Continue?',
      confirmLabel: 'Send to shopkeepers',
    }))) return
    start(async () => {
      setMsg(null)
      try {
        const r = await saveMessagesSettingsAction(s)
        if (!r.ok) { setMsg({ ok: false, text: r.error }); return }
        setS(r.settings); onSaved(r.settings)
        setMsg({ ok: true, text: 'Saved. The WhatsApp laptop uses the new hours and limit from its next message.' })
      } catch { setMsg({ ok: false, text: OFFLINE }) }
    })
  }

  const hours = Array.from({ length: 25 }, (_, h) => h)
  return (
    <section data-form className="space-y-4 rounded-xl border border-border bg-card p-4" aria-labelledby="rcpt-h">
      <h3 id="rcpt-h" className="text-sm font-semibold">Collection receipts</h3>

      <Choice label="Receipt emails go to" value={s.emailToParties} onChange={(v) => set({ emailToParties: v })}
        test="The shop's own Gmail (test)" live="The party's email" />
      <Choice label="WhatsApp receipts go to" value={s.whatsappToParties} onChange={(v) => set({ whatsappToParties: v })}
        test="The shop's own WhatsApp (test)" live="The party's mobile" />

      <fieldset className="space-y-1">
        <legend className="text-xs font-medium text-muted-foreground">WhatsApp sending hours (India time)</legend>
        <div className="flex items-center gap-2 text-sm">
          <select aria-label="From" value={s.sendFrom} onChange={(e) => set({ sendFrom: Number(e.target.value) })} className={inputCls}>
            {hours.slice(0, 24).map((h) => <option key={h} value={h}>{hourText(h)}</option>)}
          </select>
          <span>to</span>
          <select aria-label="Until" value={s.sendTo} onChange={(e) => set({ sendTo: Number(e.target.value) })} className={inputCls}>
            {hours.slice(1).map((h) => <option key={h} value={h}>{hourText(h)}</option>)}
          </select>
        </div>
        <p className="text-[11px] text-muted-foreground">Receipts saved outside these hours go at the start of the next day&apos;s hours.</p>
      </fieldset>

      <label className="block text-xs font-medium text-muted-foreground">Most WhatsApp messages a day
        <input type="number" inputMode="numeric" min={1} max={1000} value={s.dailyLimit} onChange={(e) => set({ dailyLimit: Number(e.target.value) })} className={`${inputCls} mt-1 block w-32`} />
        <span className="mt-1 block text-[11px] font-normal">Keeps the number from looking like a bulk sender (WhatsApp bans those). Extra receipts go the next day.</span>
      </label>

      {page.savedByName && <p className="text-[11px] text-muted-foreground">Last changed by {page.savedByName}{page.savedAt ? `, ${when(page.savedAt)}` : ''}</p>}
      <button data-primary type="button" onClick={save} disabled={busy || !dirty}
        className="w-full rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-50">
        {busy ? 'Saving…' : dirty ? 'Save' : 'Saved'}
      </button>
      {msg && <p role="status" className={`rounded-lg px-3 py-2 text-xs ${msg.ok ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200' : 'bg-red-500/15 text-red-700 dark:text-red-300'}`}>{msg.text}</p>}
    </section>
  )
}

function Choice({ label, value, onChange, test, live }: { label: string; value: boolean; onChange: (v: boolean) => void; test: string; live: string }) {
  const opt = (v: boolean, text: string) => (
    <button type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
      className={`flex-1 rounded-lg border px-3 py-2 text-left text-sm ${value === v ? 'border-primary bg-primary/10 font-semibold' : 'border-border hover:bg-muted'}`}>
      {text}
    </button>
  )
  return (
    <div role="radiogroup" aria-label={label} className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <div className="flex gap-2">{opt(false, test)}{opt(true, live)}</div>
    </div>
  )
}
