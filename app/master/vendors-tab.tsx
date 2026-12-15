'use client'

import { ShopAccessDialog } from '@/components/master/shop-access-dialog'
import { useState, useMemo, useTransition, useRef } from 'react'
import { useListKeys } from '@/lib/shortcuts/list'
import { useUrlFilters } from '@/lib/use-url-filters'
import { applyColumnFilters, FilterRow, FiltersButton, FilterSummary, type ColumnFilterDef, type FilterValues } from '@/components/column-filters'
import { saveVendor, importVendors } from '@/app/actions/vendors'
import { getRetailerTerms } from '@/app/actions/payments'
import { TAX_TYPE_LABEL } from '@/lib/billing/bill-amounts'
import type { TaxType } from '@/lib/billing/bill-totals'
import { normalizePartyName } from '@/lib/party-name'

/** Bill type and payment terms as typed (text boxes; empty = the default / none). */
interface TermsForm { taxType: TaxType; creditDays: string; creditLimit: string; discPct: string; discDays: string }
const EMPTY_TERMS: TermsForm = { taxType: 'intra_state', creditDays: '', creditLimit: '', discPct: '', discDays: '' }
import type { Vendor } from '@/app/actions/vendors'
import { csvToCells, downloadCsv } from '@/lib/csv'
import { UploadGuide, type UploadColumn } from '@/components/upload-guide'
import { DialogKeys } from '@/components/dialog-keys'
import { useShowMore } from '@/components/show-more'

const RETAILER_FILTERS: ColumnFilterDef<Vendor>[] = [
  { key: 'id', label: 'ID', kind: 'text', get: v => v.id },
  { key: 'name', label: 'Party name', kind: 'text', get: v => v.partyName },
  { key: 'code', label: 'Code', kind: 'text', get: v => v.partyCode },
  { key: 'gst', label: 'GST', kind: 'text', get: v => v.gst },
  { key: 'phone', label: 'Phone', kind: 'text', get: v => v.phone },
  { key: 'location', label: 'Location', kind: 'text', get: v => [v.address, v.area, v.city].filter(Boolean).join(' ') },
  { key: 'day', label: 'Day', kind: 'text', get: v => v.day },
  { key: 'salesman', label: 'Salesman', kind: 'text', get: v => v.salesman },
  { key: 'status', label: 'Status', kind: 'select', options: ['active', 'inactive'], get: v => v.status },
]

const RETAILER_COLUMNS: UploadColumn[] = [
  { name: 'partyName', required: true, example: 'Shree Footwear', help: 'Retailer / shop name. A name already in the list is skipped.' },
  { name: 'partyCode', required: false, example: '350014', help: 'Party code in the old billing software.' },
  { name: 'gst', required: false, example: '24ABCDE1234F1Z5', help: 'GST number.' },
  { name: 'phone', required: false, example: '9876543210', help: 'Phone number.' },
  { name: 'address', required: false, example: 'Station Road', help: 'Address (commas are fine: Excel puts the cell in quotes when saving as CSV).' },
  { name: 'city', required: false, example: 'Surat', help: 'City.' },
  { name: 'area', required: false, example: 'Varachha', help: 'Area.' },
  { name: 'day', required: false, example: 'Monday', help: 'Visit day.' },
  { name: 'salesman', required: false, example: 'Ramesh', help: 'Salesman for this retailer.' },
  { name: 'status', required: false, example: 'active', help: 'active or inactive (blank = active).' },
]

export type { Vendor }

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const
type Day = typeof DAYS[number]

