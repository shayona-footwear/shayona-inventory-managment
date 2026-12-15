'use client'

// Reports → Old ERP check (owner, 15 Dec 2026): upload the old billing software's sales register (and
// ledger) PDFs; see which production bills must be entered or corrected there, step by step. One
// request (POST /api/old-erp-check); nothing is saved. lib/old-erp/compare.ts has the rules.

import { useRef, useState, type ReactNode } from 'react'
import { useShowMore } from '@/components/show-more'
import { dmy, type CheckResult, type Match, type StepKind } from '@/lib/old-erp/compare'
import { oldErpPrintHtml } from '@/lib/old-erp/print-html'
import type { OldErpCheckResponse } from '@/app/api/old-erp-check/route'
import { card, n, rs } from './shared'

const STEP_CLS: Record<StepKind | 'note', string> = {
  add: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200',
  remove: 'bg-red-100 text-red-900 dark:bg-red-900/40 dark:text-red-200',
  rate: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200',
  discount: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200',
  gst: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200',
  check: 'bg-sky-100 text-sky-900 dark:bg-sky-900/40 dark:text-sky-200',
  note: 'bg-muted text-foreground',
}
const total = (m: Match, side: 'prod' | 'old') => (m[side].some((b) => b.totalPaise == null) ? null : m[side].reduce((s, b) => s + (b.totalPaise ?? 0), 0))
const nos = (m: Match, side: 'prod' | 'old') => m[side].map((b) => b.no).join(' + ')

