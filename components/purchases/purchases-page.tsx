'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import { PageHeader } from '@/app/orders/_components/shared'
import { PageNav } from '@/components/page-nav'
import { useHashTab } from '@/lib/use-hash-tab'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DIVISIONS, describeOnlyFor, formatSizes } from '@/lib/catalog/assortments'
import { useQrScanner } from '@/components/scanner/use-qr-scanner'
import { useScanForwarder, useShortcut } from '@/lib/shortcuts'
import { useListKeys } from '@/lib/shortcuts/list'
import { useTabKeys } from '@/lib/shortcuts/tabs'
import { playAlreadyScanned, playScanOk } from '@/lib/scan-sound'
import { ManualCartonPanel } from './manual-carton-panel'
import { ConfirmCartonCard } from './confirm-carton-card'
import type { AssortmentAnswer } from '@/lib/purchases/assortment-entry'
import { FilterBar, FiltersButton, activeFilterCount, applyColumnFilters, type ColumnFilterDef, type FilterValues } from '@/components/column-filters'

const BILL_STATUS_LABEL: Record<string, string> = { expected: 'Expected', partial: 'Part received', received: 'Received', cancelled: 'Cancelled' }
const BILL_FILTERS: ColumnFilterDef<BillRow>[] = [
  { key: 'invoice', label: 'RV no.', kind: 'text', get: b => b.invoiceNo || b.refNo },
  { key: 'article', label: 'Article', kind: 'text', get: b => b.articles?.codes.join(' ') ?? '' },
  { key: 'ref', label: 'Ref no.', kind: 'text', get: b => b.refNo },
  { key: 'date', label: 'Bill date', kind: 'text', placeholder: 'e.g. 12 Nov', get: b => new Date(`${b.billDate}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) },
  { key: 'division', label: 'Division', kind: 'select', options: DIVISIONS, get: b => b.division },
  { key: 'status', label: 'Status', kind: 'select', options: Object.values(BILL_STATUS_LABEL), get: b => BILL_STATUS_LABEL[b.status] ?? b.status },
  { key: 'overdue', label: 'Overdue', kind: 'select', options: ['Yes', 'No'], get: b => (b.overdue ? 'Yes' : 'No') },
  { key: 'surat', label: 'In Surat', kind: 'select', options: ['Yes', 'No'], get: b => (inSurat(b) ? 'Yes' : 'No') },
  { key: 'transport', label: 'Transport', kind: 'select', options: ['Delivered', 'Out for delivery', 'In Surat', 'In transit', 'Booked', 'Not booked yet', 'Not with Safexpress', 'Not checked'], get: b => transportLabel(transportStatusOf(b.transport, b.billDate)) },
]
const EXPECTED_FILTERS: ColumnFilterDef<ExpectedStockRow>[] = [
  { key: 'name', label: 'Article', kind: 'text', get: r => r.articleName },
  { key: 'code', label: 'Article code', kind: 'text', get: r => r.articleCode },
  { key: 'colour', label: 'Colour code', kind: 'text', get: r => r.colourCode },
  { key: 'range', label: 'Sizes', kind: 'text', placeholder: 'e.g. 6-10', get: r => `${r.sizeFrom}-${r.sizeTo}` },
  { key: 'overdue', label: 'Overdue', kind: 'select', options: ['Yes', 'No'], get: r => (r.earliest < new Date().toISOString().slice(0, 10) ? 'Yes' : 'No') },
]
import {
  cancelBillAction, getBillDetail, getExpectedStock, getOpenBills, getPurchaseOverview, getReceipts, receiveCartonAction,
  setBillDivisionAction, setBillMailStartAction, setLineAssortmentAction, voidCartonAction,
  type MailStartState,
} from '@/app/actions/purchases'
import type { BillDetail, BillRow, ConfirmCarton, ExpectedStockRow, PurchaseSummary, ReceiptRow, ReceiveOutcome } from '@/lib/purchases/store'
import type { UploadFileResult } from '@/app/api/purchases/upload/route'
import type { MailCheckResult } from '@/lib/purchases/mail'
import type { BillTransport, TransportCheckResult } from '@/lib/purchases/safexpress'
import { DialogKeys } from '@/components/dialog-keys'
import { askConfirm } from '@/components/confirm-dialog'

interface Props {
  initialSummary: PurchaseSummary
  initialBills: BillRow[]
  canUpload: boolean
  mailboxReady: boolean
  mailStart: MailStartState
  canSetMailStart: boolean
  canReceive: boolean
  canManage: boolean
}

const num = new Intl.NumberFormat('en-IN')
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
const day = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
/** The number people use for a bill: the RV invoice number (owner, 4 Dec 2026); the reference only when there is none. */
const billNo = (b: { refNo: string; invoiceNo: string }) => b.invoiceNo || b.refNo
const when = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const inputCls = 'rounded-lg border border-border bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring'
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback)

function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

const STATUS: Record<string, { label: string; cls: string }> = {
  expected: { label: 'Expected', cls: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300' },
  partial: { label: 'Part received', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' },
  received: { label: 'Received', cls: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300' },
  cancelled: { label: 'Cancelled', cls: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400' },
}

/** Purchases: expected stock from supplier bills, receiving cartons against them. */
/** Sections (sidebar sub-items on computers, tab row on phones). */
const PURCHASE_TABS = ['bills', 'receive', 'expected', 'unexpected'] as const
const PURCHASE_LABEL: Record<string, string> = { bills: 'Bills', receive: 'Receive', expected: 'Expected stock', unexpected: 'Unexpected' }

export function PurchasesPage({ initialSummary, initialBills, canUpload, mailboxReady, mailStart: initialMailStart, canSetMailStart, canReceive, canManage }: Props) {
  const [mailStart, setMailStart] = useState(initialMailStart)
  const [summary, setSummary] = useState(initialSummary)
  const [bills, setBills] = useState(initialBills)
  const [tab, setTab] = useHashTab(PURCHASE_TABS, 'bills')
  useTabKeys(PURCHASE_TABS.map((t) => ({ value: t, label: PURCHASE_LABEL[t] })), setTab, { group: 'Purchases tabs' })
  const [openBill, setOpenBill] = useState<number | null>(null)
  const [billFilters, setBillFilters] = useState<FilterValues>({})
  // "Cartons in Surat" tile → Bills tab, only the open bills in Surat, list scrolled into view.
  const showInSurat = useCallback(() => {
    setTab('bills')
    setBillFilters({ surat: 'Yes' })
    requestAnimationFrame(() => document.getElementById('bills-list')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }, [setTab])

  const refresh = useCallback(() => {
    getPurchaseOverview().then((o) => { setSummary(o.summary); setBills(o.bills) }).catch(() => {})
  }, [])

  // Safexpress tracking: on "Check transport", and once on opening when nobody checked for 2 hours.
  const [transport, setTransport] = useState<TransportState>({ busy: false, error: '', info: '' })
  const checkTransport = useCallback(async () => {
    setTransport({ busy: true, error: '', info: '' })
    try {
      const res = await fetch('/api/purchases/transport', { method: 'POST' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Checking transport failed.')
      const r = body as TransportCheckResult
      const byId = new Map(r.bills.map((b) => [b.id, b.transport]))
      setBills((list) => list.map((b) => (byId.has(b.id) ? { ...b, transport: byId.get(b.id)! } : b)))
      setTransport({ busy: false, error: '', info: r.asked === 0 ? 'No open bill of the last 30 days is still on the way.' : `Asked Safexpress about ${r.asked} bill${r.asked === 1 ? '' : 's'}${r.failed ? ` — ${r.failed} did not answer, try again later` : ''}.` })
    } catch (e) { setTransport({ busy: false, error: errText(e, 'Checking transport failed.'), info: '' }) }
  }, [])
  const autoChecked = useRef(false)
  useEffect(() => {
    if (autoChecked.current) return
    autoChecked.current = true
    if (transportStale(initialBills)) void checkTransport()
  }, [initialBills, checkTransport])
  // Receiving updates the figures, at most every 2 s.
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refreshSoon = useCallback(() => {
    if (refreshTimer.current) return
    refreshTimer.current = setTimeout(() => { refreshTimer.current = null; refresh() }, 2000)
  }, [refresh])

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-7xl mx-auto px-4 py-6">
        <div className="flex items-center justify-between mb-2">
          <PageHeader title={`Purchases · ${PURCHASE_LABEL[tab] ?? ''}`} subtitle="Expected stock, carton receiving and verification" />
          <PageNav />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-3">
          <Tile label="Open bills" value={num.format(summary.openBills)} />
          <Tile label="Overdue" value={num.format(summary.overdueBills)} warn={summary.overdueBills > 0} hint="Not received 5 days after the bill date" />
          <Tile label="Cartons to arrive" value={num.format(summary.cartonsExpected)} />
          <Tile label="Pairs to arrive" value={num.format(summary.pairsExpected)} />
          <InSuratTile bills={bills} onClick={showInSurat} />
        </div>
        {(summary.unexpectedCartons > 0 || summary.cartonsCheckedOnly > 0) && (
          <div className="mb-4 space-y-1.5 text-xs">
            {summary.cartonsCheckedOnly > 0 && (
              <p className="rounded-lg px-3 py-2 bg-muted text-foreground">
                {summary.cartonsCheckedOnly} received carton{summary.cartonsCheckedOnly === 1 ? ' was' : 's were'} checked against the bill without adding stock (no carton assortment, or the article is not in the master). Their boxes add stock when scanned with the warehouse scanner.
              </p>
            )}
            {summary.unexpectedCartons > 0 && (
              <p className="rounded-lg px-3 py-2 bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-300">
                {summary.unexpectedCartons} carton{summary.unexpectedCartons === 1 ? '' : 's'} arrived that are not on any open bill — see the Unexpected tab.
              </p>
            )}
          </div>
        )}

        <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="w-full">
          <TabsList className="flex w-full mb-4 md:hidden">
            <TabsTrigger value="bills" className="text-xs sm:text-sm">Bills</TabsTrigger>
            <TabsTrigger value="receive" className="text-xs sm:text-sm">Receive</TabsTrigger>
            <TabsTrigger value="expected" className="text-xs sm:text-sm">Expected stock</TabsTrigger>
            <TabsTrigger value="unexpected" className="text-xs sm:text-sm">Unexpected ({summary.unexpectedCartons})</TabsTrigger>
          </TabsList>
          <TabsContent value="bills">
            <MailStartPanel state={mailStart} onChange={setMailStart} canSet={canSetMailStart} mailboxReady={mailboxReady} />
            <BillsTab bills={bills} canUpload={canUpload} mailReady={mailboxReady && mailStart.day != null} onOpen={setOpenBill} onUploaded={refresh} transport={transport} onCheckTransport={checkTransport} filters={billFilters} onFilters={setBillFilters} />
          </TabsContent>
          <TabsContent value="receive">
            {tab === 'receive' && (canReceive
              ? <ReceiveTab canManage={canManage} onReceived={refreshSoon} onOpenBill={setOpenBill} />
              : <p className="text-center py-10 text-sm text-muted-foreground">Receiving cartons needs the warehouse, supervisor or admin role.</p>)}
          </TabsContent>
          <TabsContent value="expected">
            {tab === 'expected' && <ExpectedTab />}
          </TabsContent>
          <TabsContent value="unexpected">
            {tab === 'unexpected' && <ReceiptsList unexpected canManage={canManage} onChanged={refresh} />}
          </TabsContent>
        </Tabs>
      </div>
      {openBill != null && <BillDialog billId={openBill} canManage={canManage} onClose={() => setOpenBill(null)} onChanged={refresh} />}
    </div>
  )
}

function Tile({ label, value, hint, warn, onClick }: { label: string; value: string; hint?: string; warn?: boolean; onClick?: () => void }) {
  const cls = `rounded-xl border bg-card p-3 sm:p-4 ${warn ? 'border-red-300 dark:border-red-800' : 'border-border'}`
  const body = (
    <>
      <p className="text-[11px] text-muted-foreground font-medium uppercase tracking-wide">{label}</p>
      <p className={`text-xl sm:text-2xl font-bold mt-1 tabular-nums ${warn ? 'text-red-600 dark:text-red-400' : 'text-foreground'}`}>{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground mt-0.5">{hint}</p>}
    </>
  )
  return onClick
    ? <button type="button" onClick={onClick} className={`${cls} w-full h-full text-left hover:bg-muted/40 active:bg-muted transition-colors`}>{body}</button>
    : <div className={cls}>{body}</div>
}

/** Open bill whose goods Safexpress says are in Surat (arrived at destination or out for delivery). */
function inSurat(b: BillRow): boolean {
  return (b.status === 'expected' || b.status === 'partial') && (b.transport.status === 'ARRIVED AT DESTINATION' || b.transport.status === 'OUT FOR DELIVERY')
}

/**
 * Cartons of open bills that Safexpress says are in Surat (arrived at destination or out for delivery),
 * less any already received. From the loaded bills list — no query; as fresh as the last "Check transport".
 */
function InSuratTile({ bills, onClick }: { bills: BillRow[]; onClick: () => void }) {
  let cartons = 0, count = 0, out = 0
  for (const b of bills) {
    if (!inSurat(b)) continue
    cartons += Math.max(0, b.totalCartons - b.receivedCartons)
    count++
    if (b.transport.status === 'OUT FOR DELIVERY') out++
  }
  const hint = count ? `${count} bill${count === 1 ? '' : 's'}${out ? ` · ${out} out for delivery` : ''} · Safexpress` : 'Safexpress, none yet'
  return <div className="col-span-2 sm:col-span-1"><Tile label="Cartons in Surat" value={num.format(cartons)} hint={count ? `${hint} · tap to see` : hint} onClick={count ? onClick : undefined} /></div>
}

function Progress({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 0
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 flex-1 rounded-full bg-muted overflow-hidden"><div className={`h-full ${pct >= 100 ? 'bg-green-600' : 'bg-foreground/70'}`} style={{ width: `${pct}%` }} /></div>
      <span className="text-[11px] tabular-nums text-muted-foreground whitespace-nowrap">{done}/{total} ctn</span>
    </div>
  )
}

// ── Reading bills from mail: on / off ─────────────────────────────────

function MailStartPanel({ state, onChange, canSet, mailboxReady }: { state: MailStartState; onChange: (s: MailStartState) => void; canSet: boolean; mailboxReady: boolean }) {
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)
  const [editing, setEditing] = useState(false)
  const [day, setDay] = useState(state.day ?? today)
  const [sure, setSure] = useState(false)
  const [error, setError] = useState('')
  const [busy, start] = useTransition()
  const on = state.day != null
  const save = (value: string | null) => start(async () => {
    setError('')
    try { onChange(await setBillMailStartAction(value)); setEditing(false); setSure(false) } catch (e) { setError(errText(e, 'Could not save.')) }
  })

  return (
    <div className={`mb-3 rounded-xl border px-3 py-2.5 text-xs ${on ? 'border-green-300 bg-green-50 text-green-950 dark:border-green-800 dark:bg-green-950/40 dark:text-green-100' : 'border-border bg-muted/40 text-foreground'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex-1 min-w-[200px]">
          <span className="font-semibold">Bills from mail: {on ? 'ON' : 'OFF'}</span>
          {on
            ? <> — bills mailed from <b>{state.day ? new Date(`${state.day}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : ''}</b> onwards are read with “Check mail”.{state.updatedByName ? ` Set by ${state.updatedByName}.` : ''}</>
            : <> — switch it on once the stocktake of the whole warehouse is complete. Until then, bills can still be uploaded as PDFs.</>}
        </p>
        {canSet && !editing && (
          <>
            <button onClick={() => { setEditing(true); setDay(state.day ?? today) }} className="rounded-lg border border-border bg-background px-2.5 py-1 font-medium hover:bg-muted">{on ? 'Change date' : 'Turn on…'}</button>
            {on && <button onClick={async () => { if (await askConfirm({ message: 'Stop reading bills from mail? Bills already imported stay.', confirmLabel: 'Stop', destructive: true })) save(null) }} disabled={busy} className="rounded-lg border border-border bg-background px-2.5 py-1 font-medium text-red-600 dark:text-red-400 hover:bg-muted">Turn off</button>}
          </>
        )}
      </div>
      {canSet && !mailboxReady && (
        <p className="mt-1.5 text-amber-700 dark:text-amber-400">The mailbox is not connected on the server yet (one-time setup in Vercel — see the guide “Bills from mail”).</p>
      )}
      {canSet && editing && (
        <div className="mt-2 space-y-2">
          <label className="flex items-center gap-2">Read bills mailed from
            <input type="date" value={day} max={today} onChange={(e) => setDay(e.target.value)} className={`${inputCls} py-1 text-xs`} />
          </label>
          {!on && (
            <label className="flex items-start gap-2">
              <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} className="mt-0.5 accent-foreground" />
              <span>The stocktake of the whole warehouse is complete. Bills from this date become expected stock.</span>
            </label>
          )}
          <div className="flex gap-2">
            <button onClick={() => save(day)} disabled={busy || !day || (!on && !sure)} className="rounded-lg bg-foreground text-background px-3 py-1.5 font-semibold disabled:opacity-50">{busy ? 'Saving…' : on ? 'Save date' : 'Turn on'}</button>
            <button onClick={() => { setEditing(false); setSure(false) }} disabled={busy} className="rounded-lg border border-border bg-background px-3 py-1.5 font-medium hover:bg-muted">Cancel</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="mt-1.5 text-red-600 dark:text-red-400">{error}</p>}
    </div>
  )
}

// ── Bills ──────────────────────────────────────────────────────────────

function BillsTab({ bills, canUpload, mailReady, onOpen, onUploaded, transport, onCheckTransport, filters, onFilters }: { bills: BillRow[]; canUpload: boolean; mailReady: boolean; onOpen: (id: number) => void; onUploaded: () => void; transport: TransportState; onCheckTransport: () => void; filters: FilterValues; onFilters: (v: FilterValues) => void }) {
  const [showAll, setShowAll] = useState(false)
  const [results, setResults] = useState<UploadFileResult[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const [shown, setShown] = useState(20)
  const [mailSince, setMailSince] = useState('')
  const [mail, setMail] = useState<MailCheckResult | null>(null)
  const filtering = activeFilterCount(filters) > 0
  const all = applyColumnFilters(showAll ? bills : bills.filter((b) => b.status === 'expected' || b.status === 'partial'), BILL_FILTERS, filters)
  const setBillFilters = (v: FilterValues) => { onFilters(v); setShown(20) }
  const list = all.slice(0, shown)
  const lastTransport = bills.reduce<string | null>((m, b) => (b.transport.checkedAt && (!m || b.transport.checkedAt > m) ? b.transport.checkedAt : m), null)
  // Keyboard: ↑↓ / j k bills, Enter opens, / filters; "Upload bill" in Ctrl K (lib/shortcuts).
  const listRef = useRef<HTMLDivElement>(null)
  useListKeys(listRef, { label: 'Bills list' })
  useShortcut([], () => fileRef.current?.click(), { label: 'Upload bill PDFs', group: 'Bills list', action: true, enabled: canUpload, within: listRef })

  async function upload(files: FileList | null) {
    if (!files?.length) return
    setBusy(true); setError(''); setResults(null)
    const fd = new FormData()
    for (const f of Array.from(files)) fd.append('files', f)
    try {
      const res = await fetch('/api/purchases/upload', { method: 'POST', body: fd })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? 'Upload failed.')
      setResults(body.results)
      onUploaded()
    } catch (e) { setError(errText(e, 'Upload failed.')) }
    finally { setBusy(false); if (fileRef.current) fileRef.current.value = '' }
  }

  async function checkMail() {
    setBusy(true); setError(''); setResults(null); setMail(null)
    try {
      const res = await fetch('/api/purchases/check-mail', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mailSince ? { since: mailSince } : {}) })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? 'Checking mail failed.')
      setMail(body)
      setResults(body.files)
      onUploaded()
    } catch (e) { setError(errText(e, 'Checking mail failed.')) }
    finally { setBusy(false) }
  }

  return (
    <div ref={listRef}>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        {canUpload && mailReady && (
          <>
            <button onClick={checkMail} disabled={busy} className="rounded-lg bg-foreground text-background px-3 py-2 text-xs font-semibold hover:opacity-90 disabled:opacity-50">
              {busy ? 'Working…' : 'Check mail'}
            </button>
            <label className="flex items-center gap-1 text-[11px] text-muted-foreground" title="Leave empty: new mails since the last check (first time: last 7 days)">
              from
              <input type="date" value={mailSince} onChange={(e) => setMailSince(e.target.value)} className={`${inputCls} py-1 text-xs`} />
            </label>
          </>
        )}
        {canUpload && (
          <>
            <input ref={fileRef} type="file" accept="application/pdf,.pdf" multiple className="hidden" onChange={(e) => upload(e.target.files)} />
            <button onClick={() => fileRef.current?.click()} disabled={busy} className="rounded-lg border border-border px-3 py-2 text-xs font-semibold hover:bg-muted disabled:opacity-50">
              {busy ? 'Reading bills…' : 'Upload bill PDFs'}
            </button>
          </>
        )}
        <button onClick={onCheckTransport} disabled={transport.busy} title="Ask Safexpress where the goods of every open bill are" className="rounded-lg border border-border px-3 py-2 text-xs font-semibold hover:bg-muted disabled:opacity-50">
          {transport.busy ? 'Asking Safexpress…' : 'Check transport'}
        </button>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground ml-auto">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} className="accent-foreground" />
          Show received and cancelled bills
        </label>
      </div>
      {error && <p role="alert" className="mb-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      {transport.error
        ? <p role="alert" className="mb-2 text-xs text-red-600 dark:text-red-400">{transport.error}</p>
        : (transport.info || lastTransport) && (
          <p className="mb-2 text-xs text-muted-foreground">{transport.info ? `${transport.info} ` : ''}{lastTransport ? `Transport last checked ${when.format(new Date(lastTransport))}.` : ''}</p>
        )}
      {mail && (
        <p className="mb-2 text-xs text-muted-foreground">
          Mail since {when.format(new Date(mail.since))}: {mail.found} bill mail{mail.found === 1 ? '' : 's'} found, {mail.alreadyDone} already imported, {mail.processed} read now
          {mail.remaining > 0 ? <span className="text-amber-700 dark:text-amber-400"> · {mail.remaining} more — press Check mail again</span> : null}.
        </p>
      )}
      {results && results.length > 0 && (
        <div className="mb-3 rounded-xl border border-border divide-y divide-border text-xs">
          {results.map((r) => (
            <div key={r.file} className="px-3 py-2">
              <span className="font-medium">{r.file}</span>{' — '}
              {r.status === 'saved' && <span className="text-green-700 dark:text-green-400">saved: bill {r.refNo}, {r.lines} lines, {r.cartons} cartons, {num.format(r.pairs ?? 0)} pairs{r.division ? `, ${r.division}` : ''}{r.lines && r.assortmentsFound !== r.lines ? ` · ${r.lines - (r.assortmentsFound ?? 0)} line(s) need a carton assortment` : ''}</span>}
              {r.status === 'duplicate' && <span className="text-muted-foreground">already uploaded (bill {r.refNo})</span>}
              {r.status === 'error' && <span className="text-red-600 dark:text-red-400">not saved: {r.errors?.join(' ')}</span>}
              {r.warnings?.length ? <span className="block text-amber-700 dark:text-amber-400">{r.warnings.join(' ')}</span> : null}
            </div>
          ))}
        </div>
      )}
      <div id="bills-list" className="scroll-mt-4" />
      {bills.length > 0 && (
        <>
          <FilterBar className="mb-3" defs={BILL_FILTERS} values={filters} onChange={setBillFilters} />
          <FiltersButton className="mb-3 sm:hidden" defs={BILL_FILTERS} values={filters} onChange={setBillFilters} />
        </>
      )}
      {list.length === 0 && (
        <p className="text-center py-10 text-sm text-muted-foreground">{filtering ? 'No bill matches.' : bills.length ? 'No open bills. Everything uploaded has been received.' : 'No bills yet. Upload the bill PDFs Relaxo sends by mail.'}</p>
      )}
      {list.length > 0 && <p className="mb-1.5 text-[11px] text-muted-foreground">{all.length} bill{all.length === 1 ? '' : 's'}</p>}
      <div className={`rounded-xl border border-border divide-y divide-border overflow-hidden ${list.length ? '' : 'hidden'}`}>
        {list.map((b) => (
          <button key={b.id} type="button" data-list-row onClick={() => onOpen(b.id)} className="w-full text-left px-3 sm:px-4 py-3 hover:bg-muted/40 flex flex-col sm:flex-row gap-2 sm:gap-3 sm:items-center">
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-foreground flex flex-wrap items-center gap-x-1.5 gap-y-1">
                <span>{billNo(b)}</span>
                <span className={`rounded-full px-1.5 py-px text-[10px] font-medium ${STATUS[b.status]?.cls ?? ''}`}>{STATUS[b.status]?.label ?? b.status}</span>
                {b.overdue && <span className="rounded-full px-1.5 py-px text-[10px] font-medium bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300">Overdue</span>}
              </p>
              {b.articles && b.articles.count > 0 && (
                <p className="mt-0.5 text-xs text-foreground/80 font-mono break-words">
                  {b.articles.codes.join(', ')}
                  {b.articles.count > b.articles.codes.length && <span className="font-sans text-muted-foreground"> +{b.articles.count - b.articles.codes.length} more</span>}
                </p>
              )}
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Bill {day(b.billDate)} · expected {day(b.expectedOn)} · {b.division || 'division?'}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {num.format(b.totalPairs)} pairs{b.grossAmount != null ? ` · ${inr.format(b.grossAmount)}` : ''}
                {b.pendingStock > 0 ? <span> · {b.pendingStock} carton(s) checked only — scan their boxes</span> : null}
              </p>
              <TransportLine t={b.transport} billDate={b.billDate} />
            </div>
            <div className="w-full sm:w-40 shrink-0"><Progress done={b.receivedCartons} total={b.totalCartons} /></div>
          </button>
        ))}
      </div>
      {all.length > list.length && (
        <button type="button" data-show-more onClick={() => setShown((n) => n + 20)} className="mt-3 w-full rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted">
          Show more ({all.length - list.length} left)
        </button>
      )}
    </div>
  )
}

// ── Safexpress transport ─────────────────────────────────────────────

interface TransportState { busy: boolean; error: string; info: string }

const TRANSPORT: Record<string, { label: string; cls: string }> = {
  'DELIVERED': { label: 'Delivered', cls: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300' },
  'OUT FOR DELIVERY': { label: 'Out for delivery', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' },
  'ARRIVED AT DESTINATION': { label: 'In Surat', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' },
  'IN-TRANSIT': { label: 'In transit', cls: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300' },
  'BOOKED': { label: 'Booked', cls: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300' },
  'NOT_FOUND': { label: 'Not booked yet', cls: 'bg-muted text-muted-foreground' },
  'NOT_WITH_SAFEX': { label: 'Not with Safexpress', cls: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
}
/** Safexpress books a Relaxo bill within a day of its bill date (all 39 bills of 4–30 Nov 2026). */
const NOT_WITH_SAFEX_DAYS = 3
/**
 * Status to show. Still unknown to Safexpress 3+ days after the bill date: probably sent with another
 * transporter (owner, 3 Dec 2026) — shown as "Not with Safexpress" so someone asks Relaxo.
 */
function transportStatusOf(t: BillTransport, billDate: string): string | null {
  if (t.status !== 'NOT_FOUND') return t.status
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)
  const days = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${billDate}T00:00:00Z`)) / 86_400_000
  return days >= NOT_WITH_SAFEX_DAYS ? 'NOT_WITH_SAFEX' : 'NOT_FOUND'
}
function transportLabel(status: string | null): string {
  if (!status) return 'Not checked'
  return TRANSPORT[status]?.label ?? status.charAt(0) + status.slice(1).toLowerCase()
}
const tTime = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
const tDay = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' })

/** True when an open bill of the last 30 days is on the way and nobody asked Safexpress for 2 hours. */
function transportStale(bills: BillRow[]): boolean {
  const since = new Date(Date.now() + 5.5 * 3600_000 - 30 * 86_400_000).toISOString().slice(0, 10)
  const onTheWay = bills.filter((b) => (b.status === 'expected' || b.status === 'partial') && /^RV\d{6,}$/.test(b.invoiceNo) && b.transport.status !== 'DELIVERED' && b.billDate >= since)
  if (!onTheWay.length) return false
  const last = onTheWay.reduce<number>((m, b) => Math.max(m, b.transport.checkedAt ? Date.parse(b.transport.checkedAt) : 0), 0)
  return Date.now() - last > 2 * 3600_000
}

/** "In transit · Arrived at AHMEDABAD · expected by 07 Dec" (detail: + waybill and when asked). */
function TransportLine({ t, billDate, detail }: { t: BillTransport; billDate: string; detail?: boolean }) {
  if (!t.status) return detail ? <p className="mt-1 text-[11px] text-muted-foreground">Transport: not checked yet — “Check transport” on the Bills list.</p> : null
  const status = transportStatusOf(t, billDate)!
  const s = TRANSPORT[status] ?? { label: transportLabel(status), cls: 'bg-muted text-muted-foreground' }
  // "Consignment Arrived at AHMEDABAD" → "Arrived at Ahmedabad" (place names come in capitals).
  const note = t.note?.replace(/^Consignment\s+/i, '').replace(/\s*:-\s*.*$/, '').replace(/\b[A-Z]{3,}\b/g, (w) => w[0] + w.slice(1).toLowerCase()).trim()
  const done = t.status === 'DELIVERED'
  // Latest event = the waybill being made ("Waybill Generated at Delhi South West", always 12:00 am):
  // said once, as "waybill made 04 Dec at Delhi South West" (owner, 4 Dec 2026).
  const madeAt = t.waybillOn && note ? /^waybill generated at\s+(.+)$/i.exec(note)?.[1] ?? null : null
  return (
    <p className="mt-1 text-[11px] text-muted-foreground flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <span className="font-medium text-foreground/80">Safexpress</span>
      <span className={`rounded-full px-1.5 py-px text-[10px] font-medium ${s.cls}`}>{s.label}</span>
      {t.at && !madeAt && <span>{done ? tDay.format(new Date(t.at)) : tTime.format(new Date(t.at))}</span>}
      {note && !madeAt && !done && t.status !== 'NOT_FOUND' && <span>· {note}</span>}
      {t.eta && !done && t.status !== 'NOT_FOUND' && <span>· expected by {day(t.eta)}</span>}
      {status === 'NOT_WITH_SAFEX' && <span>· ask Relaxo which transport it went with</span>}
      {(detail ? t.waybill || t.waybillOn : t.waybillOn) && (
        <span>· waybill{detail && t.waybill ? ` ${t.waybill}` : ''}{t.waybillOn ? ` made ${tDay.format(new Date(`${t.waybillOn}T12:00:00+05:30`))}` : ''}{madeAt ? ` at ${madeAt}` : ''}</span>
      )}
      {detail && t.checkedAt && <span>· asked {tTime.format(new Date(t.checkedAt))}</span>}
    </p>
  )
}

function BillDialog({ billId, canManage, onClose, onChanged }: { billId: number; canManage: boolean; onClose: () => void; onChanged: () => void }) {
  const [d, setD] = useState<BillDetail | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, start] = useTransition()
  const [voiding, setVoiding] = useState<number | null>(null)
  const [reason, setReason] = useState('')
  const [cancelling, setCancelling] = useState(false)

  const load = useCallback(() => {
    getBillDetail(billId).then((x) => { setD(x); if (!x) setError('Bill not found.') }).catch((e) => setError(errText(e, 'Could not load.')))
  }, [billId])
  useEffect(() => { load() }, [load])
  // Esc: <DialogKeys> (focus returns to the opener).

  const run = (f: () => Promise<string | void>) => start(async () => {
    setError(''); setNote('')
    try { const msg = await f(); if (msg) setNote(msg); load(); onChanged() } catch (e) { setError(errText(e, 'Failed.')) }
  })

  const b = d?.bill
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm sm:px-4" onClick={() => !busy && onClose()}>
      <DialogKeys onClose={() => !busy && onClose()} />
      <div role="dialog" aria-modal="true" aria-label={b ? `Bill ${billNo(b)}` : 'Bill'} className="w-full sm:max-w-3xl rounded-t-2xl sm:rounded-2xl border border-border bg-background shadow-2xl max-h-[92vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-border">
          {b ? (
            <div className="min-w-0">
              <p className="font-semibold text-foreground">Bill {billNo(b)} <span className={`ml-1 rounded-full px-1.5 py-px text-[10px] font-medium align-middle ${STATUS[b.status]?.cls ?? ''}`}>{STATUS[b.status]?.label}</span>{b.overdue && <span className="ml-1 rounded-full px-1.5 py-px text-[10px] font-medium align-middle bg-red-100 dark:bg-red-500/15 text-red-700 dark:text-red-300">Overdue</span>}</p>
              <p className="text-xs text-muted-foreground">
                {b.docType === 'proforma' ? 'Proforma' : 'Invoice'} · {day(b.billDate)} · expected {day(b.expectedOn)}{b.soNo ? ` · SO ${b.soNo}` : ''} · uploaded by {b.uploadedByName || '—'}{b.invoiceNo ? ` · ref ${b.refNo}` : ''}
              </p>
              <TransportLine t={b.transport} billDate={b.billDate} detail />
            </div>
          ) : <p className="text-sm text-muted-foreground">{error || 'Loading…'}</p>}
          <button onClick={onClose} disabled={busy} aria-label="Close" className="rounded-lg border border-border px-2 py-1 text-xs hover:bg-muted">✕</button>
        </div>

        {d && b && (
          <div className="overflow-y-auto p-5 space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="w-48"><Progress done={b.receivedCartons} total={b.totalCartons} /></div>
              <p className="text-xs text-muted-foreground">{num.format(b.receivedPairs)} of {num.format(b.totalPairs)} pairs received{b.grossAmount != null ? ` · ${inr.format(b.grossAmount)}` : ''}</p>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground ml-auto">Division
                <select value={b.division} disabled={!canManage || busy} onChange={(e) => run(async () => { await setBillDivisionAction(billId, e.target.value) })} className={`${inputCls} py-1 text-xs`}>
                  {!b.division && <option value="">—</option>}
                  {[...new Set([...DIVISIONS, b.division].filter(Boolean))].map((x) => <option key={x} value={x}>{x}</option>)}
                </select>
              </label>
            </div>
            {error && <p role="alert" className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 rounded-lg px-3 py-2">{error}</p>}
            {note && <p className="text-xs bg-muted rounded-lg px-3 py-2">{note}</p>}
            {b.pendingStock > 0 && (
              <p className="text-xs text-muted-foreground">{b.pendingStock} received carton(s) were checked against this bill without adding stock: scan their boxes with the warehouse scanner.</p>
            )}

            <div className="rounded-xl border border-border divide-y divide-border">
              {d.lines.map((l) => {
                const complete = l.receivedCartons >= l.cartons
                return (
                  <div key={l.id} className="px-3 py-2.5 text-sm">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="text-[11px] text-muted-foreground w-5">{l.lineNo}</span>
                      <span className="font-medium">{l.articleName ?? l.articleCode}</span>
                      <span className="text-muted-foreground font-mono text-xs">{l.articleCode} {l.colourCode} · {l.sizeFrom === l.sizeTo ? `size ${l.sizeTo}` : `${l.sizeFrom}–${l.sizeTo}`}{l.packLetter ? ` ${l.packLetter}` : ''}</span>
                      <span className="text-xs text-muted-foreground">{l.pairsPerCarton === 1 ? '· single pair boxes · MRP not on bill' : `· ${l.pairsPerCarton}/ctn · MRP ₹${l.mrp}`}</span>
                      <span className={`ml-auto text-xs tabular-nums font-semibold ${complete ? 'text-green-700 dark:text-green-400' : ''}`}>{l.receivedCartons}/{l.cartons} {l.pairsPerCarton === 1 ? 'boxes' : 'ctn'}</span>
                    </div>
                    <div className="pl-7 mt-1 text-[11px] text-muted-foreground space-y-0.5">
                      {!l.articleName && <p className="text-amber-700 dark:text-amber-400">Article not in the article master — cartons are checked against the bill; stock comes from scanning their boxes.</p>}
                      {l.pairsPerCarton === 1 ? (
                        <p>Scan each pair box on Receive (they come mixed in cartons){l.receivedCartons ? ` · ${l.postedCartons} of ${l.receivedCartons} received box(es) added stock` : ''}</p>
                      ) : l.sizeFrom === l.sizeTo ? (
                        <p>Single-size carton: {l.pairsPerCarton} pairs of size {l.sizeTo}{l.receivedCartons ? ` · ${l.postedCartons} of ${l.receivedCartons} received carton(s) added stock` : ''}</p>
                      ) : l.assortment ? (
                        <p>Proposed assortment: {l.assortment.segment} v{l.assortment.version} · <span className="font-mono">{formatSizes(l.assortment.sizes)}</span> (each carton is confirmed at receiving){l.receivedCartons ? ` · ${l.postedCartons} of ${l.receivedCartons} received carton(s) added stock` : ''}</p>
                      ) : l.options.length ? (
                        <p className="flex flex-wrap items-center gap-1.5">
                          <span className="text-amber-700 dark:text-amber-400">
                            {l.options.some((o) => o.covers)
                              ? 'Choose the carton assortment (or confirm it per carton at receiving):'
                              : `Only an assortment for other articles has ${l.pairsPerCarton} pairs · code ${l.sizeFrom}${l.sizeTo.padStart(2, '0')}. Use it for ${l.articleCode} too, or enter the pairs per size at receiving:`}
                          </span>
                          {l.options.map((o) => (
                            <button key={o.id} disabled={!canManage || busy}
                              onClick={async () => {
                                // "Only for" other articles: ask before using it for this article as well.
                                if (!o.covers && !await askConfirm({ confirmLabel: `Use for ${l.articleCode} too`, cancelLabel: 'Keep separate', message: `This assortment is only for ${describeOnlyFor(o.onlyFor)}.\n\nUse the same assortment for ${l.articleCode} too?\n\nOK = use it for ${l.articleCode} too · Cancel = keep it separate (enter the pairs per size when the carton arrives)` })) return
                                run(async () => { await setLineAssortmentAction(l.id, o.id, !o.covers); return !o.covers ? `Assortment now also used for ${l.articleCode}. It is proposed for each carton at receiving.` : 'Assortment saved. It is proposed for each carton at receiving.' })
                              }}
                              className={`rounded-md border px-1.5 py-0.5 hover:bg-muted disabled:opacity-60 ${o.id === l.suggestedId ? 'border-green-600' : o.covers ? 'border-border' : 'border-amber-400 border-dashed'}`}>
                              {o.segment}: <span className="font-mono">{formatSizes(o.sizes)}</span>
                              {o.id === l.suggestedId && <span className="ml-1 text-[10px] font-semibold text-green-700 dark:text-green-400">suggested</span>}
                              {o.onlyFor && <span className="ml-1 text-[10px] text-muted-foreground" data-no-translate>{`(only for ${describeOnlyFor(o.onlyFor)})`}</span>}
                            </button>
                          ))}
                        </p>
                      ) : (
                        <p className="text-amber-700 dark:text-amber-400">No carton assortment for {b.division || 'this division'} · {l.pairsPerCarton} pairs · code {l.sizeFrom}{l.sizeTo.padStart(2, '0')} — when a carton arrives, the receiver enters its pairs per size (saved to Master → Assortments).</p>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            <div>
              <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide mb-1.5">Cartons received ({d.receipts.length})</p>
              {d.receipts.length === 0 && <p className="text-sm text-muted-foreground">None yet.</p>}
              <ReceiptRows rows={d.receipts} canManage={canManage} busy={busy} voiding={voiding} setVoiding={setVoiding} reason={reason} setReason={setReason}
                onVoid={(id) => run(async () => { await voidCartonAction(id, reason); setVoiding(null); setReason('') })} />
            </div>

            {canManage && b.status !== 'cancelled' && d.receipts.length === 0 && (
              cancelling ? (
                <div className="flex gap-2">
                  <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why cancel this bill?" aria-label="Reason" className={`${inputCls} flex-1`} />
                  <button disabled={busy || reason.trim().length < 3} onClick={() => run(async () => { await cancelBillAction(billId, reason); setCancelling(false); setReason('') })}
                    className="rounded-lg bg-red-600 text-white px-3 text-xs font-semibold disabled:opacity-50">Cancel bill</button>
                </div>
              ) : (
                <button onClick={() => setCancelling(true)} className="text-xs text-red-600 dark:text-red-400 hover:underline">Cancel this bill (goods will not come)</button>
              )
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function ReceiptRows({ rows, canManage, busy, voiding, setVoiding, reason, setReason, onVoid }: {
  rows: ReceiptRow[]; canManage: boolean; busy: boolean; voiding: number | null; setVoiding: (id: number | null) => void
  reason: string; setReason: (s: string) => void; onVoid: (id: number) => void
}) {
  if (!rows.length) return null
  return (
    <div className="rounded-xl border border-border divide-y divide-border">
      {rows.map((r) => (
        <div key={r.id} className="px-3 py-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="w-[68px] shrink-0 text-muted-foreground tabular-nums">{when.format(new Date(r.at))}</span>
            <span className="font-mono flex-1 min-w-0 truncate">{r.articleCode} {r.colourCode} {r.sizeFrom}–{r.sizeTo}{r.packLetter ? ` ${r.packLetter}` : ''}{r.mrp != null ? ` · ₹${r.mrp}` : ''}</span>
            <span className="text-muted-foreground hidden sm:inline">{r.userName}</span>
            {r.match === 'matched'
              ? <span className={r.posted ? 'text-green-700 dark:text-green-400' : 'text-muted-foreground'}>{r.posted ? `+${r.postedPairs} in stock` : 'checked · scan boxes'}</span>
              : <span className="text-red-600 dark:text-red-400">unexpected</span>}
            {canManage && <button onClick={() => { setVoiding(voiding === r.id ? null : r.id); setReason('') }} className="rounded-md border border-border px-1.5 py-0.5 hover:bg-muted">Undo</button>}
          </div>
          {voiding === r.id && (
            <div className="flex gap-2 mt-1.5">
              <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why undo?" aria-label="Reason for undo" className={`${inputCls} flex-1 py-1.5 text-xs`} />
              <button onClick={() => onVoid(r.id)} disabled={busy || reason.trim().length < 3} className="rounded-lg bg-foreground text-background px-3 text-xs font-semibold disabled:opacity-50">Undo</button>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

// ── Receive ────────────────────────────────────────────────────────────

interface LogItem { id: string; raw: string; at: number; pending: boolean; out?: ReceiveOutcome; error?: string }
/** A scanned carton waiting for its assortment to be confirmed (owner, 22 Nov 2026). */
interface Ask { id: string; raw: string; ask: ConfirmCarton }
const PENDING_KEY = 'shayona.receive.waitingCartons'

function ReceiveTab({ canManage, onReceived, onOpenBill }: { canManage: boolean; onReceived: () => void; onOpenBill: (id: number) => void }) {
  const [openBills, setOpenBills] = useState<BillRow[]>([])
  // Owner, 27 Nov 2026: receive cartons without adding their pairs to stock (admin / supervisor).
  // On by default and back on whenever this tab opens again; never remembered.
  const [addStock, setAddStock] = useState(true)
  const addStockRef = useRef(true)
  useEffect(() => { addStockRef.current = addStock }, [addStock])
  const [billId, setBillId] = useState<number | ''>('')
  const [log, setLog] = useState<LogItem[]>([])
  const [manualOpen, setManualOpen] = useState(false)
  // Multi-size cartons wait here, first scanned first, until the receiver confirms their assortment.
  const [asks, setAsks] = useState<Ask[]>([])
  const [askBusy, setAskBusy] = useState(false)
  const [askError, setAskError] = useState('')
  // While manual entry waits for a pair box, scanned codes go to it instead of carton receiving.
  const boxHandlerRef = useRef<((raw: string) => void) | null>(null)
  const registerBoxHandler = useCallback((fn: ((raw: string) => void) | null) => { boxHandlerRef.current = fn }, [])
  const billRef = useRef<number | ''>('')
  useEffect(() => { billRef.current = billId }, [billId])
  useEffect(() => { getOpenBills().then(setOpenBills).catch(() => {}) }, [])

  const settle = useCallback((id: string, out: ReceiveOutcome) => {
    setLog((l) => l.map((x) => (x.id === id ? { ...x, pending: false, out } : x)))
    const good = out.status === 'received' && out.match === 'matched' && out.warnings.length === 0
    if (good) playScanOk(); else playAlreadyScanned()
    try { navigator.vibrate?.(out.status === 'received' && out.match === 'matched' ? 60 : [60, 60, 60]) } catch { /* ignore */ }
    if (out.status === 'received') onReceived()
  }, [onReceived])

  // Cartons re-asked after coming back to this tab (see below), until their answer arrives.
  const [restoring, setRestoring] = useState<Record<string, string>>({})
  const request = useCallback((raw: string, id: string) => {
    setLog((l) => [{ id, raw, at: Date.now(), pending: true }, ...l].slice(0, 100))
    receiveCartonAction({ rawInput: raw, clientEventId: id, billId: billRef.current || null, addStock: addStockRef.current })
      .then((out) => {
        setRestoring((r) => { if (!(id in r)) return r; const n = { ...r }; delete n[id]; return n })
        if (out.status === 'confirm') {
          setLog((l) => l.map((x) => (x.id === id ? { ...x, pending: false, out } : x)))
          setAsks((a) => (a.some((x) => x.id === id) ? a : [...a, { id, raw, ask: out }]))
          playScanOk()
          return
        }
        settle(id, out)
      })
      .catch((e) => setLog((l) => l.map((x) => (x.id === id ? { ...x, pending: false, error: errText(e, 'Not saved — scan again.') } : x))))
  }, [settle])
  const submit = useCallback((raw: string) => {
    if (boxHandlerRef.current) { boxHandlerRef.current(raw); return }
    request(raw, uuid())
  }, [request])

  // A carton waiting for its assortment is not received yet. It is kept for this browser session, so
  // switching tab or page (or reloading) brings it back here to be confirmed — never silently dropped.
  const restoredRef = useRef(false)
  useEffect(() => {
    if (restoredRef.current) return
    restoredRef.current = true
    let saved: { id: string; raw: string }[] = []
    try { saved = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? '[]') } catch { /* storage unavailable */ }
    const valid = (Array.isArray(saved) ? saved : []).filter((s) => typeof s?.id === 'string' && typeof s?.raw === 'string')
    if (!valid.length) return
    setRestoring(Object.fromEntries(valid.map((s) => [s.id, s.raw])))
    for (const s of valid) request(s.raw, s.id)
  }, [request])
  useEffect(() => {
    if (!restoredRef.current) return
    const keep = [...asks.map((a) => ({ id: a.id, raw: a.raw })), ...Object.entries(restoring).filter(([id]) => !asks.some((a) => a.id === id)).map(([id, raw]) => ({ id, raw }))]
    try { sessionStorage.setItem(PENDING_KEY, JSON.stringify(keep)) } catch { /* storage unavailable */ }
  }, [asks, restoring])

  const current = asks[0] ?? null
  async function answer(a: AssortmentAnswer) {
    if (!current) return
    setAskBusy(true); setAskError('')
    try {
      const out = await receiveCartonAction({ rawInput: current.raw, clientEventId: current.id, billId: billRef.current || null, answer: a, addStock: addStockRef.current })
      if (out.status === 'confirm') { setAsks((q) => [{ ...q[0], ask: out }, ...q.slice(1)]); setAskError('The bill changed meanwhile — check again.'); return }
      settle(current.id, out)
      setAsks((q) => q.slice(1))
      if (!window.matchMedia('(pointer: coarse)').matches) focusScan()
    } catch (e) {
      setAskError(errText(e, 'Not saved — try again.'))
    } finally { setAskBusy(false) }
  }
  // A carton waiting for its assortment is not received yet: warn before leaving the page.
  useEffect(() => {
    if (!asks.length) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [asks.length])

  // Camera only here: the Scan box below takes USB / Bluetooth scanners.
  const { videoRef, active, error, start, stop } = useQrScanner(submit, { hardware: false })
  const last = log[0]

  // ── USB / Bluetooth barcode scanner (owner, 21 Nov 2026) ──
  // Scanners type the code and press Enter. The Scan box keeps the cursor; keys typed while no other
  // field has the cursor are sent to it, so a carton is never lost (as in Direct Billing).
  const scanRef = useRef<HTMLInputElement>(null)
  const [scanValue, setScanValue] = useState('')
  const [scanFocused, setScanFocused] = useState(false)
  const focusScan = useCallback(() => { setTimeout(() => scanRef.current?.focus({ preventScroll: true }), 30) }, [])
  function submitScan() {
    const code = scanValue.trim()
    setScanValue('')
    if (code) submit(code)
  }
  // Radio buttons (the confirm card's choices) do not take typing: a scan then still reaches the Scan box.
  // Only while the Receive tab is on screen; plain-key shortcuts are off meanwhile.
  useScanForwarder(scanRef, (ch) => setScanValue((v) => v + ch))
  // On a computer the Scan box has the cursor from the start.
  useEffect(() => { if (!window.matchMedia('(pointer: coarse)').matches) focusScan() }, [focusScan])

  const addManualResult = useCallback((raw: string, out: ReceiveOutcome) => {
    setLog((l) => [{ id: uuid(), raw, at: Date.now(), pending: false, out }, ...l].slice(0, 100))
    if (out.status === 'received') onReceived()
  }, [onReceived])

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select value={billId} onChange={(e) => { setBillId(e.target.value ? Number(e.target.value) : ''); focusScan() }} aria-label="Bill" className={`${inputCls} text-xs flex-1 min-w-[200px]`}>
          <option value="">Match to any open bill (oldest first)</option>
          {openBills.map((b) => <option key={b.id} value={b.id}>{billNo(b)} · {day(b.billDate)} · {b.receivedCartons}/{b.totalCartons} ctn</option>)}
        </select>
        <button onClick={active ? stop : start} className={`rounded-lg px-3 py-2 text-xs font-semibold ${active ? 'border border-border hover:bg-muted' : 'bg-foreground text-background hover:opacity-90'}`}>
          {active ? 'Stop camera' : 'Scan with camera'}
        </button>
        {!manualOpen && (
          <button onClick={() => setManualOpen(true)} className="rounded-lg border border-border px-3 py-2 text-xs font-semibold hover:bg-muted">
            Manual entry
          </button>
        )}
      </div>
      {canManage && (
        <label className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${addStock ? 'border-border' : 'border-amber-400 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-200'}`}>
          <input type="checkbox" checked={addStock} onChange={(e) => { setAddStock(e.target.checked); focusScan() }} className="mt-0.5 h-4 w-4" />
          <span>
            <span className="font-semibold">Add pairs to stock</span>
            {addStock
              ? <span className="text-muted-foreground"> — each received carton adds its pairs to inventory.</span>
              : <span> — OFF: cartons are only ticked off on the bill; their pairs are NOT added to inventory (and never added later).</span>}
          </span>
        </label>
      )}
      <form onSubmit={(e) => { e.preventDefault(); submitScan() }}>
        <label htmlFor="receive-scan" className="sr-only">Scan carton</label>
        <div className={`flex h-12 items-center gap-2.5 rounded-xl border-2 bg-background px-3 transition-colors ${scanFocused ? 'border-primary' : 'border-border'}`}>
          <button type="button" onClick={() => scanRef.current?.focus()} aria-label={scanFocused ? 'Scanner ready' : 'Click here to scan'} title={scanFocused ? 'Scanner ready' : 'Click to scan'}
            className={`h-2.5 w-2.5 shrink-0 rounded-full ${scanFocused ? 'bg-emerald-500 shadow-[0_0_0_4px_rgb(16_185_129/0.2)]' : 'bg-amber-500'}`} />
          <input
            ref={scanRef}
            id="receive-scan"
            value={scanValue}
            onChange={(e) => setScanValue(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Tab' && scanValue.trim()) { e.preventDefault(); submitScan() } }}
            onFocus={() => setScanFocused(true)}
            onBlur={() => setScanFocused(false)}
            autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false} enterKeyHint="done"
            placeholder={manualOpen ? 'Scan one pair box from the carton' : scanFocused ? 'Scanner ready — scan the carton label' : 'Click here, then scan the carton label'}
            className="h-full min-w-0 flex-1 bg-transparent font-mono text-sm focus:outline-none"
          />
          <span className={`hidden shrink-0 text-[11px] font-semibold sm:inline ${scanFocused ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>{scanFocused ? 'Scanner ready' : 'Click to scan'}</span>
        </div>
      </form>
      <p className="text-[11px] text-muted-foreground">
        {manualOpen ? 'Manual entry: scan one pair box from the carton (scanner or camera).' : 'Scan the outer carton label with the barcode scanner, or use the camera — or each pair box, for bills of single boxes. Label damaged? Use Manual entry.'}
      </p>
      {error && <p role="alert" className="text-xs text-red-600 dark:text-red-400">{error}</p>}
      <div className={`relative overflow-hidden rounded-xl border border-border bg-black ${active ? '' : 'hidden'}`}>
        <video ref={videoRef} playsInline muted className="w-full max-h-[45vh] object-cover" />
      </div>
      {manualOpen && (
        <ManualCartonPanel registerBoxHandler={registerBoxHandler} cameraActive={active} onStartCamera={start}
          onResult={addManualResult} onClose={() => setManualOpen(false)} addStock={addStock} />
      )}

      {current && <ConfirmCartonCard key={current.id} ask={current.ask} waiting={asks.length - 1} busy={askBusy} error={askError} onAnswer={answer} />}

      {last && <ResultBanner item={last} onOpenBill={onOpenBill} />}

      {log.length > 1 && (
        <div className="rounded-xl border border-border divide-y divide-border">
          {log.slice(1).map((x) => <ResultLine key={x.id} item={x} />)}
        </div>
      )}
    </div>
  )
}

function describe(x: LogItem): { tone: 'ok' | 'warn' | 'err' | 'wait'; title: string; detail: string } {
  if (x.pending) return { tone: 'wait', title: 'Saving…', detail: x.raw }
  if (x.error) return { tone: 'err', title: 'Not saved', detail: x.error }
  const o = x.out!
  if (o.status === 'confirm') return { tone: 'wait', title: `Check pairs per size · ${o.label}`, detail: `Bill ${o.refNo} line ${o.lineNo} — confirm the assortment to receive it.` }
  if (o.status === 'rejected') return { tone: 'err', title: 'Not received', detail: o.message }
  if (o.status === 'duplicate') return { tone: 'warn', title: `Already received · ${o.label}`, detail: o.message }
  if (o.match === 'unexpected') return { tone: 'err', title: `Unexpected carton · ${o.label}`, detail: o.reason }
  return {
    tone: o.warnings.length ? 'warn' : 'ok',
    title: `${o.label} · bill ${o.refNo} line ${o.lineNo} · ${o.lineReceived}/${o.lineCartons}`,
    detail: [o.posted ? `+${o.postedPairs} pairs in stock.` : o.pendingReason, ...o.warnings].filter(Boolean).join(' '),
  }
}

const TONE = {
  ok: 'border-green-300 bg-green-50 text-green-900 dark:border-green-800 dark:bg-green-950/30 dark:text-green-200',
  warn: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200',
  err: 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200',
  wait: 'border-border bg-muted text-foreground',
}

function ResultBanner({ item, onOpenBill }: { item: LogItem; onOpenBill: (id: number) => void }) {
  const d = describe(item)
  const o = item.out
  return (
    <div className={`rounded-xl border px-4 py-3 ${TONE[d.tone]}`} role="status" aria-live="polite">
      <p className="text-sm font-semibold">{d.title}</p>
      <p className="text-xs mt-0.5">{d.detail}</p>
      {o?.status === 'received' && o.match === 'matched' && (
        <button onClick={() => onOpenBill(o.billId)} className="mt-1.5 text-xs underline">Open bill {o.refNo}</button>
      )}
    </div>
  )
}

function ResultLine({ item }: { item: LogItem }) {
  const d = describe(item)
  const dot = { ok: 'bg-green-600', warn: 'bg-amber-500', err: 'bg-red-600', wait: 'bg-muted-foreground' }[d.tone]
  return (
    <div className="flex items-start gap-2 px-3 py-2 text-xs">
      <span className={`mt-1 h-2 w-2 rounded-full shrink-0 ${dot}`} />
      <div className="min-w-0"><p className="truncate">{d.title}</p><p className="text-muted-foreground truncate">{d.detail}</p></div>
    </div>
  )
}

// ── Expected stock ────────────────────────────────────────────────────

function ExpectedTab() {
  const [all, setAll] = useState<ExpectedStockRow[]>([])
  const [filters, setFilters] = useState<FilterValues>({})
  const [error, setError] = useState('')
  const [busy, start] = useTransition()
  // One query when the tab opens; filters work on the phone.
  useEffect(() => {
    start(async () => {
      try { setAll(await getExpectedStock('')); setError('') } catch (e) { setError(errText(e, 'Could not load.')) }
    })
  }, [])
  const rows = applyColumnFilters(all, EXPECTED_FILTERS, filters)
  const today = new Date().toISOString().slice(0, 10)
  return (
    <div>
      <FilterBar className="mb-3" defs={EXPECTED_FILTERS} values={filters} onChange={setFilters} />
      <FiltersButton className="mb-3 sm:hidden" defs={EXPECTED_FILTERS} values={filters} onChange={setFilters} />
      <p className="text-xs text-muted-foreground mb-2">Pairs on open bills not received yet. {rows.length ? `${num.format(rows.reduce((n, r) => n + r.pairs, 0))} pairs in ${rows.length} rows.` : ''}</p>
      {error && <p role="alert" className="mb-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      {!busy && rows.length === 0 && <p className="text-center py-10 text-sm text-muted-foreground">{activeFilterCount(filters) ? 'Nothing matches.' : 'Nothing expected.'}</p>}
      <div className={`rounded-xl border border-border divide-y divide-border overflow-hidden ${rows.length ? '' : 'hidden'} ${busy ? 'opacity-70' : ''}`}>
        {rows.map((r) => (
          <div key={`${r.articleCode}|${r.colourCode}|${r.sizeFrom}|${r.sizeTo}`} className="flex items-center gap-3 px-3 py-2.5">
            <div className="flex-1 min-w-0">
              <p className="text-sm text-foreground truncate">{r.articleName ?? r.articleCode} <span className="text-muted-foreground font-mono text-xs">{r.articleCode} {r.colourCode} · {r.sizeFrom}–{r.sizeTo}</span></p>
              <p className={`text-[11px] ${r.earliest < today ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'}`}>{r.bills} bill{r.bills === 1 ? '' : 's'} · first expected {day(r.earliest)}{r.earliest < today ? ' (overdue)' : ''}</p>
            </div>
            <div className="text-right shrink-0">
              <p className="text-base font-bold tabular-nums">{num.format(r.pairs)}</p>
              <p className="text-[11px] text-muted-foreground">{r.cartons} ctn</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── Unexpected cartons ─────────────────────────────────────────────────

function ReceiptsList({ unexpected, canManage, onChanged }: { unexpected?: boolean; canManage: boolean; onChanged: () => void }) {
  const [rows, setRows] = useState<ReceiptRow[]>([])
  const [error, setError] = useState('')
  const [busy, start] = useTransition()
  const [voiding, setVoiding] = useState<number | null>(null)
  const [reason, setReason] = useState('')
  const load = useCallback(() => start(async () => {
    try { setRows(await getReceipts({ unexpected })); setError('') } catch (e) { setError(errText(e, 'Could not load.')) }
  }), [unexpected])
  useEffect(() => { load() }, [load])
  return (
    <div>
      <p className="text-xs text-muted-foreground mb-2">Cartons scanned at receiving that match no open bill (or more cartons than the bill lists). Stock was not changed. Upload the missing bill, then undo and scan the carton again — or undo it if it was scanned by mistake.</p>
      {error && <p role="alert" className="mb-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      {!busy && rows.length === 0 && <p className="text-center py-10 text-sm text-muted-foreground">None.</p>}
      <ReceiptRows rows={rows} canManage={canManage} busy={busy} voiding={voiding} setVoiding={setVoiding} reason={reason} setReason={setReason}
        onVoid={(id) => start(async () => {
          try { await voidCartonAction(id, reason); setVoiding(null); setReason(''); load(); onChanged() } catch (e) { setError(errText(e, 'Could not undo.')) }
        })} />
    </div>
  )
}