// ── CSV parser ────────────────────────────────────────────────────────────────
// Expected columns (case-insensitive, order flexible):
// partyName, partyCode, gst, phone, address, city, area, day, salesman, status
function parseCsv(text: string): Omit<Vendor, 'id' | 'createdAt' | 'updatedAt'>[] {
  const rows = csvToCells(text)
  if (rows.length < 2) return []

  const headers = rows[0].values.map(h => h.trim().toLowerCase().replace(/[^a-z]/g, ''))
  const idx = (name: string) => headers.indexOf(name.toLowerCase())

  return rows.slice(1).flatMap(({ values: cols }) => {
    const get = (name: string) => cols[idx(name)] ?? ''
    const partyName = get('partyname') || get('party')
    if (!partyName) return []
    const status = (get('status') || 'active').toLowerCase() === 'inactive' ? 'inactive' : 'active'
    return [{
      partyName,
      partyCode:  (get('partycode') || get('code')).trim().toUpperCase(),
      gst: get('gst') || get('partyowner') || get('owner') || '',
      phone:      get('phone') || '',
      address:    get('address') || '',
      city:       get('city') || '',
      area:       get('area') || '',
      day:        get('day') || '',
      salesman:   get('salesman') || '',
      status,
    }] as Omit<Vendor, 'id' | 'createdAt' | 'updatedAt'>[]
  })
}

type VendorForm = {
  partyName: string
  partyCode: string
  gst: string
  phone: string
  email: string
  address: string
  city: string
  area: string
  day: Day | ''
  salesman: string
  status: 'active' | 'inactive'
}

const EMPTY_FORM: VendorForm = {
  partyName: '',
  partyCode: '',
  gst: '',
  phone: '',
  email: '',
  address: '',
  city: '',
  area: '',
  day: '',
  salesman: '',
  status: 'active',
}