export function OldErpTab() {
  const input = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [data, setData] = useState<OldErpCheckResponse | null>(null)

  async function check() {
    if (!files.length || busy) return
    setBusy(true); setErr('')
    try {
      const fd = new FormData()
      for (const f of files) fd.append('files', f)
      const res = await fetch('/api/old-erp-check', { method: 'POST', body: fd, cache: 'no-store' })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error((j as { error?: string }).error || 'Could not check. Check the connection.')
      setData(j as OldErpCheckResponse)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not check.')
    } finally { setBusy(false) }
  }

  function download() {
    if (!data) return
    const bin = atob(data.xlsx), bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
    const a = document.createElement('a'); a.href = url; a.download = data.fileName; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  function printList() {
    if (!data) return
    const url = URL.createObjectURL(new Blob([oldErpPrintHtml(data.result)], { type: 'text/html' }))
    window.open(url, '_blank', 'noopener')
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  const r = data?.result
  return (
    <div className="space-y-4">
      <div className={`${card} space-y-3 p-4`}>
        <div>
          <h2 className="text-base font-semibold">Check bills against the old software</h2>
          <p className="text-sm text-muted-foreground">
            Export two PDFs from the old software for the same dates and choose both:
            the <b>sales register</b> (“Sales:- Bill Party+Deliverywise @Cost Rate Detail” — has every item’s rate; needed) and
            the <b>ledger</b> (“Ledger Account” — adds totals, discount, GST and returns). Nothing is saved.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input ref={input} type="file" accept="application/pdf,.pdf" multiple className="sr-only" id="old-erp-files"
            onChange={(e) => { setFiles([...(e.target.files ?? [])].slice(0, 2)); setData(null); setErr('') }} />
          <label htmlFor="old-erp-files" className="inline-flex h-10 cursor-pointer items-center rounded-lg border border-border bg-card px-4 text-sm font-semibold hover:bg-muted">
            {files.length ? 'Choose other files' : 'Choose PDFs'}
          </label>
          <button type="button" onClick={check} disabled={!files.length || busy}
            className="h-10 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
            {busy ? 'Checking…' : 'Check'}
          </button>
          {files.length > 0 && <span className="text-sm text-muted-foreground">{files.map((f) => f.name).join(' · ')}</span>}
        </div>
        {busy && <p className="text-sm text-muted-foreground" aria-live="polite">Reading the PDFs and comparing every bill — about 10 seconds for a month.</p>}
        {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">{err}</p>}
      </div>

      {r && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-muted-foreground">
              {n(r.checked)} production bills, {dmy(r.period.from)} – {dmy(r.period.to)}
              {r.ledgerPeriod ? ` · ledger ${dmy(r.ledgerPeriod.from)} – ${dmy(r.ledgerPeriod.to)}` : ' · no ledger'}
            </p>
            <span className="flex-1" />
            <button type="button" onClick={printList} className="h-9 rounded-lg border border-border bg-card px-3 text-sm font-semibold hover:bg-muted">Print list / PDF</button>
            <button type="button" onClick={download} className="h-9 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground hover:bg-primary/90">Download Excel</button>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Tile label="Enter in old" value={r.enter.length} tone={r.enter.length ? 'red' : 'ok'} />
            <Tile label="Correct in old" value={r.correct.length} tone={r.correct.length ? 'amber' : 'ok'} />
            <Tile label="Party or date differs" value={r.partyDate.length} tone={r.partyDate.length ? 'amber' : 'ok'} />
            <Tile label="Same (₹1 round off)" value={r.same.length} sub={`${r.same.filter((m) => m.status === 'roundoff').length} round off`} tone="ok" />
          </div>
          {r.warnings.map((w) => <p key={w} className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">{w}</p>)}

          <Section title={`Enter in the old software (${r.enter.length})`} empty="Every production bill is in the old software.">
            {r.enter.map((e) => (
              <div key={e.bill.id} className={`${card} p-3`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="font-semibold">Bill {e.bill.billNo} · {e.bill.party}{e.bill.walkIn ? ' (walk-in)' : ''}</div>
                  <div className="text-sm text-muted-foreground">{dmy(e.bill.billDate)} · {e.pairs} pairs · <b className="text-foreground">{rs(e.bill.totalPaise)}</b></div>
                </div>
                {e.note && <p className="mt-1 text-sm text-amber-800 dark:text-amber-300">{e.note}</p>}
                <p className="mt-1 text-sm text-muted-foreground">{e.lines.map((l) => `${l.art} ${l.qty} × ₹${l.rate}`).join(' · ')}</p>
              </div>
            ))}
          </Section>

          <Section title={`Correct in the old software (${r.correct.length})`} empty="No old bill needs a correction.">
            {r.correct.map((m) => <MatchCard key={nos(m, 'prod') + nos(m, 'old')} m={m} />)}
          </Section>

          <Section title={`Party or date differs (${r.partyDate.length})`} empty="None.">
            {r.partyDate.map((m) => <MatchCard key={nos(m, 'prod') + nos(m, 'old')} m={m} />)}
          </Section>

          <Fold title={`Same in both (${r.same.length})`}><SameList list={r.same} /></Fold>
          <Fold title={`Old bills with no production bill (${r.oldOnly.length})`}><OldOnlyList r={r} /></Fold>
          {r.returns.length > 0 && (
            <Fold title={`Returns in the old software (${r.returns.length})`}>
              <ul className="divide-y divide-border text-sm">
                {r.returns.map((x) => <li key={x.no} className="py-2">Return {x.no} · {dmy(x.date)} · {x.party} · {x.pairs} pairs · <b>{rs(x.amountPaise)}</b><div className="text-muted-foreground">{x.items}</div></li>)}
              </ul>
            </Fold>
          )}
        </>
      )}
    </div>
  )
}

function Tile({ label, value, sub, tone }: { label: string; value: number; sub?: string; tone: 'ok' | 'amber' | 'red' }) {
  const cls = tone === 'red' ? 'text-red-700 dark:text-red-400' : tone === 'amber' ? 'text-amber-700 dark:text-amber-400' : 'text-emerald-700 dark:text-emerald-400'
  return (
    <div className={`${card} p-3`}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-2xl font-bold ${cls}`}>{n(value)}</div>
      {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
    </div>
  )
}

function Section({ title, empty, children }: { title: string; empty: string; children: ReactNode[] }) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children.length ? children : <p className="text-sm text-muted-foreground">{empty}</p>}
    </section>
  )
}

function Fold({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className={`${card} p-3`}>
      <summary className="cursor-pointer text-sm font-semibold">{title}</summary>
      <div className="mt-2">{children}</div>
    </details>
  )
}

function MatchCard({ m }: { m: Match }) {
  const pt = total(m, 'prod'), ot = total(m, 'old')
  return (
    <div className={`${card} p-3`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="font-semibold">Bill {nos(m, 'prod')} → old {nos(m, 'old')} · {m.prod[0].party}</div>
        <div className="text-sm text-muted-foreground">
          {m.prod.map((b) => dmy(b.date)).join(' + ')}
          {pt != null && ot != null ? <> · old {rs(ot)} → should be <b className="text-foreground">{rs(pt)}</b></> : pt != null ? <> · {rs(pt)}</> : null}
        </div>
      </div>
      <ul className="mt-2 space-y-1">
        {m.steps.map((s, i) => <li key={i} className={`rounded-md px-2 py-1 text-sm ${STEP_CLS[s.kind]}`}>{s.text}</li>)}
        {m.notes.map((t) => <li key={t} className={`rounded-md px-2 py-1 text-sm ${STEP_CLS.note}`}>{t}</li>)}
      </ul>
    </div>
  )
}

function SameList({ list }: { list: Match[] }) {
  const { visible, more } = useShowMore(list, 100)
  return (
    <>
      <ul className="divide-y divide-border text-sm">
        {visible.map((m) => (
          <li key={nos(m, 'prod') + nos(m, 'old')} className="flex flex-wrap justify-between gap-2 py-1.5">
            <span>Bill {nos(m, 'prod')} → old {nos(m, 'old')} · {m.prod[0].party}</span>
            <span className="text-muted-foreground">{m.status === 'roundoff' && m.diffPaise != null ? `round off ${m.diffPaise > 0 ? '+' : ''}${rs(m.diffPaise)}` : 'exact'}</span>
          </li>
        ))}
      </ul>
      {more}
    </>
  )
}

function OldOnlyList({ r }: { r: CheckResult }) {
  const { visible, more } = useShowMore(r.oldOnly, 100)
  return (
    <>
      <ul className="divide-y divide-border text-sm">
        {visible.map((o) => (
          <li key={o.ref.no} className="py-1.5">
            Old {o.ref.no} · {dmy(o.ref.date)} · {o.ref.party} · {o.ref.pairs} pairs{o.ref.totalPaise != null ? <> · <b>{rs(o.ref.totalPaise)}</b></> : null}
            <div className="text-muted-foreground">{o.items}</div>
          </li>
        ))}
      </ul>
      {more}
    </>
  )
}