function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${
      status === 'active'
        ? 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400'
        : 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400'
    }`}>
      {status === 'active' ? 'Active' : 'Inactive'}
    </span>
  )
}

function DayPill({ day }: { day: string }) {
  if (!day) return <span className="text-muted-foreground">—</span>
  return (
    <span className="inline-flex items-center rounded-md bg-blue-50 dark:bg-blue-900/20 px-2 py-0.5 text-xs font-medium text-blue-700 dark:text-blue-300">
      {day.slice(0, 3)}
    </span>
  )
}

interface Props {
  initialVendors: Vendor[]
  onListChange?: (list: Vendor[]) => void
}

export function VendorsTab({ initialVendors, onListChange }: Props) {
  // Keyboard: ↑↓ / j k rows, Enter edits, / filters, n new (lib/shortcuts/list.ts).
  const listRef = useRef<HTMLDivElement>(null)
  useListKeys(listRef, { label: 'Retailers list', newLabel: 'New retailer', onNew: () => openAdd() })
  const [vendors, setVendors] = useState<Vendor[]>(initialVendors)
  // Retailer shop: whose access is being set (owner, 21 Nov 2026)
  const [shopTarget, setShopTarget] = useState<Vendor | null>(null)

  function updateVendors(next: Vendor[]) {
    setVendors(next)
    onListChange?.(next)
  }

  const [filters, setFilters] = useState<FilterValues>({})
  // Opened from Ctrl+K "# " search: /master?f.name=…#vendors
  useUrlFilters(['name', 'id', 'phone'], v => setFilters(f => ({ ...f, ...v })))

  // ── Modal state ──
  const [modalMode, setModalMode] = useState<'add' | 'edit' | null>(null)
  const [editTarget, setEditTarget] = useState<Vendor | null>(null)
  const [form, setForm] = useState<VendorForm>(EMPTY_FORM)
  const [formError, setFormError] = useState('')
  const [isSaving, startSave] = useTransition()

  // ── CSV import state ──
  const csvInputRef = useRef<HTMLInputElement>(null)
  const [isImporting, startImport] = useTransition()
  const [importMsg, setImportMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)

  function handleCsvFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!e.target.files) return
    e.target.value = ''          // reset so same file can be re-selected
    if (!file) return
    const reader = new FileReader()
    reader.onload = (ev) => {
      const text = ev.target?.result as string
      const rows = parseCsv(text)
      if (rows.length === 0) {
        setImportMsg({ type: 'err', text: 'No valid rows found in CSV.' })
        return
      }
      startImport(async () => {
        try {
          const { imported, skipped, list } = await importVendors(rows)
          updateVendors(list)
          const msg = imported === 0
            ? `All ${skipped} row${skipped !== 1 ? 's' : ''} already exist — nothing imported.`
            : skipped > 0
              ? `Imported ${imported} vendor${imported !== 1 ? 's' : ''}. Skipped ${skipped} duplicate${skipped !== 1 ? 's' : ''}.`
              : `Imported ${imported} vendor${imported !== 1 ? 's' : ''}.`
          setImportMsg({ type: imported === 0 ? 'err' : 'ok', text: msg })
          setTimeout(() => setImportMsg(null), 4000)
        } catch {
          setImportMsg({ type: 'err', text: 'Import failed. Please try again.' })
        }
      })
    }
    reader.readAsText(file)
  }

  const filtered = useMemo(() => applyColumnFilters(vendors, RETAILER_FILTERS, filters), [vendors, filters])
  // 905+ parties were drawn twice (cards + table) on every open: 3.3 MB for the accountant, whose Master
  // opens on this tab (audit PERF-03). Search and filters still cover all parties; 100 are drawn at a time.
  const { visible: shown, more } = useShowMore(filtered, 100, filters)

  // Bill type and payment terms (payments): loaded when a retailer is opened (1 query).
  const [terms, setTerms] = useState<TermsForm>(EMPTY_TERMS)
  const [termsReady, setTermsReady] = useState(true)

  function openAdd() {
    setForm(EMPTY_FORM)
    setTerms(EMPTY_TERMS); setTermsReady(true)
    setFormError('')
    setEditTarget(null)
    setModalMode('add')
  }

  function openEdit(v: Vendor) {
    const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = v
    setForm(rest as VendorForm)
    setFormError('')
    setEditTarget(v)
    setModalMode('edit')
    setTerms(EMPTY_TERMS); setTermsReady(false)
    getRetailerTerms(v.id).then((t) => {
      if (t) setTerms({
        taxType: t.taxType, creditDays: t.creditDays == null ? '' : String(t.creditDays),
        creditLimit: t.creditLimitPaise == null ? '' : String(t.creditLimitPaise / 100),
        discPct: t.earlyPayDiscountBp == null ? '' : String(t.earlyPayDiscountBp / 100), discDays: t.earlyPayDays == null ? '' : String(t.earlyPayDays),
      })
      setTermsReady(true)
    }).catch(() => setFormError('Could not load the payment terms. Close and open the retailer again.'))
  }

  function handleSave() {
    const name = normalizePartyName(form.partyName)
    if (!name) { setFormError('Party name is required.'); return }
    if (!form.phone.trim()) { setFormError('Phone is required.'); return }
    // Same check the server makes (any case), answered at once from the list already loaded.
    const nameChanged = !(modalMode === 'edit' && editTarget && normalizePartyName(editTarget.partyName) === name)
    const same = nameChanged && vendors.find(v => v.id !== editTarget?.id && normalizePartyName(v.partyName) === name)
    if (same) { setFormError(`A party named ${name} already exists (${same.id}).`); return }
    setFormError('')
    // For add: omit id so the server generates it. For edit: pass the existing id.
    const payload = modalMode === 'edit' && editTarget
      ? { ...form, id: editTarget.id }
      : { ...form }
    const num = (s: string) => (s.trim() === '' ? null : Number(s.replace(/,/g, '')))
    const limit = num(terms.creditLimit), pct = num(terms.discPct)
    if ([num(terms.creditDays), limit, pct, num(terms.discDays)].some((n) => n !== null && !Number.isFinite(n))) { setFormError('Payment terms: type numbers only.'); return }
    const termsPayload = termsReady ? {
      taxType: terms.taxType, creditDays: num(terms.creditDays), creditLimitPaise: limit == null ? null : Math.round(limit * 100),
      earlyPayDiscountBp: pct == null ? null : Math.round(pct * 100), earlyPayDays: num(terms.discDays),
    } : undefined
    startSave(async () => {
      try {
        const updated = await saveVendor(payload, termsPayload)
        updateVendors(updated)
        setModalMode(null)
      } catch (e) {
        setFormError(e instanceof Error ? e.message : 'Not saved. Try again.')
      }
    })
  }

  const inputCls = 'w-full rounded-lg border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring'

  return (
    <div ref={listRef}>
      {/* ── Hidden CSV file input ── */}
      <input
        ref={csvInputRef}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={handleCsvFile}
      />

      {/* ── Toolbar ── */}
      {/* Filters: under each column heading on wide screens; a Filters button on phones. */}
      <FiltersButton className="mb-2 sm:hidden" defs={RETAILER_FILTERS} values={filters} onChange={setFilters} />
      <div className="mb-2 hidden sm:block"><FilterSummary values={filters} onChange={setFilters} shown={filtered.length} total={vendors.length} /></div>
      <div className="flex flex-wrap items-center gap-2 mb-4">
        {/* Import CSV */}
        <button
          onClick={() => csvInputRef.current?.click()}
          disabled={isImporting}
          className="rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium hover:bg-muted transition-colors disabled:opacity-50"
        >
          {isImporting ? 'Importing…' : '↑ Import CSV'}
        </button>
        <UploadGuide
          title="How to upload a retailer list"
          steps={[
            'In Excel, fill one row per retailer with the column names below in the first row, then File → Save As → CSV.',
            'Tap Import CSV and choose the file.',
            'Retailers already in the list (same name) are skipped; nothing is deleted.',
          ]}
          columns={RETAILER_COLUMNS}
          onTemplate={() => downloadCsv('retailer-template.csv', [RETAILER_COLUMNS.map(c => c.name), RETAILER_COLUMNS.map(c => c.example)])}
        />
        <button
          onClick={openAdd}
          className="ml-auto rounded-lg bg-foreground text-background px-4 py-2 text-sm font-semibold hover:opacity-90 transition-opacity"
        >
          + Add Retailer
        </button>
      </div>

      {/* Import feedback */}
      {importMsg && (
        <div className={`mb-3 rounded-lg px-3 py-2 text-xs font-medium ${
          importMsg.type === 'ok'
            ? 'bg-green-50 text-green-700 border border-green-200 dark:border-green-500/30 dark:bg-green-900/20 dark:text-green-400'
            : 'bg-red-50 text-red-700 border border-red-200 dark:border-red-500/30 dark:bg-red-900/20 dark:text-red-400'
        }`}>
          {importMsg.text}
        </div>
      )}

      {filtered.length === 0 && (
        <p className="text-center py-10 text-sm text-muted-foreground">No retailers found</p>
      )}

      {/* ── Mobile: card list ── */}
      <div className="sm:hidden space-y-3">
        {shown.map(v => (
          <div key={v.id} data-list-row className="rounded-2xl border border-border bg-card overflow-hidden">
            {/* Card header */}
            <div className="flex items-start justify-between gap-2 px-4 pt-4 pb-3">
              <div className="min-w-0">
                <p className="font-semibold text-base text-foreground truncate">{v.partyName}</p>
                <div className="flex items-center gap-2 mt-0.5">
                  <span className="text-xs text-muted-foreground font-mono">{v.id}</span>
                  {v.partyCode && <span className="text-xs text-muted-foreground font-mono">· {v.partyCode}</span>}
                  {v.day && <DayPill day={v.day} />}
                </div>
              </div>
              <StatusBadge status={v.status} />
            </div>

            {/* Card body */}
            <div className="px-4 pb-3 space-y-2">
              {v.gst && (
                <div className="flex items-center gap-2 text-sm">
                  {/* receipt/GST icon */}
                  <svg className="w-3.5 h-3.5 text-muted-foreground shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                  <span className="text-foreground font-mono text-xs">{v.gst}</span>
                </div>
              )}
              <a href={`tel:${v.phone}`} className="flex items-center gap-2 text-sm text-blue-600 dark:text-blue-400">
                {/* phone icon */}
                <svg className="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" /></svg>
                <span className="font-medium">{v.phone}</span>
              </a>
              {(v.address || v.city || v.area) && (
                <div className="flex items-start gap-2 text-sm">
                  {/* location icon */}
                  <svg className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                  <span className="text-muted-foreground leading-snug">
                    {[v.address, v.area, v.city].filter(Boolean).join(', ')}
                  </span>
                </div>
              )}
              {v.salesman && (
                <div className="flex items-center gap-2 text-sm">
                  {/* tag icon */}
                  <svg className="w-3.5 h-3.5 text-muted-foreground shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-5 5a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 10V5a2 2 0 012-2z" /></svg>
                  <span className="text-muted-foreground">{v.salesman}</span>
                </div>
              )}
            </div>

            {/* Card footer */}
            <div className="flex gap-2 border-t border-border px-4 py-3">
              <button
                onClick={() => setShopTarget(v)}
                className={`flex-1 rounded-xl border py-2.5 text-sm font-medium active:scale-95 transition-all ${v.shopEnabled ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-border bg-background hover:bg-muted'}`}
              >
                {v.shopEnabled ? 'Shop: on' : 'Shop access'}
              </button>
              <button
                type="button"
                data-row-open
                onClick={() => openEdit(v)}
                className="flex-1 rounded-xl border border-border bg-background py-2.5 text-sm font-medium hover:bg-muted active:scale-95 transition-all"
              >
                Edit
              </button>
            </div>
          </div>
        ))}
        {more}
      </div>

      {/* ── Desktop: table ── */}
      <div className="hidden sm:block rounded-xl border border-border overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 border-b border-border">
              <tr>
                <th className="text-left pl-4 pr-2 py-2.5 font-semibold text-[11px] text-muted-foreground uppercase tracking-wide whitespace-nowrap w-[58px]">ID</th>
                <th className="text-left px-2 py-2.5 font-semibold text-[11px] text-muted-foreground uppercase tracking-wide whitespace-nowrap">Party Name</th>
                <th className="text-left px-2 py-2.5 font-semibold text-[11px] text-muted-foreground uppercase tracking-wide whitespace-nowrap">Code</th>
                <th className="text-left px-2 py-2.5 font-semibold text-[11px] text-muted-foreground uppercase tracking-wide whitespace-nowrap">GST</th>
                <th className="text-left px-2 py-2.5 font-semibold text-[11px] text-muted-foreground uppercase tracking-wide whitespace-nowrap">Phone</th>
                <th className="text-left px-2 py-2.5 font-semibold text-[11px] text-muted-foreground uppercase tracking-wide whitespace-nowrap">Location</th>
                <th className="text-left px-2 py-2.5 font-semibold text-[11px] text-muted-foreground uppercase tracking-wide whitespace-nowrap">Day</th>
                <th className="text-left px-2 py-2.5 font-semibold text-[11px] text-muted-foreground uppercase tracking-wide whitespace-nowrap">Salesman</th>
                <th className="text-left px-2 py-2.5 font-semibold text-[11px] text-muted-foreground uppercase tracking-wide whitespace-nowrap">Status</th>
                <th className="pr-4 pl-2 py-2.5 w-[56px]"></th>
              </tr>
              <FilterRow columns={[...RETAILER_FILTERS, null]} values={filters} onChange={setFilters} />
            </thead>
            <tbody className="divide-y divide-border">
              {shown.map(v => (
                <tr key={v.id} data-list-row className="hover:bg-muted/30 transition-colors">
                  <td className="pl-4 pr-2 py-3 font-mono text-xs text-muted-foreground whitespace-nowrap">{v.id}</td>
                  <td className="px-2 py-3 max-w-[160px]">
                    <p className="font-medium text-foreground truncate text-sm" title={v.partyName}>{v.partyName}</p>
                  </td>
                  <td className="px-2 py-3 font-mono text-xs text-muted-foreground whitespace-nowrap">{v.partyCode || '—'}</td>
                  <td className="px-2 py-3 max-w-[120px]">
                    <p className="text-sm text-muted-foreground truncate" title={v.gst || ''}>{v.gst || '—'}</p>
                  </td>
                  <td className="px-2 py-3 text-xs text-muted-foreground whitespace-nowrap">{v.phone}</td>
                  <td className="px-2 py-3 max-w-[180px]">
                    <p className="text-xs text-foreground truncate" title={[v.address, v.area, v.city].filter(Boolean).join(', ')}>
                      {v.address || '—'}
                    </p>
                    {(v.area || v.city) && (
                      <p className="text-[11px] text-muted-foreground truncate">{[v.area, v.city].filter(Boolean).join(', ')}</p>
                    )}
                  </td>
                  <td className="px-2 py-3 whitespace-nowrap"><DayPill day={v.day} /></td>
                  <td className="px-2 py-3 max-w-[120px]">
                    <p className="text-sm text-muted-foreground truncate" title={v.salesman || ''}>{v.salesman || '—'}</p>
                  </td>
                  <td className="px-2 py-3 whitespace-nowrap"><StatusBadge status={v.status} /></td>
                  <td className="pr-4 pl-2 py-3">
                    <div className="flex justify-end gap-1.5">
                      <button onClick={() => setShopTarget(v)} className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${v.shopEnabled ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-border hover:bg-muted'}`}>{v.shopEnabled ? 'Shop: on' : 'Shop'}</button>
                      <button type="button" data-row-open onClick={() => openEdit(v)} className="rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-muted transition-colors whitespace-nowrap">Edit</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {more}
      </div>

      {/* ── Add / Edit Modal ── */}
      {/* On mobile: bottom sheet. On desktop: centered dialog. */}
      {modalMode && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm"
          onClick={() => setModalMode(null)}
        >
          <DialogKeys onClose={() => setModalMode(null)} />
          <div
            className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl border border-border bg-background shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            {/* Drag handle (mobile only) */}
            <div className="sm:hidden flex justify-center pt-3 pb-1">
              <div className="w-10 h-1 rounded-full bg-border" />
            </div>

            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <p className="font-semibold text-base text-foreground">{modalMode === 'add' ? 'Add Retailer' : 'Edit Retailer'}</p>
              <button onClick={() => setModalMode(null)} className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-muted transition-colors">
                <svg className="w-4 h-4 text-muted-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>

            <div className="p-5 space-y-3 overflow-y-auto max-h-[65vh] sm:max-h-[70vh]">
              {formError && (
                <p role="alert" className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 rounded-lg px-3 py-2">{formError}</p>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1">Party Name *</label>
                  <input value={form.partyName} onChange={e => setForm(f => ({ ...f, partyName: e.target.value }))} className={`${inputCls} uppercase placeholder:normal-case`} placeholder="Party / shop name" />
                </div>
                <div>
                  <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1">GST</label>
                  <input value={form.gst} onChange={e => setForm(f => ({ ...f, gst: e.target.value }))} className={inputCls} placeholder="GST number" />
                </div>
                <div>
                  <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1">Phone *</label>
                  <input value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} className={inputCls} placeholder="+91 …" type="tel" inputMode="tel" />
                </div>
                <div className="col-span-2">
                  <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1">Email (for bills)</label>
                  <input value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} className={inputCls} placeholder="shop@example.com" type="email" inputMode="email" autoComplete="off" />
                </div>
                <div className="col-span-2">
                  <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1">Address</label>
                  <input value={form.address} onChange={e => setForm(f => ({ ...f, address: e.target.value }))} className={inputCls} placeholder="Street address" />
                </div>
                <div>
                  <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1">City</label>
                  <input value={form.city} onChange={e => setForm(f => ({ ...f, city: e.target.value }))} className={inputCls} placeholder="City" />
                </div>
                <div>
                  <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1">Area</label>
                  <input value={form.area} onChange={e => setForm(f => ({ ...f, area: e.target.value }))} className={inputCls} placeholder="Area / locality" />
                </div>
                <div>
                  <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1">Day</label>
                  <select value={form.day} onChange={e => setForm(f => ({ ...f, day: e.target.value as Day | '' }))} className={inputCls}>
                    <option value="">— Select day —</option>
                    {DAYS.map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1">Salesman</label>
                  <input value={form.salesman} onChange={e => setForm(f => ({ ...f, salesman: e.target.value }))} className={inputCls} placeholder="Salesman name" />
                </div>
                <div>
                  <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1">Party code</label>
                  <input value={form.partyCode} onChange={e => setForm(f => ({ ...f, partyCode: e.target.value }))} className={`${inputCls} uppercase placeholder:normal-case font-mono`} placeholder="Old software code" autoComplete="off" />
                </div>
                <div>
                  <label className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1">Status</label>
                  <select value={form.status} onChange={e => setForm(f => ({ ...f, status: e.target.value as 'active' | 'inactive' }))} className={inputCls}>
                    <option value="active">Active</option>
                    <option value="inactive">Inactive</option>
                  </select>
                </div>
                <fieldset className="col-span-2 mt-1 grid grid-cols-2 gap-3 rounded-xl border border-border p-3" disabled={!termsReady}>
                  <legend className="px-1 text-xs font-semibold text-foreground">{termsReady ? 'Billing & payment terms' : 'Billing & payment terms (loading…)'}</legend>
                  <label className="col-span-2 block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Bill type
                    <select value={terms.taxType} onChange={e => setTerms(t => ({ ...t, taxType: e.target.value as TaxType }))} className={`${inputCls} mt-1 normal-case tracking-normal`}>
                      {(Object.keys(TAX_TYPE_LABEL) as TaxType[]).map(k => <option key={k} value={k}>{TAX_TYPE_LABEL[k]}</option>)}
                    </select>
                  </label>
                  <label className="block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Credit days
                    <input inputMode="numeric" value={terms.creditDays} onChange={e => setTerms(t => ({ ...t, creditDays: e.target.value }))} placeholder="90" className={`${inputCls} mt-1`} />
                  </label>
                  <label className="block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Credit limit (₹)
                    <input inputMode="decimal" value={terms.creditLimit} onChange={e => setTerms(t => ({ ...t, creditLimit: e.target.value }))} placeholder="none" className={`${inputCls} mt-1`} />
                  </label>
                  <label className="block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Early-payment discount %
                    <input inputMode="decimal" value={terms.discPct} onChange={e => setTerms(t => ({ ...t, discPct: e.target.value }))} placeholder="none" className={`${inputCls} mt-1`} />
                  </label>
                  <label className="block text-[10px] font-medium uppercase tracking-wide text-muted-foreground">…if paid within (days)
                    <input inputMode="numeric" value={terms.discDays} onChange={e => setTerms(t => ({ ...t, discDays: e.target.value }))} placeholder="e.g. 30" className={`${inputCls} mt-1`} />
                  </label>
                  <p className="col-span-2 text-[11px] text-muted-foreground">
                    A bill unpaid longer than the credit days holds new orders and Direct bills (an admin can allow them). The credit limit only warns.
                    The early-payment discount is suggested when recording a payment; the accountant decides.
                  </p>
                </fieldset>
              </div>
            </div>

            <div className="flex gap-2 px-5 py-4 border-t border-border">
              <button onClick={() => setModalMode(null)} disabled={isSaving} className="flex-1 rounded-xl border border-border px-3 py-3 text-sm font-medium hover:bg-muted transition-colors disabled:opacity-50">
                Cancel
              </button>
              <button data-primary onClick={handleSave} disabled={isSaving} className="flex-1 rounded-xl bg-foreground text-background px-3 py-3 text-sm font-semibold hover:opacity-90 active:scale-95 transition-all disabled:opacity-60">
                {isSaving ? 'Saving…' : modalMode === 'add' ? 'Add Retailer' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}
      {shopTarget && (
        <ShopAccessDialog
          retailer={shopTarget}
          onClose={() => setShopTarget(null)}
          onSaved={(v) => { updateVendors(vendors.map(x => x.id === v.id ? v : x)); setShopTarget(v) }}
        />
      )}
    </div>
  )
}
