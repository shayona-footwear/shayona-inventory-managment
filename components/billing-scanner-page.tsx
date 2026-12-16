'use client'

import { playAlreadyScanned, playNewArticle, playScanOk, playWrongColour, playWrongPair } from '@/lib/scan-sound'
import {
  useCallback, useEffect, useId, useImperativeHandle, useMemo,
  useRef, useState, forwardRef,
} from 'react'
import { fuzzyFilter } from '@/lib/fuzzy'
import { useScanForwarder } from '@/lib/shortcuts'
import { billsTitle, buildInvoiceHtml } from '@/lib/bill-html'
import { openPrintPreview } from '@/lib/print-preview'
import { getBillTemplate } from '@/app/actions/bill-template'
import type { BillTemplate } from '@/lib/bill-template'
import { SCAN_INTERVAL_MS } from '@/components/scanner/constants'
import { decodeQrImage, readVideoQr } from '@/components/scanner/use-qr-scanner'
import { Button } from '@/components/ui/button'
import { isValidWarehouseQr, parseQr, type ParsedQr } from '@/lib/qr-parser'
import { PageNav } from '@/components/page-nav'
import { NewArticleDialog } from '@/components/scanner/new-article-dialog'
import {
  discardDirectBillDraft, generateDirectBillFromDraft, getArticleBrands, getOpenDirectBillDrafts, getOpenOrdersForParty, openAdminBillEditor, openDirectBillDraft, openDirectBillForOrder,
  moveDirectBillToOrder, removeFromDirectBill, saveAdminBillEditor, saveDirectBillDraft, scanIntoDirectBill, startDirectBillDraft,
} from '@/app/actions/billing'
import type { DraftDetail, DraftHeader, DraftSummary, GeneratedBill, MasterMatch, OrderForDirectBill } from '@/lib/billing/bill-stock'
import type { AdminEditedBill, BillEditInfo } from '@/lib/billing/admin-edit-bill'
import type { OpenPartyOrder } from '@/lib/billing/order-match'
import { articleOnOrder, checkBox, checkKeyOf, matchBoxesToOrder, orderCheck, type BoxVerdict, type ReceiptBox } from '@/lib/billing/order-receipt'
import { cartonWarning, formatPct, mrpWarning, noteDiscFor, type ArticleNotes } from '@/lib/orders/article-notes'
import { NOT_ORDERED_KEY, OrderCheckPanel } from '@/components/billing/order-check-panel'
import { readBoxLabel } from '@/lib/billing/box-label'
import { DialogKeys } from '@/components/dialog-keys'
import { askConfirm } from '@/components/confirm-dialog'
import { BillTypeChoice } from '@/components/bill-type-choice'
import { billStartFor } from '@/lib/orders/bill-as'
import { WalkInNameInput } from '@/components/billing/walk-in-name-input'
import { getWalkInCustomers } from '@/app/actions/walk-in-customers'
import { rememberWalkIn, walkInByPhone, type WalkInCustomer } from '@/lib/billing/walk-in-list'
import { COMMON_OTHER_BRANDS, RELAXO_BRAND, brandKey, cleanBrand, lineBrand, sideOfBrand, splitsBill, unknownBrandMessage } from '@/lib/billing/bill-split'
import { BillAsBadge } from '@/components/bill-as-choice'
import { DEFAULT_BILL_RATES, computeBillTotals, lineDiscKey, receivedProblem, withReceived, ratePaise, ratesBp, toBp, type BillRates, type TaxType } from '@/lib/billing/bill-totals'
import { MAX_BUNDLES, MAX_CARTONS, cleanBundles, cleanCartons } from '@/lib/billing/bundles'
import { BillRatesFields, resolveRates, type RateEdits } from '@/components/bill-rates-fields'
import { CreditNote, useCreditStatus } from '@/components/payments/credit-note'
import { amountsFromTotals, billTotalRows, formatRs } from '@/lib/billing/bill-amounts'

function newUuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
const errMsg = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Network problem.')

// ── Vendor type ────────────────────────────────────────────────────────────────

export interface BillingVendor {
  id: string
  name: string
  code: string | null   // area
  phone: string | null
  address: string | null
  /** The party's GSTIN (printed on GST bills); null = none. */
  gst?: string | null
  /** Bill type in the retailer master (the bill's default). */
  taxType: TaxType
}

// ── Bill line ──────────────────────────────────────────────────────────────────
// Key = artNumber__mrpCents — same article at different MRP → separate line.

interface BillLine {
  key: string       // artNumber__mrpCents
  artNumber: string
  mrp: number
  division: string
  qty: number
  boxCodes: string[]
  /** Boxes on this line that the warehouse never scanned into stock (Direct Billing). */
  notInStock: number
  /** Boxes added by hand, with their size and colour when typed (owner, 28 Nov 2026). qty = boxCodes + these. */
  hand: { size: string; colour: string; qty: number }[]
  /** Brand the biller chose for the hand boxes (split bills, lib/billing/bill-split.ts); absent = from the article master. */
  brand?: string
}

/** Add hand boxes to a line's list: same size and colour → one entry. */
function addHand(hand: BillLine['hand'], size: string, colour: string, qty: number): BillLine['hand'] {
  const i = hand.findIndex(h => h.size === size && h.colour === colour)
  return i >= 0 ? hand.map((h, n) => (n === i ? { ...h, qty: h.qty + qty } : h)) : [...hand, { size, colour, qty }]
}
/** "2 by hand · size 7 BLACK, 1 by hand" for the bill line. */
function handLabel(hand: BillLine['hand']): string {
  return hand.map(h => `${h.qty} by hand${h.size || h.colour ? ` · ${[h.size && `size ${h.size}`, h.colour].filter(Boolean).join(' ')}` : ''}`).join(', ')
}

/** The scanned boxes on the bill, read from their labels (for the order check). */
function boxesOf(lines: readonly BillLine[]): ReceiptBox[] {
  return lines.flatMap(l => l.boxCodes.flatMap(raw => {
    const b = readBoxLabel(raw)
    return b.ok ? [{ articleCode: b.box.articleCode, sizeLabel: b.box.sizeLabel, colourCode: b.box.colourCode }] : []
  }))
}

function lineKey(art: string, mrp: number) {
  return `${art}__${Math.round(mrp * 100)}`
}

// ─────────────────────────────────────────────────────────────────────────────
// SearchCombobox — identical to salesman-dashboard
// ─────────────────────────────────────────────────────────────────────────────

interface SearchComboboxProps<T> {
  id?: string
  label: string
  required?: boolean
  placeholder: string
  inputValue: string
  onInputChange: (v: string) => void
  onSelect: (item: T) => void
  onClear: () => void
  results: T[]
  loading: boolean
  renderOption: (item: T, active: boolean) => React.ReactNode
  getKey: (item: T) => string | number
  disabled?: boolean
  dropUp?: boolean
  /** Label for screen readers only (the placeholder says what to type). */
  hideLabel?: boolean
}

interface SearchComboboxHandle {
  focus: () => void
}

const SearchCombobox = forwardRef(function SearchComboboxInner<T>(
  {
    id, label, required, placeholder, inputValue, onInputChange,
    onSelect, onClear, results, loading, renderOption, getKey, disabled,
    dropUp = true, hideLabel = false,
  }: SearchComboboxProps<T>,
  ref: React.Ref<SearchComboboxHandle>,
) {
  const [open, setOpen] = useState(false)
  const [activeIdx, setActiveIdx] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const listId = useId()

  useImperativeHandle(ref, () => ({
    focus: () => { inputRef.current?.focus(); inputRef.current?.select() },
  }))

  useEffect(() => {
    function outside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [])

  useEffect(() => {
    if (!open || !listRef.current) return
    const activeEl = listRef.current.children[activeIdx] as HTMLElement | undefined
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' })
  }, [activeIdx, open])

  // The best match (index 0) sits next to the box: at the bottom of a list that opens upwards,
  // at the top of one that opens downwards. Keep it in view and the arrows moving the way they point.
  useEffect(() => {
    if (results.length > 0) {
      setActiveIdx(0)
      if (listRef.current) listRef.current.scrollTop = dropUp ? listRef.current.scrollHeight : 0
    }
  }, [results, dropUp])

  function handleKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open) {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { setOpen(true); e.preventDefault() }
      return
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      const away = (e.key === 'ArrowUp') === dropUp // moving away from the box = further down the results
      setActiveIdx(i => away ? Math.min(i + 1, results.length - 1) : Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = results[activeIdx]
      if (item) { onSelect(item); setOpen(false); inputRef.current?.blur() }
    } else if (e.key === 'Escape') {
      setOpen(false); inputRef.current?.blur()
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'block text-xs font-medium text-muted-foreground mb-1.5'}>
        {label}{required && <span className="text-red-500 ml-0.5">*</span>}
      </label>
      <div className="relative flex items-center">
        <svg className="absolute left-3 w-4 h-4 text-muted-foreground pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
        </svg>
        <input
          id={id}
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={open && results[activeIdx] ? `${listId}-${activeIdx}` : undefined}
          value={inputValue}
          placeholder={placeholder}
          autoComplete="off"
          disabled={disabled}
          onChange={e => { onInputChange(e.target.value); setOpen(true) }}
          onFocus={() => setOpen(true)}
          // Leaving the box (Tab, tap elsewhere, phone keyboard closed) closes its list. Picking from
          // the list and the clear button keep focus in the box, so they are not affected.
          onBlur={() => setOpen(false)}
          onKeyDown={handleKey}
          className={`w-full rounded-xl border border-border bg-background pl-9 pr-11 text-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50 disabled:cursor-not-allowed transition-colors ${hideLabel ? 'h-12' : 'py-2.5'}`}
        />
        {inputValue && !disabled && (
          <button
            type="button"
            aria-label="Clear"
            // Phones: a full-height tap area (the 16px icon alone was easy to miss), and the press
            // must not take focus from the box (the keyboard closing mid-tap lost the clear).
            onPointerDown={e => e.preventDefault()}
            onMouseDown={e => e.preventDefault()}
            onClick={() => { onClear(); setOpen(false) }}
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-xl text-muted-foreground hover:text-foreground"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>
      {open && (
        <ul
          id={listId}
          ref={listRef}
          role="listbox"
          aria-label={label}
          className={`absolute z-50 w-full rounded-xl border border-border bg-card shadow-xl overflow-hidden max-h-60 overflow-y-auto ${
            dropUp
              ? 'bottom-full mb-1 flex flex-col-reverse'
              : 'top-full mt-1'
          }`}
        >
          {loading && <li className="px-4 py-3 text-sm text-muted-foreground">Searching…</li>}
          {!loading && results.length === 0 && (
            <li className="px-4 py-3 text-sm text-muted-foreground">No results found</li>
          )}
          {!loading && results.map((item, i) => (
            <li
              key={getKey(item)}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === activeIdx}
              onMouseEnter={() => setActiveIdx(i)}
              onMouseDown={e => { e.preventDefault(); onSelect(item); setOpen(false); inputRef.current?.blur() }}
              className={`px-4 py-2.5 text-sm cursor-pointer transition-colors ${i === activeIdx ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
            >
              {renderOption(item, i === activeIdx)}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}) as <T>(props: SearchComboboxProps<T> & { ref?: React.Ref<SearchComboboxHandle> }) => React.ReactElement

/** Right-hand panel for things used now and then (box by hand, drafts). Esc or a tap outside closes it. */
function SidePanel({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  // Esc: <DialogKeys> (focus returns to the opener).
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <DialogKeys onClose={onClose} />
      <section role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}
        className="flex h-full w-full max-w-md flex-col border-l border-border bg-card shadow-2xl">
        <div className="flex items-center gap-3 border-b border-border px-5 py-4">
          <h2 className="flex-1 text-lg font-bold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-9 w-9 items-center justify-center rounded-lg border border-border hover:bg-muted">✕</button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">{children}</div>
      </section>
    </div>
  )
}

// ── Props ──────────────────────────────────────────────────────────────────────

export type DirectBillGenerated = GeneratedBill & {
  shopkeeperName: string
  shopkeeperPhone: string | null
  shopkeeperAddress: string | null
}

interface Props {
  vendors: BillingVendor[]
  /** Article numbers for manual-entry search combobox */
  articles?: string[]
  /**
   * Direct Billing mode (biller dashboard): every scan is saved to a server draft at once, so a
   * bill left by mistake stays as a draft. "Generate" creates the bill and takes its boxes out of
   * stock, then calls this.
   */
  onBillGenerated?: (data: DirectBillGenerated) => void
  /** Direct Billing: who can be named as the picker (owner, 23 Nov 2026: every Direct bill says who picked it). */
  pickers?: { id: string; name: string | null }[]
  /** Default bill discount and GST rates (Master → Bill template); a bill may change them. */
  rateDefaults?: BillRates
  /** Suppress the full-page chrome (header, sign-out) when embedded */
  embedded?: boolean
  /**
   * ⚡ Direct bill of an existing order (owner, 27 Nov 2026): the order's retailer is fixed, its
   * ordered pairs are shown against the scanned boxes, and the bill is made on that order.
   */
  orderId?: number
  /**
   * Direct Billing: "Bill on ORD-…" opens the order's own billing screen (owner, 9 Dec 2026) — the
   * boxes scanned here move onto the order first. Without it the button only marks the bill for the order.
   */
  onOpenOrder?: (order: { id: number; orderNumber: string; shopkeeperName: string }) => void
  /**
   * Admin Edit bill (owner, 1 Dec 2026): a billed bill opened here with everything on it. Boxes scanned
   * are reserved at once; boxes taken off and other changes apply only on "Save changes".
   */
  editOrderId?: number
  onBillEdited?: (data: AdminEditedBill) => void
  /** The admin threw the edit away (the bill stays as it was). */
  onEditDiscarded?: () => void
}

// ── Main Component ─────────────────────────────────────────────────────────────

export function BillingScannerPage({ vendors, articles = [], onBillGenerated, pickers = [], rateDefaults = DEFAULT_BILL_RATES, embedded, orderId, onOpenOrder, editOrderId, onBillEdited, onEditDiscarded }: Props) {
  const forOrder = orderId != null
  const isEdit = editOrderId != null

  // Guard: vendors may briefly be undefined during SSR/hydration
  const safeVendors = vendors ?? []

  // ── Vendor search ──────────────────────────────────────────────────────────
  const [skQuery, setSkQuery]               = useState('')
  const [selectedVendor, setSelectedVendor] = useState<BillingVendor | null>(null)
  // Direct Billing: who picked the goods (kept on this screen only; chosen again for a resumed draft).
  const [pickedBy, setPickedBy] = useState('')
  // Helpers when two or more people picked one bill (owner, 10 Dec 2026): each with the pairs written on
  // his boxes; the main picker (Picked by) gets the rest (lib/orders/picker-splits.ts).
  const [helpers, setHelpers] = useState<{ pickerId: string; pairs: string }[]>([])
  const helperPairs = helpers.reduce((t, h) => t + (Number(h.pairs) > 0 ? Math.floor(Number(h.pairs)) : 0), 0)
  // Total bundles (optional, owner 4 Dec 2026): saved on the bill, printed big for the tempo driver.
  // Kept on this screen only, like Picked by (not on the draft).
  const [bundles, setBundles] = useState('')
  const bundlesNum = cleanBundles(bundles)
  // Cartons next to the bundles (owner, 5 Dec 2026): printed as "7B/2K".
  const [cartons, setCartons] = useState('')
  const cartonsNum = cleanCartons(cartons)
  // Party balance / credit hold (payments, owner 22 Nov 2026): a held party needs an admin's "Allow".
  const credit = useCreditStatus((onBillGenerated || isEdit) && selectedVendor && !selectedVendor.id.startsWith('draft-') && !selectedVendor.id.startsWith('order-') ? { retailerId: selectedVendor.id } : null)
  const [allowHeld, setAllowHeld] = useState(false)
  useEffect(() => { setAllowHeld(false) }, [selectedVendor?.id])
  // The party's open orders (owner, 4 Dec 2026: too many orders, or one forgotten): "Bill on ORD-…"
  // bills that order instead of a new one beside it (rules: lib/billing/order-match.ts). 1 query per party.
  const partyId = onBillGenerated && !forOrder && !isEdit && selectedVendor && !/^(bill|draft|order)-/.test(selectedVendor.id) ? selectedVendor.id : null
  const [partyOrders, setPartyOrders] = useState<OpenPartyOrder[]>([])
  const [matchOrderId, setMatchOrderId] = useState<number | null>(null)
  /**
   * Bill on the party's open order: the bill takes the order's mark (owner, 15 Dec 2026: a Sai order
   * stays Sai in Direct bill); off again → the party's own type. A Cash order is billed from its own
   * screen as walk-in (a walk-in bill cannot be tied to an order here).
   */
  function chooseMatchOrder(o: OpenPartyOrder | null) {
    setMatchOrderId(o?.id ?? null)
    const start = billStartFor(o && o.billAs !== 'cash' ? o.billAs : null, selectedVendor?.taxType ?? null)
    setTaxType(start.taxType)
  }
  useEffect(() => {
    setPartyOrders([]); setMatchOrderId(null)
    if (!partyId) return
    let live = true
    getOpenOrdersForParty(partyId).then((r) => { if (live) setPartyOrders(r) }).catch(() => { /* a hint only */ })
    return () => { live = false }
  }, [partyId])
  // Bill type (owner, 23 Nov 2026): from the retailer, changeable for this bill.
  const [taxType, setTaxType] = useState<TaxType>('intra_state')
  // Bill discount / GST typed on this bill (owner, 24 Nov 2026); empty = the defaults.
  const [rateEdits, setRateEdits] = useState<RateEdits>({})
  // Walk-in customer: name only, without GST, pays at once (cash / UPI), bill discount typed.
  const [walkIn, setWalkIn] = useState(false)
  const [walkName, setWalkName] = useState('')
  const [walkPhone, setWalkPhone] = useState('')
  // Walk-in customers billed before (owner, 15 Dec 2026): loaded once when Walk-in is first used on this
  // screen (1 query), new walk-in bills added here without asking again.
  const [walkList, setWalkList] = useState<WalkInCustomer[] | null>(null)
  const walkListAsked = useRef(false)
  useEffect(() => {
    if (!walkIn || walkListAsked.current) return
    walkListAsked.current = true
    getWalkInCustomers().then(setWalkList).catch(() => { walkListAsked.current = false })
  }, [walkIn])
  /** Phone typed: a known number fills the name when it is still empty. */
  function changeWalkPhone(v: string) {
    setWalkPhone(v)
    const c = !walkName.trim() && walkList ? walkInByPhone(walkList, v) : null
    if (c) setWalkName(c.name)
  }
  const [walkPaid, setWalkPaid] = useState<'cash' | 'upi' | ''>('')
  const [walkDisc, setWalkDisc] = useState('0')
  // Round amount the walk-in customer paid (owner, 10 Dec 2026): becomes the bill total; empty = as worked out.
  const [walkRecv, setWalkRecv] = useState('')
  function chooseVendor(v: BillingVendor | null) {
    setSelectedVendor(v)
    setSkQuery(v?.name ?? '')
    setTaxType(v?.taxType ?? 'intra_state')
  }
  function toggleWalkIn(on: boolean) {
    setWalkIn(on)
    if (on) chooseVendor(null)
    else { setWalkName(''); setWalkPhone(''); setWalkPaid(''); setWalkDisc('0'); setWalkRecv('') }
    // ⚡ An order billed as walk-in (a Cash order, owner 10 Dec 2026): its name and phone, paid cash;
    // back off walk-in → the order's party again.
    const o = orderRef.current?.order
    if (o && on) { setWalkName(o.shopkeeperName); setWalkPhone(o.shopkeeperPhone ?? ''); setWalkPaid('cash') }
    if (o && !on) chooseVendor(vendorOfOrder(o))
  }

  const skResults = useMemo<BillingVendor[]>(() => {
    if (!skQuery.trim()) return safeVendors.slice(0, 20)
    return fuzzyFilter(
      safeVendors,
      skQuery,
      v => [v.name, v.code, v.phone, v.address],
    ).slice(0, 20)
  }, [skQuery, safeVendors])

  // ── Bill lines ─────────────────────────────────────────────────────────────
  const [billLines, setBillLines] = useState<BillLine[]>([])
  // Synchronous copy, so rapid scans see each other before React re-renders.
  const billLinesRef = useRef<BillLine[]>([])
  function commitLines(next: BillLine[]) { billLinesRef.current = next; setBillLines(next) }

  // ── Direct Billing drafts (server) ─────────────────────────────────────────
  const directBill = !!onBillGenerated || isEdit
  const [draftId, setDraftId] = useState<number | null>(null)
  const draftIdRef = useRef<number | null>(null)
  const draftPromiseRef = useRef<Promise<number> | null>(null)
  const [drafts, setDrafts] = useState<DraftSummary[]>([])
  const [pendingScans, setPendingScans] = useState(0)

  function refreshDrafts() {
    if (!directBill || forOrder || isEdit) return
    getOpenDirectBillDrafts().then(setDrafts).catch(() => {})
  }
  useEffect(() => {
    refreshDrafts()
  }, [])

  // ── ⚡ Direct bill of an order: the order, its lines and its draft (left open = carried on) ──
  const [order, setOrder] = useState<OrderForDirectBill | null>(null)
  // For the scan handlers (called from the camera loop): the order's article notes and lines.
  const orderRef = useRef<OrderForDirectBill | null>(null)
  useEffect(() => { orderRef.current = order }, [order])
  /** The order's note asks for one MRP of this article and this is another (owner, 3 Dec 2026). */
  const orderMrpWarning = (art: string, mrp: number) =>
    orderRef.current ? mrpWarning(orderRef.current.order.articleNotes, orderRef.current.items, art, mrp) : null
  /** What this box is for the order (on it, size change, colour change, not on it), for the scan line. */
  const orderBoxVerdict = (lines: BillLine[], raw: string): { ok: boolean; kind: BoxVerdict['kind']; text: string } | null => {
    const o = orderRef.current
    const b = readBoxLabel(raw)
    if (!o || !b.ok) return null
    const v = checkBox(o.items, boxesOf(lines), { articleCode: b.box.articleCode, sizeLabel: b.box.sizeLabel, colourCode: b.box.colourCode })
    const where = (colour: string) => `size ${b.box.sizeLabel}${colour ? ` ${colour}` : ''}`
    switch (v.kind) {
      case 'ok': return { ok: true, kind: v.kind, text: `On the order: ${where(v.colour)} ${v.got} of ${v.ordered}${v.got >= v.ordered ? ' ✓' : ''}` }
      case 'more': return { ok: false, kind: v.kind, text: `More than ordered: ${where(v.colour)}, ordered ${v.ordered}` }
      case 'size': return { ok: false, kind: v.kind, text: `Size change: ordered ${v.colour ? `${v.colour} ` : ''}size ${v.orderedSizes.join(', ')} — this box is ${b.box.sizeLabel}` }
      case 'colour': return { ok: false, kind: v.kind, text: `Colour change: ordered ${v.orderedColours.filter(Boolean).join(', ') || 'another colour'} — this box is ${b.box.colourCode || 'no colour'}` }
      case 'notOrdered': return { ok: false, kind: v.kind, text: 'Not on the order' }
    }
  }
  const [orderError, setOrderError] = useState('')
  function vendorOfOrder(o: OrderForDirectBill['order']): BillingVendor {
    return {
      id: o.retailerId ?? `order-${o.id}`, name: o.shopkeeperName, code: null,
      phone: o.shopkeeperPhone, address: o.shopkeeperAddress, taxType: o.taxType ?? 'intra_state',
    }
  }
  const orderVendor = useMemo<BillingVendor | null>(() => order ? vendorOfOrder(order.order) : null, [order])
  useEffect(() => {
    if (orderId == null) return
    let live = true
    openDirectBillForOrder(orderId).then((r) => {
      if (!live) return
      setOrder(r)
      orderRef.current = r
      draftIdRef.current = r.draftId
      draftPromiseRef.current = Promise.resolve(r.draftId)
      setDraftId(r.draftId)
      applyDraft(r.draft, false)
      // The bill opens as the order is marked (owner, 10 Dec 2026; lib/orders/bill-as.ts): Shayona = the
      // party's GST type, Sai = without GST, Cash = walk-in. The biller can still change it.
      const start = billStartFor(r.order.billAs, r.order.taxType)
      if (start.walkIn) toggleWalkIn(true)
      else { chooseVendor(vendorOfOrder(r.order)); setTaxType(start.taxType) }
      // The biller names who picked it from the box (owner, 7 Dec 2026): no picker carried from the order.
      setPickedBy('')
      setHelpers([])
      if (r.draft.scans.length) showSuccess(`Carried on: ${r.draft.scans.length} box(es) already scanned for this order`)
    }).catch((e) => { if (live) setOrderError(errMsg(e)) })
    return () => { live = false }
  }, [orderId]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Admin Edit bill: the billed bill, its boxes and hand pairs, and the edit's draft (owner, 1 Dec 2026) ──
  const [editInfo, setEditInfo] = useState<BillEditInfo | null>(null)
  const [editError, setEditError] = useState('')
  /** Bill no. box on Edit bill (owner, 15 Dec 2026): sent only when changed. */
  const [editBillNo, setEditBillNo] = useState('')
  const typedBillNo = editInfo && editBillNo.trim().toUpperCase() !== editInfo.billNo.toUpperCase() ? editBillNo.trim() : undefined
  /** Boxes on the bill when the edit opened (labels). Taking one off is only marked until Save. */
  const onBillRef = useRef<Set<string>>(new Set())
  const [removedOnBill, setRemovedOnBill] = useState<string[]>([])
  const removedOnBillRef = useRef<string[]>([])
  function setRemoved(next: string[]) { removedOnBillRef.current = next; setRemovedOnBill(next) }
  useEffect(() => {
    if (editOrderId == null) return
    let live = true
    openAdminBillEditor(editOrderId).then((r) => {
      if (!live) return
      const b = r.bill
      setEditInfo(b)
      setEditBillNo(b.billNo)
      onBillRef.current = new Set(r.onBill.map((x) => x.raw))
      setRemoved([])
      draftIdRef.current = r.draft.id
      draftPromiseRef.current = Promise.resolve(r.draft.id)
      setDraftId(r.draft.id)
      // The boxes on the bill, then the boxes scanned in this edit and the pairs added by hand.
      applyDraft({ ...r.draft, scans: [...r.onBill.map((x, i) => ({ id: -1 - i, clientEventId: '', raw: x.raw, articleCode: x.articleCode, mrp: x.mrp, inStock: x.inStock })), ...r.draft.scans] }, false)
      if (b.walkIn) {
        toggleWalkIn(true)
        setWalkName(b.walkIn.name); setWalkPhone(b.walkIn.phone); setWalkPaid(b.walkIn.paidMode); setWalkDisc(String(b.walkIn.discountPct))
        setWalkRecv(b.walkIn.receivedRupees == null ? '' : String(b.walkIn.receivedRupees))
      } else {
        // An edit left open may already have another party chosen (saved on its draft).
        const moved = r.resumed && r.draft.shopkeeperName && r.draft.shopkeeperName !== b.shopkeeperName ? safeVendors.find((v) => v.name === r.draft.shopkeeperName) : undefined
        chooseVendor(moved ?? safeVendors.find((v) => v.id === b.retailerId)
          ?? { id: b.retailerId ?? `bill-${b.orderId}`, name: b.shopkeeperName, code: null, phone: b.shopkeeperPhone, address: b.shopkeeperAddress, taxType: b.taxType })
        if (!moved) setTaxType(b.taxType)
      }
      // The bill's own discount and GST rates (kept, whatever the Master defaults are now).
      setRateEdits({ discountPct: String(b.rates.discountPct), cgstPct: String(b.rates.cgstPct), sgstPct: String(b.rates.sgstPct), igstPct: String(b.rates.igstPct) })
      setPickedBy(b.pickerId ?? '')
      setHelpers(b.helpers.map((x) => ({ pickerId: x.pickerId, pairs: String(x.pairs) })))
      setBundles(b.bundles ? String(b.bundles) : '')
      setCartons(b.cartons ? String(b.cartons) : '')
      showSuccess(r.resumed && r.draft.scans.length
        ? `Carried on: the edit left open has ${r.draft.scans.length} new box(es) scanned.`
        : `Editing bill ${b.billNo}. Nothing changes until you tap Save changes.`)
    }).catch((e) => { if (live) setEditError(errMsg(e)) })
    return () => { live = false }
  }, [editOrderId])

  /**
   * Take boxes off the bill. In an edit, a box that was on the bill is only marked (applied on Save);
   * a box scanned on this screen is freed on the server at once.
   */
  async function takeOffBoxes(raws: string[]): Promise<void> {
    const marked = isEdit ? raws.filter((r) => onBillRef.current.has(r)) : []
    const scanned = raws.filter((r) => !marked.includes(r))
    if (directBill && draftIdRef.current && scanned.length) await removeFromDirectBill(draftIdRef.current, scanned)
    if (marked.length) setRemoved([...removedOnBillRef.current, ...marked.filter((r) => !removedOnBillRef.current.includes(r))])
  }

  /** The server draft for this bill, created on first need (one request even if called twice). */
  function ensureDraft(): Promise<number> {
    if (draftIdRef.current) return Promise.resolve(draftIdRef.current)
    if (isEdit) return Promise.reject(new Error(editError || 'The bill is still loading.'))
    if (!draftPromiseRef.current) {
      draftPromiseRef.current = (orderId != null ? openDirectBillForOrder(orderId).then((r) => r.draftId) : startDirectBillDraft({}))
        .then((id) => { draftIdRef.current = id; setDraftId(id); return id })
        .catch((e) => { draftPromiseRef.current = null; throw e })
    }
    return draftPromiseRef.current
  }

  function dropBox(key: string, raw: string) {
    commitLines(billLinesRef.current
      .map((l) => (l.key === key ? { ...l, qty: l.qty - 1, boxCodes: l.boxCodes.filter((c) => c !== raw), notInStock: Math.min(l.notInStock, l.qty - 1) } : l))
      .filter((l) => l.qty > 0))
  }

  async function persistScan(key: string, raw: string, art: string) {
    setPendingScans((n) => n + 1)
    try {
      const id = await ensureDraft()
      const out = await scanIntoDirectBill(id, raw, newUuid())
      if (out.status === 'added') {
        if (!out.inStock) {
          commitLines(billLinesRef.current.map((l) => (l.key === key ? { ...l, notInStock: l.notInStock + 1 } : l)))
        }
        if (out.master.status !== 'known') noteNewArticle(raw, art, out.master, out.canCreateArticle)
        else if (!out.inStock) showWarning(`${art}: this box was not scanned into stock — it will go out as Unscanned dispatch.`)
      } else {
        dropBox(key, raw)
        showWarning(out.message)
        if (out.status === 'on_other_bill') playAlreadyScanned()
      }
    } catch (e) {
      dropBox(key, raw)
      showError(`Scan not saved (${errMsg(e)}) — scan the box again.`)
    } finally {
      setPendingScans((n) => n - 1)
    }
  }

  // ── New article detection (same form as the warehouse scanner) ────────────
  // The box is already on the bill. If its article/colour is not in the master, an admin gets the
  // New Article form (adds it to the master only; no stock scan); a biller gets a warning and the
  // box appears in Master → Articles → Missing articles. Asked once per article/colour per bill.
  const [articleDialog, setArticleDialog] = useState<{ rawQr: string; parsed: ParsedQr; mode: 'unknown' | 'new_colour'; existingName?: string } | null>(null)
  const articleDialogRef = useRef(false)
  const articleNotedRef = useRef<Set<string>>(new Set())

  function noteNewArticle(raw: string, art: string, master: Exclude<MasterMatch, { status: 'known' }>, canCreate: boolean) {
    const parsed = parseQr(raw)
    const key = `${parsed.articleCode}|${parsed.colorCode}`
    if (articleNotedRef.current.has(key)) return
    articleNotedRef.current.add(key)
    playNewArticle()
    if (canCreate && !articleDialogRef.current) {
      articleDialogRef.current = true
      scanPausedRef.current = true
      setArticleDialog({ rawQr: raw, parsed, mode: master.status, existingName: master.status === 'new_colour' ? master.artName : undefined })
      return
    }
    showWarning(master.status === 'new_colour'
      ? `${art}: new colour, not in the article master. It stays on the bill; an admin can add it in Master → Articles → Missing articles.`
      : `${art}: new article, not in the article master. It stays on the bill; an admin can add it in Master → Articles → Missing articles.`)
  }

  function closeArticleDialog(linked: boolean) {
    articleDialogRef.current = false
    setArticleDialog(null)
    if (linked) showSuccess('Article added to the master.')
    setTimeout(() => { if (!articleDialogRef.current) scanPausedRef.current = false }, 800)
  }

  function resetLocal() {
    articleNotedRef.current = new Set()
    commitLines([])
    setTouched({})
    // An order keeps its retailer; the picker is always chosen on the bill (7 Dec 2026).
    if (forOrder) { chooseVendor(orderVendor); setPickedBy('') }
    else { chooseVendor(null); setPickedBy('') }
    setHelpers([])
    setBundles('')
    setCartons('')
    setMatchOrderId(null)
    toggleWalkIn(false)
    // ⚡ Order: start again as it is marked (a Sai order stays Sai; owner, 15 Dec 2026).
    const om = forOrder ? orderRef.current?.order : undefined
    if (om) { const start = billStartFor(om.billAs, om.taxType); if (start.walkIn) toggleWalkIn(true); else setTaxType(start.taxType) }
    setRateEdits({})
    setLineDiscPct(30)
    setOwnDisc({})
    draftIdRef.current = null
    draftPromiseRef.current = null
    setDraftId(null)
    refreshDrafts()
  }

  async function resumeDraft(id: number) {
    if (pendingScans > 0) { showWarning('Still saving scans — try again in a moment.'); return }
    try {
      const d = await openDirectBillDraft(id)
      draftIdRef.current = id
      draftPromiseRef.current = Promise.resolve(id)
      setDraftId(id)
      applyDraft(d, true)
      showSuccess(`Draft resumed: ${d.scans.length} boxes`)
    } catch (e) {
      showError(errMsg(e))
      refreshDrafts()
    }
  }

  /** Put a saved draft on the screen: its boxes and hand-typed lines, retailer and discount. */
  function applyDraft(d: DraftDetail, setVendor: boolean) {
    {
      const id = d.id
      const lines: BillLine[] = []
      // Saved order of scans: the line scanned last shows first on screen.
      const ranks: Record<string, number> = {}
      let seq = 0
      const handDisc: Record<string, number> = {} // other-brand hand lines keep their own % (split bills)
      const put = (art: string, mrp: number, division: string, qty: number, raw: string | null, inStock: boolean) => {
        const key = lineKey(art, mrp)
        ranks[key] = ++seq
        let l = lines.find((x) => x.key === key)
        if (!l) { l = { key, artNumber: art, mrp, division, qty: 0, boxCodes: [], notInStock: 0, hand: [] }; lines.push(l) }
        l.qty += qty
        if (raw) { l.boxCodes.push(raw); if (!inStock) l.notInStock++ }
      }
      for (const sc of d.scans) {
        const p = isValidWarehouseQr(sc.raw) ? parseQr(sc.raw) : null
        put(p?.articleCode || sc.articleCode, p?.mrp ?? sc.mrp ?? 0, p?.division ?? '', 1, sc.raw, sc.inStock)
      }
      for (const m of d.manualLines) {
        put(m.artNumber, m.mrp, '', m.qty, null, true)
        const l = lines.find(x => x.key === lineKey(m.artNumber, m.mrp))
        if (l) {
          l.hand = addHand(l.hand, m.size ?? '', m.colour ?? '', m.qty)
          if (m.brand) l.brand = m.brand
          if (m.disc != null) handDisc[lineDiscKey(m.artNumber, m.mrp)] = m.disc
        }
      }
      setTouched(ranks)
      commitLines(lines)
      if (setVendor) {
        const v = safeVendors.find((x) => x.name === d.shopkeeperName)
          ?? (d.shopkeeperName ? { id: `draft-${id}`, name: d.shopkeeperName, code: null, phone: d.shopkeeperPhone, address: d.shopkeeperAddress, taxType: 'intra_state' as const } : null)
        if (v) toggleWalkIn(false)
        chooseVendor(v)
      }
      setLineDiscPct(d.lineDiscPct)
      setOwnDisc({ ...(d.lineDiscounts ?? {}), ...handDisc })
    }
  }

  async function discardDraftById(id: number) {
    if (!(await askConfirm({ message: 'Discard this draft? Its boxes are freed; nothing is billed.', confirmLabel: 'Discard draft', destructive: true }))) return
    try {
      await discardDirectBillDraft(id)
      if (draftIdRef.current === id) resetLocal()
      else refreshDrafts()
    } catch (e) { showError(errMsg(e)) }
  }

  // ── Camera / scan refs ─────────────────────────────────────────────────────
  const videoRef            = useRef<HTMLVideoElement>(null)
  const canvasRef           = useRef<HTMLCanvasElement>(null)
  const scanCanvasRef       = useRef<HTMLCanvasElement | null>(null)
  const streamRef           = useRef<MediaStream | null>(null)
  const flashlightStreamRef = useRef<MediaStream | null>(null)
  const lastScanTimeRef     = useRef<number>(0)
  const scanningRef         = useRef(false)
  const scanPausedRef       = useRef(false)
  const scanBusyRef         = useRef(false)
  const fileInputRef        = useRef<HTMLInputElement>(null)

  const [isCameraActive, setIsCameraActive]     = useState(false)
  const [isFlashlightOn, setIsFlashlightOn]     = useState(false)
  const [qrDetected, setQrDetected]             = useState(false)
  const [uploadProcessing, setUploadProcessing] = useState(false)
  // ── Scan box: USB / Bluetooth scanners type the code + Enter. The Scan box keeps the cursor;
  // keys typed while nothing has the cursor are sent to it, so a scan is never lost.
  const scanInputRef = useRef<HTMLInputElement>(null)
  const [scanValue, setScanValue] = useState('')
  const [scanFocused, setScanFocused] = useState(false)
  const [lastAdded, setLastAdded] = useState<{ key: string; raw: string } | null>(null)
  function focusScan() { setTimeout(() => scanInputRef.current?.focus({ preventScroll: true }), 30) }
  function submitScan() {
    const code = scanValue.trim()
    setScanValue('')
    if (code) handleQrDecode(code)
  }
  // Keys typed while no text box has the cursor go to the Scan box (only while it is on screen).
  // It also tells the shortcut system this is a billing screen: plain-key shortcuts are off.
  useScanForwarder(scanInputRef, ch => setScanValue(v => v + ch), () => articleDialogRef.current)
  // On a computer the Scan box has the cursor from the start.
  // (The panel can mount hidden behind a tab: focus it again when it becomes visible.)
  useEffect(() => {
    if (window.matchMedia('(pointer: coarse)').matches) return
    focusScan()
    const input = scanInputRef.current
    if (!input || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting) && (document.activeElement === document.body || !document.activeElement)) focusScan()
    })
    io.observe(input)
    return () => io.disconnect()
  }, [])

  // ── Banners ────────────────────────────────────────────────────────────────
  const [lastResult, setLastResult] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null)

  // ── Manual entry ───────────────────────────────────────────────────────────
  const [draftsOpen, setDraftsOpen] = useState(false)
  const [handOpen, setHandOpen] = useState(false)
  const closeHand = useCallback(() => { setHandOpen(false); focusScan() }, [])
  const closeDrafts = useCallback(() => { setDraftsOpen(false); focusScan() }, [])
  const [manualArt, setManualArt] = useState('')
  const [manualMrp, setManualMrp] = useState('')
  const [manualQty, setManualQty] = useState<number | ''>(1)
  const [manualSize, setManualSize] = useState('')
  const [manualColour, setManualColour] = useState('')
  // Brand of a box added by hand: '' = from the article master; '__new__' = typed below.
  const [manualBrand, setManualBrand] = useState('')
  const [newBrand, setNewBrand] = useState('')

  // Article search for manual entry
  const [artQuery, setArtQuery] = useState('')
  const [artSelected, setArtSelected] = useState(false)

  const artResults = useMemo(() => {
    if (!artQuery.trim()) return articles.slice(0, 20)
    return fuzzyFilter(articles, artQuery, a => [a]).slice(0, 20)
  }, [artQuery, articles])

  // ── Bill number — timestamp-based (YYMMDDHHmmss), no state needed ─────────

  // ── Delete confirm ─────────────────────────────────────────────────────────
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)

  // ── Cleanup ────────────────────────────────────────────────────────────────
  useEffect(() => {
    return () => {
      scanningRef.current = false
      if (flashlightStreamRef.current) flashlightStreamRef.current.getTracks().forEach(t => t.stop())
    }
  }, [])

  // ── Banner helpers ─────────────────────────────────────────────────────────

  function showSuccess(msg: string) { setLastResult({ tone: 'ok', text: msg }) }
  function showWarning(msg: string) { setLastResult({ tone: 'warn', text: msg }) }
  function showError(msg: string) { setLastResult({ tone: 'err', text: msg }) }

  // ── Undo / one box less ────────────────────────────────────────────────────
  async function undoLastScan() {
    const last = lastAdded
    if (!last) return
    setLastAdded(null)
    try { await takeOffBoxes([last.raw]) }
    catch (e) { showError(`Could not undo: ${errMsg(e)}`); return }
    dropBox(last.key, last.raw)
    showWarning('Last scan removed from the bill.')
    focusScan()
  }

  /** One box less on a line: a box added by hand first, else the last scanned box (freed on the server). */
  async function decrementLine(key: string) {
    const line = billLinesRef.current.find(l => l.key === key)
    if (!line) return
    if (line.hand.length) {
      // A box added by hand goes first (the last one added).
      const last = line.hand.length - 1
      const hand = line.hand.map((h, n) => (n === last ? { ...h, qty: h.qty - 1 } : h)).filter(h => h.qty > 0)
      commitLines(billLinesRef.current.map(l => (l.key === key ? { ...l, qty: l.qty - 1, hand } : l)).filter(l => l.qty > 0))
      return
    }
    const raw = line.boxCodes[line.boxCodes.length - 1]
    try { await takeOffBoxes([raw]) }
    catch (e) { showError(`Could not remove: ${errMsg(e)}`); return }
    if (lastAdded?.raw === raw) setLastAdded(null)
    dropBox(key, raw)
  }

  // ── Bill line management ───────────────────────────────────────────────────

  // When each line was last added to: the bill on screen shows the most recent scan first (owner, 21 Nov 2026).
  const [touched, setTouched] = useState<Record<string, number>>({})
  const touchSeq = useRef(1_000_000)
  function touchLine(key: string) { const seq = ++touchSeq.current; setTouched(t => ({ ...t, [key]: seq })) }

  function addScannedBox(art: string, mrp: number, division: string, rawQr: string) {
    const key = lineKey(art, mrp)
    const boxCode = rawQr.split('-').pop() ?? rawQr
    const prev = billLinesRef.current
    if (prev.some(l => l.boxCodes.some(c => (c.split('-').pop() ?? c) === boxCode))) {
      showWarning(`Box already scanned: ${art}`)
      playAlreadyScanned()
      return
    }
    // Edit bill: a box taken off the bill and scanned again simply goes back on (nothing to save yet).
    const back = isEdit ? removedOnBillRef.current.find(r => (r.split('-').pop() ?? r) === boxCode) : undefined
    const raw = back ?? rawQr
    if (back) setRemoved(removedOnBillRef.current.filter(r => r !== back))
    const existing = prev.find(l => l.key === key)
    // ⚡ Order: is this box on the order? Said at once (owner, 4 Dec 2026), checked before it is added.
    const orderSays = back ? null : orderBoxVerdict(prev, raw)
    commitLines(existing
      ? prev.map(l => l.key === key ? { ...l, qty: l.qty + 1, boxCodes: [...l.boxCodes, raw] } : l)
      : [...prev, { key, artNumber: art, mrp, division, qty: 1, boxCodes: [raw], notInStock: 0, hand: [] }])
    const added = back ? `Back on the bill: ${art} @ ₹${mrp.toFixed(2)}` : existing ? `+1 box: ${art} @ ₹${mrp.toFixed(2)} (now ${(existing.qty + 1)} boxes)` : `Added: ${art} @ ₹${mrp.toFixed(2)}`
    setLastAdded({ key, raw })
    touchLine(key)
    // Still on the bill; the biller decides (Undo takes it off).
    const mrpWarn = back ? null : orderMrpWarning(art, mrp)
    const warn = [orderSays && !orderSays.ok ? orderSays.text : '', mrpWarn ?? ''].filter(Boolean)
    // Own sound per mistake (owner, 5 Dec 2026): wrong colour, else wrong pair (size / not ordered / more / MRP).
    if (warn.length) { showWarning(`${added} · ${warn.join(' · ')}`); if (orderSays?.kind === 'colour') playWrongColour(); else playWrongPair() }
    else { showSuccess(orderSays ? `${added} · ${orderSays.text}` : added); playScanOk() }
    if (directBill && !back) void persistScan(key, raw, art)
  }

  function addManualLine(art: string, mrp: number, division: string, qty: number, size = '', colour = '', brand = '') {
    const key = lineKey(art, mrp)
    const prev = billLinesRef.current
    const existing = prev.find(l => l.key === key)
    commitLines(existing
      ? prev.map(l => l.key === key ? { ...l, qty: l.qty + qty, hand: addHand(l.hand, size, colour, qty), ...(brand ? { brand } : {}) } : l)
      : [...prev, { key, artNumber: art, mrp, division, qty, boxCodes: [], notInStock: 0, hand: [{ size, colour, qty }], ...(brand ? { brand } : {}) }])
    touchLine(key)
    const mrpWarn = orderMrpWarning(art, mrp)
    if (mrpWarn) showWarning(`Added ${qty}× ${art} @ ₹${mrp.toFixed(2)} · ${mrpWarn}`)
    else showSuccess(`Added ${qty}× ${art} @ ₹${mrp.toFixed(2)}`)
  }

  async function removeLine(key: string) {
    setDeleteTarget(null)
    const line = billLinesRef.current.find(l => l.key === key)
    if (line && line.boxCodes.length) {
      try { await takeOffBoxes(line.boxCodes) }
      catch (e) { showError(`Could not remove: ${errMsg(e)}`); return }
    }
    commitLines(billLinesRef.current.filter(l => l.key !== key))
  }

  async function clearBill() {
    setDeleteTarget(null)
    // Direct Billing: "Clear All" discards the saved draft and frees its boxes.
    // Edit bill: throws the edit away (boxes scanned in it are freed); the bill stays as it was.
    if (directBill && draftIdRef.current) {
      try { await discardDirectBillDraft(draftIdRef.current) }
      catch (e) { showError(`Could not clear: ${errMsg(e)}`); return }
      if (isEdit) { onEditDiscarded?.(); return }
      resetLocal()
      return
    }
    commitLines([])
  }

  // ── QR decode → bill ───────────────────────────────────────────────────────

  function handleQrDecode(raw: string) {
    if (articleDialogRef.current) {
      showWarning('Finish or close the New Article form first, then scan again.')
      return
    }
    if (!isValidWarehouseQr(raw)) {
      showWarning('QR code format not recognised — only warehouse box QR codes are accepted.')
      return
    }
    const p = parseQr(raw)
    addScannedBox(p.articleCode, p.mrp, p.division, raw)
  }

  // ── Camera helpers ─────────────────────────────────────────────────────────

  const startCamera = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      })
      if (!videoRef.current) { stream.getTracks().forEach(t => t.stop()); return }
      videoRef.current.srcObject = stream
      streamRef.current = stream
      setIsCameraActive(true)
      scanningRef.current = true
      const video = videoRef.current
      const startLoop = () => scanLoop(video)
      if (video.readyState >= 2) startLoop()
      else video.addEventListener('loadeddata', startLoop, { once: true })
    } catch {
      showError('Camera permission denied or unavailable.')
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function stopCamera() {
    scanningRef.current = false
    if (streamRef.current) { streamRef.current.getTracks().forEach(t => t.stop()); streamRef.current = null }
    setIsCameraActive(false)
  }

  function scanLoop(video: HTMLVideoElement) {
    if (!scanningRef.current) return
    if (video.videoWidth === 0 || video.videoHeight === 0) { requestAnimationFrame(() => scanLoop(video)); return }
    if (scanPausedRef.current) { requestAnimationFrame(() => scanLoop(video)); return }

    const now = performance.now()
    if (now - lastScanTimeRef.current < SCAN_INTERVAL_MS) { requestAnimationFrame(() => scanLoop(video)); return }
    lastScanTimeRef.current = now

    // The phone's own QR reader where there is one (fast, full picture), else jsQR (readVideoQr).
    if (scanBusyRef.current) { requestAnimationFrame(() => scanLoop(video)); return }
    scanBusyRef.current = true
    void readVideoQr(video, scanCanvasRef).then(raw => {
      scanBusyRef.current = false
      if (!raw || !scanningRef.current || scanPausedRef.current) return
      scanPausedRef.current = true; setQrDetected(true)
      // Stays paused while the New Article form is open.
      setTimeout(() => { if (!articleDialogRef.current) scanPausedRef.current = false; setQrDetected(false) }, 2000)
      handleQrDecode(raw)
    }, () => { scanBusyRef.current = false })
    requestAnimationFrame(() => scanLoop(video))
  }

  async function toggleFlashlight() {
    if (!isFlashlightOn) {
      try {
        let track: MediaStreamTrack | undefined
        if (streamRef.current) { track = streamRef.current.getVideoTracks()[0] }
        else {
          const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
          flashlightStreamRef.current = s; track = s.getVideoTracks()[0]
        }
        if (!track) return
        await track.applyConstraints({ advanced: [{ torch: true } as MediaTrackConstraintSet] })
        setIsFlashlightOn(true)
      } catch {
        if (flashlightStreamRef.current) { flashlightStreamRef.current.getTracks().forEach(t => t.stop()); flashlightStreamRef.current = null }
        showWarning('Flashlight not supported on this device.')
      }
    } else {
      const track = (streamRef.current ?? flashlightStreamRef.current)?.getVideoTracks()[0]
      if (track) track.applyConstraints({ advanced: [{ torch: false } as MediaTrackConstraintSet] }).catch(() => {})
      if (flashlightStreamRef.current) { flashlightStreamRef.current.getTracks().forEach(t => t.stop()); flashlightStreamRef.current = null }
      setIsFlashlightOn(false)
    }
  }

  async function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp']
    if (!allowed.includes(file.type)) { showError('Invalid image file type.'); if (fileInputRef.current) fileInputRef.current.value = ''; return }
    setUploadProcessing(true)
    try {
      const raw = await decodeQrImage(file)
      if (!raw) { showError('No QR code found in image.'); return }
      handleQrDecode(raw)
    } catch { showError('Could not process image.') }
    finally { setUploadProcessing(false); if (fileInputRef.current) fileInputRef.current.value = '' }
  }

  // ── Manual entry submit ────────────────────────────────────────────────────

  function handleManualAdd(e: React.FormEvent) {
    e.preventDefault()
    const art = manualArt.trim().toUpperCase()
    const mrp = parseFloat(manualMrp) || 0
    const qty = Number(manualQty) || 1
    if (!art) { showError('Article number is required.'); return }
    const brand = manualBrand === '__new__' ? cleanBrand(newBrand) : manualBrand
    if (manualBrand === '__new__' && !brand) { showError('Type the brand name.'); return }
    addManualLine(art, mrp, '', qty, manualSize.trim().toUpperCase(), manualColour.trim().toUpperCase(), brand)
    setManualBrand('')
    setNewBrand('')
    setManualQty(1)
    setManualSize('')
    setManualColour('')
    setManualArt('')
    setArtQuery('')
    setArtSelected(false)
  }

  // On screen: most recently scanned / added line first; lines from a reopened draft follow, newest first.
  // (The printed bill keeps its article order.)
  const recentLines = useMemo(() => billLines
    .map((line, i) => ({ line, rank: touched[line.key] ?? i }))
    .sort((a, b) => b.rank - a.rank)
    .map(x => x.line), [billLines, touched])

  // ── Print (and optionally persist to DB as emergency bill) ─────────────────

  const [isSaving, setIsSaving] = useState(false)
  // Standalone billing prints here: load the Bill template once (Direct Billing prints from Receipts).
  const [billTemplate, setBillTemplate] = useState<BillTemplate | undefined>(undefined)
  useEffect(() => { if (!onBillGenerated) getBillTemplate().then(setBillTemplate).catch(() => {}) }, [onBillGenerated])

  async function handlePrint() {
    if (!selectedVendor && !walkIn) { showError('Please select a vendor first.'); return }
    if (billLines.length === 0) { showError('No items scanned yet.'); return }

    // Build MrpLine[] from billLines (each BillLine already has artNumber + mrp + qty)
    const lines = billLines.map(l => ({ artNumber: l.artNumber, mrp: l.mrp, qty: l.qty, disc: rowDisc(l) }))

    // Helpers (two or more pickers): checked here too, so the biller hears it before saving.
    const helpersOut = helpers.map(h => ({ pickerId: h.pickerId, pairs: Math.floor(Number(h.pairs)) }))
    if (directBill && helpersOut.length) {
      if (!pickedBy) { showError('Choose the main picker first (Picked by).'); return }
      if (helpersOut.some(h => !h.pickerId)) { showError('Choose who helped, or take the helper off.'); return }
      if (helpersOut.some(h => !(h.pairs > 0))) { showError('Type the pairs each helper picked.'); return }
      const billPairs = billLines.reduce((t, l) => t + l.qty, 0)
      if (helperPairs >= billPairs) { showError(`Helpers have ${helperPairs} pairs but the bill has ${billPairs}. The main picker must keep some.`); return }
    }

    // Admin Edit bill: everything on the screen goes onto the bill (same date) in one save.
    if (isEdit) {
      if (pendingScans > 0) { showWarning('Still saving scans — try again in a moment.'); return }
      if (!editBillNo.trim()) { showError('Type the bill no., or put the old one back.'); return }
      setIsSaving(true)
      try {
        const id = await ensureDraft()
        const remove = removedOnBillRef.current
        const no = typedBillNo !== undefined ? { billNo: typedBillNo } : {}
        const retailerId = selectedVendor && !/^(bill|draft|order)-/.test(selectedVendor.id) ? selectedVendor.id : undefined
        const res = await saveAdminBillEditor(id, draftHeader(), walkIn
          ? { pickerId: pickedBy, helpers: helpersOut, walkIn: { name: walkName.trim(), phone: walkPhone.trim(), paidMode: walkPaid as 'cash' | 'upi', discountPct: walkDiscNum, receivedRupees: walkRecvUse }, remove, bundles: bundlesNum, cartons: cartonsNum, ...no }
          : { pickerId: pickedBy, helpers: helpersOut, retailerId, taxType, rates: rated.rates, overrideCredit: allowHeld, remove, bundles: bundlesNum, cartons: cartonsNum, ...no })
        onBillEdited?.(res)
      } catch (e) {
        showError(`Not saved: ${errMsg(e)} Your changes are still on this screen.`)
      } finally {
        setIsSaving(false)
      }
      return
    }

    // Direct Billing: generate from the saved draft (takes the boxes out of stock), then Receipts.
    if (onBillGenerated) {
      if (pendingScans > 0) { showWarning('Still saving scans — try again in a moment.'); return }
      // ⚡ Order: different from the order → ask first (short pairs stay marked on the order).
      if (receipt && (receipt.short.length || receipt.extra.length)) {
        const parts = [
          receipt.short.length ? `${orderedPairs - receivedPairs} pair(s) short on ${receipt.short.length} line(s) — they stay marked on the order` : '',
          extraBoxes ? `${extraBoxes} box(es) not on the order — billed as extra` : '',
        ].filter(Boolean)
        if (!(await askConfirm({ message: `This bill differs from the order: ${parts.join('; ')}. Bill it like this?`, confirmLabel: 'Bill it' }))) return
      }
      // The party has an open order and it is not chosen: ask once, the order would stay open for picking.
      const matchOn = !walkIn && matchOrderId != null && partyOrders.some(o => o.id === matchOrderId) ? matchOrderId : undefined
      const waiting = !walkIn && matchOn == null ? partyOrders.filter(o => o.boxesElsewhere === 0) : []
      if (waiting.length && !(await askConfirm({
        message: `${selectedVendor?.name ?? 'This party'} has an open order ${waiting.map(o => o.orderNumber).join(', ')}. Make this bill without it? The order stays open for picking — or go back and tap "Bill on ${waiting[0].orderNumber}".`,
        confirmLabel: 'Bill without the order',
      }))) return
      setIsSaving(true)
      try {
        const id = await ensureDraft()
        const header = draftHeader()
        const res = await generateDirectBillFromDraft(id, header, walkIn
          ? { pickerId: pickedBy, helpers: helpersOut, walkIn: { name: walkName.trim(), phone: walkPhone.trim(), paidMode: walkPaid as 'cash' | 'upi', discountPct: walkDiscNum, receivedRupees: walkRecvUse }, bundles: bundlesNum, cartons: cartonsNum }
          : { pickerId: pickedBy, helpers: helpersOut, taxType, ...(rated.changed ? { rates: rated.rates } : {}), ...(saiSide.length ? { saiRates: { ...rated.rates, discountPct: saiDiscNum } } : {}), overrideCredit: allowHeld, bundles: bundlesNum, cartons: cartonsNum, matchOrderId: matchOn })
        if (walkIn && walkList) setWalkList(rememberWalkIn(walkList, { name: walkName.trim(), phone: walkPhone.trim() }))
        onBillGenerated(walkIn
          ? { ...res, shopkeeperName: walkName.trim(), shopkeeperPhone: walkPhone.trim() || null, shopkeeperAddress: null }
          : { ...res, shopkeeperName: header.shopkeeperName, shopkeeperPhone: header.shopkeeperPhone, shopkeeperAddress: header.shopkeeperAddress })
        if (forOrder) return // the order is billed; the screen closes
        resetLocal()
        if (res.sai) showSuccess(`Bill ${res.billNo} + Sai bill ${res.sai.billNo} (other brands) made.`)
        if (res.stock.unscanned_dispatch > 0) showWarning(`Bill ${res.orderNumber} saved. ${res.stock.unscanned_dispatch} box(es) went out as Unscanned dispatch.`)
        setSaiDisc('0')
      } catch (e) {
        showError(`Bill not generated: ${errMsg(e)} It is still saved as a draft.`)
      } finally {
        setIsSaving(false)
      }
      return
    }

    // Standalone /billing page — the bill in the print preview (3 Dec 2026; before: a pop-up window)
    if (!selectedVendor) return
    const html = buildInvoiceHtml({
      vendor: {
        name:    selectedVendor.name,
        phone:   selectedVendor.phone,
        area:    selectedVendor.code,
        address: selectedVendor.address,
        gstin:   selectedVendor.gst,
      },
      order:       { orderNumber: '', billedAt: new Date(), bundles: bundlesNum, cartons: cartonsNum },
      lines,
      lineDiscPct: LINE_DISC_PCT,
      template:    billTemplate,
    })

    openPrintPreview(billsTitle([{ vendor: selectedVendor, order: { orderNumber: '' } }])).show(html)
  }

  // ── Split bills (owner, 11–15 Dec 2026; lib/billing/bill-split.ts) ──
  // Other brands (OD, ALORA …) never go on a Shayona GST bill: hand-added lines of another brand are
  // billed on their own Sai bill, made with the Shayona bill in one save. The brand of a hand line: the
  // biller's choice, else the article master's division, else what the article was billed as last time.
  const [brandInfo, setBrandInfo] = useState<Record<string, { master: string | null; last: string | null }>>({})
  const [saiDisc, setSaiDisc] = useState('0')
  const [brandFor, setBrandFor] = useState<{ key: string; text: string } | null>(null)
  /** Hand-line articles whose brand is not looked up yet: looked up once each (1 request). */
  const brandAsk = useMemo(() => [...new Set(billLines.filter(l => !l.boxCodes.length).map(l => brandKey(l.artNumber)))]
    .filter(k => k && !(k in brandInfo)).sort().join('|'), [billLines, brandInfo])
  useEffect(() => {
    if (!brandAsk) return
    const arts = brandAsk.split('|')
    getArticleBrands(arts)
      .then(r => setBrandInfo(prev => ({ ...prev, ...Object.fromEntries(arts.map(a => [a, r[a] ?? { master: null, last: null }])) })))
      .catch(() => { /* asked again on the next change; generating checks on the server too */ })
  }, [brandAsk])
  /** The line's brand: a scanned box is Relaxo; '' = not known (the biller is asked). */
  function brandOfLine(l: { artNumber: string; boxCodes?: string[]; brand?: string }): string {
    if (l.boxCodes?.length) return RELAXO_BRAND
    const k = brandInfo[brandKey(l.artNumber)]
    return lineBrand({ boxed: false, chosen: l.brand, master: k?.master, last: k?.last })
  }
  /** A hand line of another brand: Sai bill, 0 % unless given (their net price is typed). */
  function isOtherLine(l: { artNumber: string; boxCodes?: string[]; brand?: string }): boolean {
    return !l.boxCodes?.length && sideOfBrand(brandOfLine(l)) === 'sai'
  }
  function setLineBrand(key: string, brand: string) {
    const b = cleanBrand(brand)
    if (!b) return
    commitLines(billLinesRef.current.map(l => l.key === key ? { ...l, brand: b } : l))
    setBrandFor(null)
  }

  // Per-unit column discount — user-configurable via the Bill tab input
  const [lineDiscPct, setLineDiscPct] = useState<number | ''>(30)
  const LINE_DISC_PCT = lineDiscPct === '' ? 30 : Number(lineDiscPct)

  // Item-wise discount (owner, 2 Dec 2026): a row may have its own %; rows not changed follow the
  // bill's Disc % above. Key: lineDiscKey(article, MRP). '' = being typed (the bill's % meanwhile).
  const [ownDisc, setOwnDisc] = useState<Record<string, number | ''>>({})
  // Billing an order (owner, 7 Dec 2026): an article with a Disc % in the order's note starts at that
  // % instead of the bill's; the row can still be changed like any other. The order is the one opened
  // here (⚡) or the one chosen with "Bill on ORD-…" (its notes come with the party's open orders;
  // its rows are matched to the notes by article name).
  const billingNotes = useMemo((): { notes: ArticleNotes; items: { artNumber: string; artCode?: string | null }[] } | null => {
    if (order) return { notes: order.order.articleNotes, items: order.items }
    const m = !walkIn && matchOrderId != null ? partyOrders.find(o => o.id === matchOrderId) : undefined
    return m ? { notes: m.articleNotes, items: Object.keys(m.articleNotes).map(artNumber => ({ artNumber })) } : null
  }, [order, walkIn, matchOrderId, partyOrders])
  function noteDisc(l: { artNumber: string }): number | null {
    return billingNotes ? noteDiscFor(billingNotes.notes, billingNotes.items, l.artNumber) : null
  }
  /** A row's % when not changed by hand: the order note's, else 0 for another brand, else the bill's. */
  function baseDisc(l: { artNumber: string; boxCodes?: string[]; brand?: string }): number {
    return noteDisc(l) ?? (isOtherLine(l) ? 0 : LINE_DISC_PCT)
  }
  function rowDisc(l: { artNumber: string; mrp: number; boxCodes?: string[]; brand?: string }): number {
    const v = ownDisc[lineDiscKey(l.artNumber, l.mrp)]
    return v === undefined || v === '' ? baseDisc(l) : v
  }
  function setRowDisc(l: { artNumber: string; mrp: number }, raw: string) {
    const k = lineDiscKey(l.artNumber, l.mrp)
    setOwnDisc(prev => {
      const next = { ...prev }
      if (raw === '') next[k] = ''
      else next[k] = Math.min(100, Math.max(0, Math.round((parseFloat(raw) || 0) * 100) / 100))
      return next
    })
  }
  /** On leaving the box: empty or the same as the row's base % (note's, else bill's) → the row follows it again. */
  function settleRowDisc(l: { artNumber: string; mrp: number; boxCodes?: string[]; brand?: string }) {
    const k = lineDiscKey(l.artNumber, l.mrp)
    const base = baseDisc(l)
    setOwnDisc(prev => {
      const v = prev[k]
      if (v === undefined || (v !== '' && v !== base)) return prev
      const next = { ...prev }; delete next[k]; return next
    })
  }
  // Saved with the draft and the bill: only rows still on the bill whose % differs from the bill's
  // (an order note's Disc % included).
  const lineDiscountsForServer = useMemo(() => {
    const out: Record<string, number> = {}
    for (const l of billLines) {
      const v = rowDisc(l)
      if (v !== LINE_DISC_PCT) out[lineDiscKey(l.artNumber, l.mrp)] = v
    }
    return out
  }, [billLines, ownDisc, LINE_DISC_PCT, billingNotes, brandInfo])
  const discountedLines = useMemo(() => billLines.map(l => ({ ...l, disc: rowDisc(l) })), [billLines, ownDisc, LINE_DISC_PCT, billingNotes, brandInfo])
  // Split only a Shayona GST party bill being made (not Sai, walk-in or an admin edit).
  const splitOn = directBill && !isEdit && !walkIn && splitsBill({ taxType, walkIn: false })
  const brandPending = billLines.some(l => !l.boxCodes.length && !l.brand && !(brandKey(l.artNumber) in brandInfo))
  const unknownBrand = splitOn ? billLines.filter(l => !l.boxCodes.length && brandKey(l.artNumber) in brandInfo && !brandOfLine(l)).map(l => l.artNumber) : []
  const saiSide = splitOn ? discountedLines.filter(isOtherLine) : []
  const mainSide = saiSide.length ? discountedLines.filter(l => !isOtherLine(l)) : discountedLines
  const allSai = saiSide.length > 0 && mainSide.length === 0
  const saiDiscNum = Math.round(Number(saiDisc) * 100) / 100
  const saiDiscOk = saiDisc.trim() !== '' && Number.isFinite(saiDiscNum) && saiDiscNum >= 0 && saiDiscNum <= 100

  // ── Direct Billing: keep the draft's retailer, discount and hand-typed lines saved ──
  const manualLinesForServer = useMemo(
    () => billLines.flatMap(l => {
      // Brand and own % of other-brand rows go with the hand lines (split bills).
      const other = isOtherLine(l)
      const brand = l.brand || (other ? brandOfLine(l) : '')
      return l.hand.map(h => ({ artNumber: l.artNumber, mrp: l.mrp, qty: h.qty, ...(h.size ? { size: h.size } : {}), ...(h.colour ? { colour: h.colour } : {}), ...(brand ? { brand } : {}), ...(other ? { disc: rowDisc(l) } : {}) }))
    }).filter(l => l.qty > 0),
    [billLines, brandInfo, ownDisc, LINE_DISC_PCT, billingNotes],
  )
  function draftHeader(): DraftHeader {
    return {
      shopkeeperName: selectedVendor?.name ?? '',
      shopkeeperPhone: selectedVendor?.phone ?? null,
      shopkeeperAddress: selectedVendor?.address ?? null,
      lineDiscPct: LINE_DISC_PCT,
      lineDiscounts: lineDiscountsForServer,
      manualLines: manualLinesForServer,
    }
  }
  const headerKey = JSON.stringify(draftHeader())
  // A header change waiting for its 700 ms save; "Save as draft & new" sends it at once.
  const unsavedHeaderRef = useRef<DraftHeader | null>(null)
  useEffect(() => {
    if (!directBill) return
    if (!draftIdRef.current && !selectedVendor && manualLinesForServer.length === 0) { unsavedHeaderRef.current = null; return }
    const header = JSON.parse(headerKey) as DraftHeader
    unsavedHeaderRef.current = header
    const t = setTimeout(() => {
      if (unsavedHeaderRef.current === header) unsavedHeaderRef.current = null
      ensureDraft().then((id) => saveDirectBillDraft(id, header)).catch(() => { /* retried on the next change; generate reports errors */ })
    }, 700)
    return () => clearTimeout(t)
  }, [headerKey])

  /** Keep this bill as a saved draft and start an empty one (Direct Billing, not an order). */
  const [savingDraft, setSavingDraft] = useState(false)
  async function saveDraftAndNew() {
    if (pendingScans > 0) { showWarning('Still saving scans — try again in a moment.'); return }
    setSavingDraft(true)
    try {
      const header = unsavedHeaderRef.current
      if (header) {
        const id = await ensureDraft()
        await saveDirectBillDraft(id, header)
        unsavedHeaderRef.current = null
      }
      const id = draftIdRef.current
      resetLocal()
      showSuccess(id != null ? `Saved as draft #${id}. New bill started.` : 'New bill started.')
    } catch (e) {
      showError(`Draft not saved: ${errMsg(e)}`)
    } finally {
      setSavingDraft(false)
      focusScan()
    }
  }
  const canSaveDraft = directBill && !forOrder && (billLines.length > 0 || selectedVendor != null) && pendingScans === 0 && !isSaving && !savingDraft

  /**
   * "Bill on ORD-…" (owner, 9 Dec 2026): open the order's billing screen. The boxes and hand pairs on
   * this bill go with it (the draft becomes the order's); this screen starts empty again.
   * 1 request (+1 if a header change was waiting), then the order screen loads as usual.
   */
  const [openingOrderId, setOpeningOrderId] = useState<number | null>(null)
  async function openOnOrder(o: OpenPartyOrder) {
    if (!onOpenOrder || !partyId || !selectedVendor) return
    if (pendingScans > 0) { showWarning('Still saving scans — try again in a moment.'); return }
    setOpeningOrderId(o.id)
    try {
      const header = unsavedHeaderRef.current
      if (header) {
        const id = await ensureDraft()
        await saveDirectBillDraft(id, header)
        unsavedHeaderRef.current = null
      } else if (draftPromiseRef.current && !draftIdRef.current) {
        await draftPromiseRef.current
      }
      if (draftIdRef.current) await moveDirectBillToOrder(draftIdRef.current, o.id, partyId)
      const party = selectedVendor.name
      resetLocal()
      onOpenOrder({ id: o.id, orderNumber: o.orderNumber, shopkeeperName: party })
    } catch (e) {
      showError(`Could not open ${o.orderNumber}: ${errMsg(e)}`)
    } finally {
      setOpeningOrderId(null)
    }
  }

  const totalQty   = billLines.reduce((s, l) => s + l.qty, 0)
  // Same arithmetic as the saved and printed bill (lib/billing/bill-totals.ts), for the chosen bill type.
  const walkDiscNum = Math.round(Number(walkDisc) * 100) / 100
  const walkDiscOk = walkDisc.trim() !== '' && Number.isFinite(walkDiscNum) && walkDiscNum >= 0 && walkDiscNum <= 100
  const billTax: TaxType = walkIn ? 'untaxed' : taxType
  const rated = resolveRates(taxType, rateDefaults, rateEdits)
  // Split bill: this total is the Shayona bill's (or the one Sai bill when every row is another brand).
  const mainTax: TaxType = allSai ? 'untaxed' : billTax
  const saiBp = { discountBp: toBp(saiDiscOk ? saiDiscNum : 0) }
  const workedTotals = computeBillTotals(allSai ? saiSide : mainSide, LINE_DISC_PCT, mainTax, walkIn ? { discountBp: toBp(walkDiscOk ? walkDiscNum : 0) } : allSai ? saiBp : ratesBp(rated.rates))
  const saiTotals = saiSide.length && !allSai ? computeBillTotals(saiSide, LINE_DISC_PCT, 'untaxed', saiBp) : null
  // Amount received (walk-in): whole rupees; the bill total becomes it when it fits (same check as the server).
  const walkRecvNum = walkIn && walkRecv.trim() !== '' ? Number(walkRecv) : null
  const walkRecvWhy = walkRecvNum == null ? null
    : !Number.isInteger(walkRecvNum) || walkRecvNum <= 0 ? 'Amount received must be whole rupees.'
    : workedTotals.netPaise > 0 ? receivedProblem(workedTotals, walkRecvNum * 100) : null
  const walkRecvUse = walkRecvNum != null && !walkRecvWhy && workedTotals.netPaise > 0 ? walkRecvNum : null
  const amounts = amountsFromTotals(walkRecvUse != null ? withReceived(workedTotals, walkRecvUse * 100) : workedTotals, mainTax, walkIn)
  const totalRows = billTotalRows(amounts)

  const otherDrafts = drafts.filter(d => d.id !== draftId)

  // ⚡ Order: ordered pairs against the boxes on the bill (same rule as the server, lib/billing/order-receipt.ts).
  const { receipt, check } = useMemo(() => {
    if (!order) return { receipt: null, check: null }
    const boxes = boxesOf(billLines)
    return { receipt: matchBoxesToOrder(order.items, boxes), check: orderCheck(order.items, boxes) }
  }, [order, billLines])
  const orderedPairs = order ? order.items.reduce((t, i) => t + i.quantityOrdered, 0) : 0
  const receivedPairs = receipt ? [...receipt.received.values()].reduce((t, n) => t + n, 0) : 0
  const extraBoxes = receipt ? receipt.extra.reduce((t, e) => t + e.qty, 0) : 0

  // Order check (owner, 4 Dec 2026): the card of the box just scanned is marked in the panel.
  const lastCheckKey = useMemo(() => {
    if (!order || !lastAdded) return null
    const b = readBoxLabel(lastAdded.raw)
    return b.ok ? checkKeyOf(order.items, b.box.articleCode) ?? NOT_ORDERED_KEY : null
  }, [order, lastAdded])

  // ── Render ─────────────────────────────────────────────────────────────────
  // Designed for the biller (owner, 20 Nov 2026): the Scan box keeps the cursor so a USB / Bluetooth
  // scanner always lands in the bill; the bill, totals and Generate stay in view while scanning.

  // Undo stays available while the last added box is still on the bill (also after a warning).
  const canUndo = !!lastAdded && billLines.some(l => l.boxCodes.includes(lastAdded.raw))
  const needsPicker = directBill && !pickedBy
  // Edit bill: the credit hold applies only when the bill moves to another party.
  const creditApplies = !isEdit || (selectedVendor?.id ?? null) !== (editInfo?.retailerId ?? null)
  const partyHint = isEdit && !editInfo ? (editError || 'Loading the bill…')
    : walkIn
    ? (!walkName.trim() ? 'Type the customer\'s name.' : !walkPaid ? 'Choose how the customer paid: cash or UPI.' : !walkDiscOk ? 'Bill discount must be 0 to 100 %.' : walkRecvWhy ?? '')
    : forOrder && !order ? (orderError || 'Loading the order…')
    : forOrder && !order?.order.retailerId ? `"${order?.order.shopkeeperName}" is not in the retailer master. Add the party in Master → Retailers, then bill.`
    : (!selectedVendor ? 'Choose the retailer to generate the bill.'
      : creditApplies && credit?.blocked && !allowHeld ? (credit.canOverride ? 'Credit hold: tick "Allow anyway" to bill this party.' : 'Credit hold: this party must pay first, or ask an admin.')
      : rated.error)
  const brandHint = !splitOn ? '' : unknownBrand.length ? unknownBrandMessage([...new Set(unknownBrand)]) : brandPending ? 'Checking brands…' : saiSide.length && !saiDiscOk ? 'Sai bill discount must be 0 to 100 %.' : ''
  const canGenerate = !partyHint && !needsPicker && !brandHint && billLines.length > 0 && !isSaving && pendingScans === 0
  const generateHint = partyHint ? partyHint
    : needsPicker ? 'Choose who picked the goods.'
    : brandHint ? brandHint
    : billLines.length === 0 ? 'Scan boxes to start the bill.'
    : pendingScans > 0 ? 'Saving scans…' : ''
  const TONE = {
    ok: 'border-green-300 bg-green-50 text-green-900 dark:border-green-800 dark:bg-green-950/30 dark:text-green-200',
    warn: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200',
    err: 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200',
  }

  return (
    <div className={embedded ? 'space-y-3 pb-28 lg:pb-0' : 'min-h-screen bg-background p-3 sm:p-4 md:p-6 pb-28 lg:pb-6'}>
      <div className={embedded ? 'space-y-3' : 'mx-auto max-w-7xl space-y-3'}>

        {!embedded && (
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">Billing</h1>
            <PageNav />
          </div>
        )}

        {/* ── Strip: retailer · scan box · camera / QR photo / by hand (redesign, owner 21 Nov 2026) ── */}
        <section aria-label="Retailer and scanning" className="rounded-2xl border border-border bg-card p-3">
          <div className="flex flex-wrap items-stretch gap-2">
            <div className="min-w-0 flex-[1_1_240px]">
              {walkIn ? (
                <div className="grid h-12 grid-cols-[1fr_8rem] gap-2">
                  <WalkInNameInput value={walkName} onChange={setWalkName} customers={walkList ?? []}
                    onPick={c => { setWalkName(c.name); if (c.phone) setWalkPhone(c.phone) }}
                    className={`h-12 w-full min-w-0 rounded-xl border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring ${walkName.trim() ? 'border-border' : 'border-amber-400'}`} />
                  <label className="sr-only" htmlFor="walk-phone">Phone (optional)</label>
                  <input id="walk-phone" value={walkPhone} onChange={e => changeWalkPhone(e.target.value)} maxLength={40} inputMode="tel" autoComplete="off"
                    placeholder="Phone (optional)"
                    className="h-12 min-w-0 rounded-xl border border-border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring" />
                </div>
              ) : forOrder ? (
                <div className="flex h-12 items-center gap-2.5 rounded-xl border border-border bg-muted/40 px-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-base text-amber-600 dark:text-amber-300" aria-hidden>⚡</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-foreground" data-no-translate>{order?.order.shopkeeperName ?? (orderError ? '—' : 'Loading the order…')}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {order ? <><span className="font-mono" data-no-translate>{order.order.orderNumber}</span>{` · ${orderedPairs} pairs ordered`}</> : ''}
                    </span>
                  </span>
                </div>
              ) : isEdit && !editInfo ? (
                <div className="flex h-12 items-center rounded-xl border border-border bg-muted/40 px-3 text-sm text-muted-foreground">
                  {editError ? '—' : 'Loading the bill…'}
                </div>
              ) : !selectedVendor ? (
                <SearchCombobox<BillingVendor>
                  id="vendor-search"
                  label="Retailer"
                  hideLabel
                  dropUp={false}
                  required
                  placeholder="Retailer — type name, area or phone…"
                  inputValue={skQuery}
                  onInputChange={setSkQuery}
                  onSelect={v => { chooseVendor(v); focusScan() }}
                  onClear={() => chooseVendor(null)}
                  results={skResults}
                  loading={false}
                  getKey={v => v.id}
                  renderOption={(v, active) => (
                    <div className="flex items-center justify-between gap-4">
                      <span className={`font-medium ${active ? 'text-primary-foreground' : 'text-foreground'}`}>{v.name}</span>
                      <span className={`text-xs font-mono ${active ? 'text-primary-foreground/70' : 'text-muted-foreground'}`}>{v.code ?? v.address ?? ''}</span>
                    </div>
                  )}
                />
              ) : (
                <div className="flex h-12 items-center gap-2.5 rounded-xl border border-border bg-muted/40 px-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-sm font-bold text-primary" data-no-translate>{selectedVendor.name[0].toUpperCase()}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-foreground" data-no-translate>{selectedVendor.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{[selectedVendor.code, selectedVendor.phone].filter(Boolean).join(' · ') || selectedVendor.address || ''}</span>
                  </span>
                  <button type="button" onClick={() => chooseVendor(null)} className="shrink-0 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-semibold hover:bg-muted">Change</button>
                </div>
              )}
            </div>

            {directBill && !walkIn && credit && (credit.blocked || credit.balancePaise !== 0) && (
              <div className="min-w-0 basis-full"><CreditNote compact info={credit} allow={allowHeld} onAllow={setAllowHeld} /></div>
            )}

            {/* The party's open order: bill on it, so it is not picked and billed again (owner, 4 Dec 2026). */}
            {partyId && !walkIn && partyOrders.length > 0 && (
              <div role="status" className="min-w-0 basis-full space-y-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100">
                <p className="font-semibold">{partyOrders.length === 1 ? 'This party has an open order' : `This party has ${partyOrders.length} open orders`}</p>
                {partyOrders.map(o => {
                  const on = matchOrderId === o.id
                  return (
                    <div key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="min-w-0 flex-1 text-xs">
                        <b className="font-mono">{o.orderNumber}</b>{' '}<BillAsBadge value={o.billAs} />
                        {` · ${new Date(o.orderedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} · ${o.pairs} pairs`}
                        {o.salesmanName ? ` · ${o.salesmanName}` : ''}
                      </span>
                      {o.boxesElsewhere > 0 ? (
                        <span className="text-xs">Being billed on another screen ({o.boxesElsewhere} box(es))</span>
                      ) : onOpenOrder ? (
                        <button type="button" onClick={() => void openOnOrder(o)} disabled={openingOrderId != null || pendingScans > 0}
                          className="h-9 shrink-0 rounded-lg border border-amber-500 bg-background px-3 text-xs font-semibold hover:bg-amber-100 disabled:opacity-60 dark:hover:bg-amber-900/40">
                          {openingOrderId === o.id ? `Opening ${o.orderNumber}…` : `Bill on ${o.orderNumber}`}
                        </button>
                      ) : (
                        <button type="button" aria-pressed={on} onClick={() => chooseMatchOrder(on ? null : o)}
                          className={`h-9 shrink-0 rounded-lg border px-3 text-xs font-semibold ${on ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-amber-500 bg-background hover:bg-amber-100 dark:hover:bg-amber-900/40'}`}>
                          {on ? `✓ Billing on ${o.orderNumber}` : `Bill on ${o.orderNumber}`}
                        </button>
                      )}
                    </div>
                  )
                })}
                <p className="text-xs opacity-80">
                  {onOpenOrder
                    ? 'Bill on the order if these goods are for it — the order\'s billing screen opens and boxes scanned here go with it. Otherwise the order stays open and may be picked again.'
                    : matchOrderId != null
                    ? 'This bill closes the order: it gets the order\'s number, and pairs that did not come stay marked on it.'
                    : 'Bill on the order if these goods are for it — otherwise the order stays open and may be picked again.'}
                </p>
              </div>
            )}

            {/* ⚡ Order too (owner, 10 Dec 2026): a Cash order opens as walk-in; the biller can switch either way. */}
            {directBill && (!forOrder || !!order) && (
              <button type="button" aria-pressed={walkIn} onClick={() => toggleWalkIn(!walkIn)}
                title={forOrder ? 'Cash walk-in bill: paid now, not on the party ledger' : 'Walk-in customer: name only, without GST, pays now'}
                className={`h-12 shrink-0 rounded-xl border px-3 text-sm font-semibold ${walkIn ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-200' : 'border-border hover:bg-muted'}`}>
                {walkIn ? '✓ Walk-in' : 'Walk-in'}
              </button>
            )}

            {directBill && (
              <div className="flex min-w-0 flex-[0_1_250px] gap-1.5">
                <label htmlFor="picked-by" className="sr-only">Picked by</label>
                <select id="picked-by" value={pickedBy} onChange={e => { const v = e.target.value; setPickedBy(v); setHelpers(hs => hs.filter(h => h.pickerId !== v)); focusScan() }} required
                  className={`h-12 min-w-0 flex-1 rounded-xl border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring ${pickedBy ? 'border-border' : 'border-amber-400 text-muted-foreground'}`}>
                  <option value="">Picked by — choose</option>
                  {pickers.map(p => <option key={p.id} value={p.id}>{p.name ?? p.id}</option>)}
                </select>
                {pickedBy && helpers.length < 5 && (
                  <button type="button" onClick={() => setHelpers(hs => [...hs, { pickerId: '', pairs: '' }])}
                    title="Another picker helped: add him with the pairs he picked"
                    className="h-12 shrink-0 rounded-xl border border-dashed border-border px-2.5 text-xs font-semibold hover:bg-muted">
                    + Helper
                  </button>
                )}
              </div>
            )}

            <form onSubmit={e => { e.preventDefault(); submitScan() }} className="min-w-0 flex-[2_1_300px]">
              <label htmlFor="scan-box" className="sr-only">Scan box</label>
              <div className={`flex h-12 items-center gap-2.5 rounded-xl border-2 bg-background px-3 transition-colors ${scanFocused ? 'border-primary' : 'border-border'}`}>
                <button type="button" onClick={() => scanInputRef.current?.focus()} title={scanFocused ? 'Scanner ready' : 'Click to scan'}
                  aria-label={scanFocused ? 'Scanner ready' : 'Click here to scan'}
                  className={`h-2.5 w-2.5 shrink-0 rounded-full ${scanFocused ? 'bg-emerald-500 shadow-[0_0_0_4px_rgb(16_185_129/0.2)]' : 'bg-amber-500'}`} />
                <input
                  ref={scanInputRef}
                  id="scan-box"
                  value={scanValue}
                  onChange={e => setScanValue(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Tab' && scanValue.trim()) { e.preventDefault(); submitScan() } }}
                  onFocus={() => setScanFocused(true)}
                  onBlur={() => setScanFocused(false)}
                  autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false} enterKeyHint="done"
                  placeholder={scanFocused ? 'Scanner ready — scan a box, or type the code + Enter' : 'Click here, then scan a box'}
                  className="h-full min-w-0 flex-1 bg-transparent font-mono text-sm focus:outline-none"
                />
              </div>
            </form>

            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={isCameraActive ? stopCamera : startCamera}
                className={`flex h-12 items-center gap-2 rounded-xl px-3.5 text-sm font-semibold ${isCameraActive ? 'border border-border hover:bg-muted' : 'bg-primary text-primary-foreground hover:bg-primary/90'}`}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]" aria-hidden><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
                {isCameraActive ? 'Stop camera' : 'Camera'}
              </button>
              <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleImageUpload} />
              <button type="button" disabled={uploadProcessing || isCameraActive} onClick={() => fileInputRef.current?.click()}
                className="h-12 rounded-xl border border-border px-3.5 text-sm font-semibold hover:bg-muted disabled:opacity-50">
                {uploadProcessing ? 'Reading…' : 'QR photo'}
              </button>
              <button type="button" onClick={() => setHandOpen(true)}
                className="h-12 rounded-xl border border-dashed border-border px-3.5 text-sm font-semibold hover:bg-muted">
                + By hand
              </button>
              {isCameraActive && (
                <button type="button" onClick={toggleFlashlight} aria-pressed={isFlashlightOn}
                  className={`h-12 rounded-xl border px-3.5 text-sm font-medium ${isFlashlightOn ? 'border-yellow-400 bg-yellow-400/15 text-yellow-700 dark:text-yellow-200' : 'border-border hover:bg-muted'}`}>
                  {isFlashlightOn ? 'Light on' : 'Light'}
                </button>
              )}
            </div>
          </div>

          {directBill && helpers.length > 0 && (() => {
            const billPairs = billLines.reduce((t, l) => t + l.qty, 0)
            const mainLeft = billPairs - helperPairs
            const mainName = pickers.find(p => p.id === pickedBy)?.name ?? 'Main picker'
            return (
              <div className="mt-2 rounded-xl border border-sky-300 bg-sky-50 px-3 py-2 dark:border-sky-800 dark:bg-sky-950/40">
                <p className="text-xs font-semibold text-sky-900 dark:text-sky-200">More than one picker: type the pairs each helper wrote on his boxes</p>
                <div className="mt-1.5 flex flex-col gap-1.5">
                  {helpers.map((h, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-1.5">
                      <label htmlFor={`helper-${i}`} className="sr-only">Helper {i + 1}</label>
                      <select id={`helper-${i}`} value={h.pickerId}
                        onChange={e => { const v = e.target.value; setHelpers(hs => hs.map((x, j) => j === i ? { ...x, pickerId: v } : x)) }}
                        className={`h-10 min-w-0 flex-[1_1_160px] rounded-lg border bg-background px-2 text-sm ${h.pickerId ? 'border-border' : 'border-amber-400 text-muted-foreground'}`}>
                        <option value="">Helper — choose</option>
                        {pickers.filter(p => p.id !== pickedBy && (p.id === h.pickerId || !helpers.some(x => x.pickerId === p.id))).map(p => <option key={p.id} value={p.id}>{p.name ?? p.id}</option>)}
                      </select>
                      <label htmlFor={`helper-pairs-${i}`} className="sr-only">Pairs picked by helper {i + 1}</label>
                      <input id={`helper-pairs-${i}`} type="number" inputMode="numeric" min={1} step={1} placeholder="Pairs" value={h.pairs}
                        onChange={e => { const v = e.target.value; setHelpers(hs => hs.map((x, j) => j === i ? { ...x, pairs: v } : x)) }}
                        className={`h-10 w-24 rounded-lg border bg-background px-2 text-right text-sm tabular-nums ${Number(h.pairs) > 0 ? 'border-border' : 'border-amber-400'}`} />
                      <span className="text-xs text-muted-foreground">pairs</span>
                      <button type="button" onClick={() => setHelpers(hs => hs.filter((_, j) => j !== i))} aria-label={`Take helper ${i + 1} off`}
                        className="h-10 w-10 rounded-lg border border-border text-sm hover:bg-muted">×</button>
                    </div>
                  ))}
                </div>
                <p className={`mt-1.5 text-xs font-semibold ${mainLeft > 0 ? 'text-sky-900 dark:text-sky-200' : 'text-red-700 dark:text-red-400'}`}>
                  {mainLeft > 0
                    ? `${mainName} gets the rest: ${mainLeft} of ${billPairs} pairs`
                    : `Helpers have ${helperPairs} pairs but the bill has ${billPairs}. ${mainName} must keep some.`}
                </p>
              </div>
            )
          })()}

          {lastResult && (
            <div className={`mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-3 py-2 ${TONE[lastResult.tone]}`} role="status" aria-live="polite">
              <p className="min-w-0 flex-1 text-sm font-semibold">{lastResult.text}</p>
              {canUndo && (
                <button type="button" onClick={undoLastScan} disabled={pendingScans > 0} className="text-xs font-semibold underline disabled:opacity-50">Undo last scan</button>
              )}
            </div>
          )}

          <div className={`relative mt-2 overflow-hidden rounded-xl bg-black aspect-[4/3] sm:aspect-video lg:max-w-xl ${isCameraActive ? '' : 'hidden'}`}>
            <video ref={videoRef} autoPlay playsInline className="h-full w-full object-cover" />
            <canvas ref={canvasRef} className="hidden" />
            {isCameraActive && <div className={`pointer-events-none absolute inset-0 rounded-xl border-4 ${qrDetected ? 'border-green-400 animate-pulse' : 'border-white/20'}`} />}
          </div>
        </section>

        {isEdit && editError && (
          <p role="alert" className="rounded-xl border border-red-300 bg-red-50 px-3 py-2.5 text-sm font-medium text-red-900 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200">{editError}</p>
        )}
        {isEdit && editInfo && removedOnBill.length > 0 && (
          <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
            {`${removedOnBill.length} box(es) taken off this bill — they go back to stock when you save. Scan one again to put it back.`}
          </p>
        )}

        {forOrder && orderError && (
          <p role="alert" className="rounded-xl border border-red-300 bg-red-50 px-3 py-2.5 text-sm font-medium text-red-900 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200">{orderError}</p>
        )}

        {/* ⚡ Order: what was ordered against what is scanned (owner, 27 Nov 2026). */}
        {order && receipt && (
          <details open className="group rounded-2xl border border-border bg-card">
            <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
              <h2 className="text-base font-bold">Ordered vs scanned</h2>
              <span className="text-sm tabular-nums text-muted-foreground">{`${receivedPairs} of ${orderedPairs} pairs`}</span>
              {extraBoxes > 0 && <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">{`+${extraBoxes} not on the order`}</span>}
              <span className="flex-1" />
              <span className="text-xs text-muted-foreground group-open:hidden">Show</span>
              <span className="hidden text-xs text-muted-foreground group-open:inline">Hide</span>
              <span className="basis-full">
                <span className="block h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                  <span className={`block h-full rounded-full ${receivedPairs >= orderedPairs ? 'bg-emerald-500' : 'bg-primary'}`}
                    style={{ width: `${orderedPairs ? Math.min(100, Math.round((receivedPairs / orderedPairs) * 100)) : 0}%` }} />
                </span>
              </span>
            </summary>
            {check && <OrderCheckPanel check={check} notes={order.order.articleNotes} lastKey={lastCheckKey} />}
          </details>
        )}

        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start">
          {/* ════════ The bill ════════ */}
          <section aria-labelledby="bill-heading" className="min-w-0 rounded-2xl border border-border bg-card">
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
              <h2 id="bill-heading" className="text-base font-bold">{isEdit && editInfo ? 'Bill no.' : 'Bill'}</h2>
              {isEdit && editInfo && (
                <input
                  value={editBillNo}
                  onChange={(e) => setEditBillNo(e.target.value.replace(/[^A-Za-z0-9/-]/g, '').slice(0, 16))}
                  aria-label="Bill no."
                  title="Type a new bill no. to change it (same series: Shayona / Sai / cash). Saved with the bill."
                  inputMode="text"
                  autoComplete="off"
                  data-no-translate
                  className={`w-28 rounded-lg border bg-background px-2 py-1 font-mono text-sm font-bold focus:outline-none focus:ring-2 focus:ring-primary/40 ${typedBillNo !== undefined ? 'border-amber-500' : 'border-border'}`}
                />
              )}
              {isEdit && editInfo && typedBillNo !== undefined && (
                <button type="button" onClick={() => setEditBillNo(editInfo.billNo)} className="text-xs font-semibold text-amber-700 underline dark:text-amber-300">
                  {`was ${editInfo.billNo} · undo`}
                </button>
              )}
              <span className="text-xs text-muted-foreground">{`${billLines.length} line(s) · ${totalQty} box(es)`}</span>
              <span className="flex-1" />
              {isEdit ? (
                <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                  {pendingScans > 0 ? 'Editing · saving scans…' : 'Editing · not saved yet'}
                </span>
              ) : directBill && draftId != null && (
                <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${pendingScans > 0 ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'}`}>
                  {pendingScans > 0 ? `Draft #${draftId} · saving…` : `Draft #${draftId} · saved`}
                </span>
              )}
              {directBill && !forOrder && !isEdit && (
                <button type="button" onClick={() => setDraftsOpen(true)} className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1 text-xs font-semibold hover:bg-muted">
                  Drafts{otherDrafts.length > 0 && <span className="rounded-full bg-primary/15 px-1.5 text-[10px] font-bold text-primary">{otherDrafts.length}</span>}
                </button>
              )}
            </div>

            {billLines.length === 0 ? (
              <div className="px-4 py-14 text-center">
                <p className="text-sm font-medium text-foreground">No boxes yet</p>
                <p className="mt-1 text-xs text-muted-foreground">{selectedVendor ? 'Scan a box — it appears here at once.' : 'Choose the retailer, then scan boxes.'}</p>
              </div>
            ) : (
              <div className="max-h-[55vh] overflow-y-auto lg:max-h-[calc(100dvh-300px)]">
                <table className="w-full border-collapse text-sm">
                  <thead className="sticky top-0 z-10 bg-card">
                    <tr className="border-b border-border text-xs text-muted-foreground">
                      <th className="w-8 px-3 py-2 text-left font-medium">#</th>
                      <th className="px-2 py-2 text-left font-medium">Article</th>
                      <th className="px-2 py-2 text-right font-medium">MRP</th>
                      <th className="px-2 py-2 text-center font-medium">Disc %</th>
                      <th className="px-2 py-2 text-center font-medium">Boxes</th>
                      <th className="px-2 py-2 text-right font-medium">Rate</th>
                      <th className="whitespace-nowrap px-2 py-2 text-right font-medium">Amount</th>
                      <th className="w-8 px-2 py-2"><span className="sr-only">Remove</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {recentLines.map((line, n) => {
                      const own = ownDisc[lineDiscKey(line.artNumber, line.mrp)]
                      const fromNote = noteDisc(line)
                      const changed = rowDisc(line) !== LINE_DISC_PCT
                      const rate = ratePaise(line.mrp, rowDisc(line)) / 100
                      const isLast = lastAdded?.key === line.key
                      return (
                        <tr key={line.key} className={`border-b border-border/50 ${isLast ? 'bg-primary/10' : ''}`}>
                          <td className="px-3 py-2.5 align-top text-xs text-muted-foreground tabular-nums">{recentLines.length - n}</td>
                          <td className="px-2 py-2.5 align-top">
                            <span className="whitespace-nowrap text-sm font-bold text-foreground" data-no-translate>{line.artNumber}</span>
                            {isLast && <span className="ml-2 rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold text-primary">just scanned</span>}
                            {order && !articleOnOrder(order.items, line.artNumber) && <span className="block whitespace-nowrap text-[11px] font-semibold text-red-700 dark:text-red-400">Not on the order</span>}
                            {line.notInStock > 0 && <span className="block whitespace-nowrap text-[11px] text-amber-700 dark:text-amber-400" title="Not scanned into stock: goes out as Unscanned dispatch">{`${line.notInStock} not in stock`}</span>}
                            {line.hand.length > 0 && <span className="block text-[11px] text-muted-foreground" data-no-translate>{handLabel(line.hand)}</span>}
                            {splitOn && isOtherLine(line) && (
                              <span className="mt-0.5 inline-block rounded-full bg-pink-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-pink-700 dark:text-pink-300" data-no-translate>{`Sai bill · ${brandOfLine(line)}`}</span>
                            )}
                            {splitOn && unknownBrand.includes(line.artNumber) && (
                              <div className="mt-1 rounded-lg border border-amber-400 bg-amber-50 p-1.5 dark:border-amber-700 dark:bg-amber-950/30">
                                <p className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">Which brand? Other brands go on a Sai bill.</p>
                                <div className="mt-1 flex flex-wrap gap-1">
                                  {[RELAXO_BRAND, ...COMMON_OTHER_BRANDS].map(b => (
                                    <button key={b} type="button" onClick={() => setLineBrand(line.key, b)}
                                      className="h-7 rounded-md border border-border bg-background px-2 text-[11px] font-semibold hover:bg-muted">{b === RELAXO_BRAND ? 'Relaxo' : b}</button>
                                  ))}
                                  {brandFor?.key === line.key ? (
                                    <form onSubmit={e => { e.preventDefault(); setLineBrand(line.key, brandFor.text) }} className="flex gap-1">
                                      <input autoFocus value={brandFor.text} onChange={e => setBrandFor({ key: line.key, text: e.target.value })} maxLength={40} placeholder="Brand"
                                        aria-label={`Brand of ${line.artNumber}`} className="h-7 w-24 rounded-md border border-input bg-background px-1.5 text-[11px] uppercase" />
                                      <button type="submit" className="h-7 rounded-md bg-primary px-2 text-[11px] font-semibold text-primary-foreground">OK</button>
                                    </form>
                                  ) : (
                                    <button type="button" onClick={() => setBrandFor({ key: line.key, text: '' })}
                                      className="h-7 rounded-md border border-dashed border-border px-2 text-[11px] font-semibold hover:bg-muted">+ New brand</button>
                                  )}
                                </div>
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-2 py-2.5 text-right text-muted-foreground tabular-nums">{line.mrp.toFixed(2)}</td>
                          <td className="px-2 py-2.5 text-center">
                            <input type="number" inputMode="decimal" min="0" max="100" step="0.5"
                              value={own === undefined ? baseDisc(line) : own}
                              onChange={e => setRowDisc(line, e.target.value)}
                              onBlur={() => settleRowDisc(line)}
                              onFocus={e => e.target.select()}
                              aria-label={`Discount % for ${line.artNumber} at MRP ${line.mrp.toFixed(2)}`}
                              title={fromNote != null && own === undefined ? `Order note: Disc ${formatPct(fromNote)}` : changed ? 'This row has its own discount' : 'Same as the Disc % for all rows'}
                              className={`h-7 w-14 rounded-lg border px-1 text-center text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-ring ${changed ? 'border-primary bg-primary/10 font-semibold text-primary' : 'border-input bg-background text-foreground'}`} />
                          </td>
                          <td className="px-2 py-2.5">
                            <div className="flex items-center justify-center gap-1.5">
                              <button type="button" onClick={() => decrementLine(line.key)} disabled={pendingScans > 0} aria-label={`One box less of ${line.artNumber}`}
                                className="flex h-7 w-7 items-center justify-center rounded-lg border border-border text-sm hover:bg-muted disabled:opacity-40">−</button>
                              <span className="w-7 text-center text-base font-bold tabular-nums">{line.qty}</span>
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-2 py-2.5 text-right tabular-nums">{rate.toFixed(2)}</td>
                          <td className="whitespace-nowrap px-2 py-2.5 text-right font-semibold tabular-nums">₹{(rate * line.qty).toFixed(2)}</td>
                          <td className="px-2 py-2.5 text-right">
                            <button type="button" onClick={() => setDeleteTarget(line.key)} aria-label={`Remove ${line.artNumber}`} className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-destructive">✕</button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* ════════ Totals ════════ */}
          <aside aria-label="Totals" className="rounded-2xl border border-border bg-card p-4 lg:sticky lg:top-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-base font-bold">Total</h2>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground" title="Discount on every row. A row can have its own % in the bill.">
                Disc %
                <input type="number" min="0" max="100" step="0.5" value={lineDiscPct}
                  onChange={e => setLineDiscPct(e.target.value === '' ? '' : Math.min(100, Math.max(0, parseFloat(e.target.value) || 0)))}
                  onBlur={() => { if (lineDiscPct === '') setLineDiscPct(30) }}
                  className="h-8 w-16 rounded-lg border border-input bg-background px-1.5 text-center text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring" />
              </label>
            </div>
            {directBill && (walkIn ? (
              <div className="mb-3 space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-2.5 dark:border-amber-800 dark:bg-amber-950/30">
                <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                  {forOrder ? `Cash walk-in for ${order?.order.orderNumber ?? 'the order'} · without GST · paid now · not on the party ledger` : 'Walk-in · without GST · paid now'}
                </p>
                <div className="flex items-center gap-2">
                  <div role="radiogroup" aria-label="Paid by" className="flex flex-1 gap-1">
                    {(['cash', 'upi'] as const).map(m => (
                      <button key={m} type="button" role="radio" aria-checked={walkPaid === m} onClick={() => setWalkPaid(m)}
                        className={`h-8 flex-1 rounded-lg border text-xs font-semibold ${walkPaid === m ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background hover:bg-muted'}`}>
                        {m === 'cash' ? 'Cash' : 'UPI'}
                      </button>
                    ))}
                  </div>
                  <label className="flex items-center gap-1 text-xs text-muted-foreground">
                    Bill disc %
                    <input type="number" min="0" max="100" step="0.5" value={walkDisc} onChange={e => setWalkDisc(e.target.value)}
                      className={`h-8 w-14 rounded-lg border bg-background px-1 text-center text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring ${walkDiscOk ? 'border-input' : 'border-red-500'}`} />
                  </label>
                </div>
                <label className="flex items-center justify-between gap-2 text-xs font-semibold text-amber-900 dark:text-amber-200"
                  title="The round amount the customer paid. The bill total becomes this amount; the difference shows as Round off.">
                  Amount received ₹
                  <input type="number" inputMode="numeric" min="1" step="1" placeholder={String(Math.floor((workedTotals.netPaise + 50) / 100))}
                    value={walkRecv} onChange={e => setWalkRecv(e.target.value.replace(/\D/g, '').slice(0, 8))}
                    aria-label="Amount received"
                    className={`h-9 w-28 rounded-lg border bg-background px-2 text-right text-base font-bold tabular-nums text-foreground focus:outline-none focus:ring-2 focus:ring-ring ${walkRecvWhy ? 'border-red-500' : 'border-input'}`} />
                </label>
                {walkRecvWhy && <p className="text-xs text-red-600 dark:text-red-400">{walkRecvWhy}</p>}
              </div>
            ) : (
              <div className="mb-3">
                <BillTypeChoice value={taxType} onChange={setTaxType} partyDefault={selectedVendor?.taxType ?? null} />
                <div className="mt-2">
                  <BillRatesFields taxType={taxType} defaults={rateDefaults} edits={rateEdits} onChange={setRateEdits} />
                </div>
              </div>
            ))}
            {saiSide.length > 0 && (
              <div className="mb-3 rounded-xl border border-pink-300 bg-pink-50 p-2.5 dark:border-pink-800 dark:bg-pink-950/30">
                <p className="text-xs font-semibold text-pink-900 dark:text-pink-200">
                  {allSai
                    ? 'Only other brands: made as one Sai bill (no GST).'
                    : `Other brands → their own Sai bill (no GST) · ${saiSide.reduce((t, l) => t + l.qty, 0)} pair(s). Made with this bill.`}
                </p>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1 text-xs text-muted-foreground" title="Bill discount on the Sai bill. Other brands are billed at their net price, so it starts at 0.">
                    Sai bill disc %
                    <input type="number" min="0" max="100" step="0.5" value={saiDisc} onChange={e => setSaiDisc(e.target.value)}
                      className={`h-8 w-14 rounded-lg border bg-background px-1 text-center text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring ${saiDiscOk ? 'border-input' : 'border-red-500'}`} />
                  </label>
                  {saiTotals && <span className="text-sm font-bold tabular-nums">{formatRs(saiTotals.grandTotalPaise)}</span>}
                </div>
              </div>
            )}
            <div className="space-y-1.5 text-sm tabular-nums">
              {totalRows.map(r => (
                <div key={r.key} className="flex justify-between text-muted-foreground">
                  <span>{r.label}</span>
                  <span className={r.tone === 'minus' ? 'text-red-600 dark:text-red-400' : 'text-foreground'}>{r.value}</span>
                </div>
              ))}
            </div>
            <div className="mt-3 flex items-baseline justify-between rounded-xl border-2 border-foreground/80 px-3 py-2.5">
              <span className="text-sm font-bold">{saiTotals ? 'Shayona bill' : allSai ? 'Sai bill' : 'Net payable'}</span>
              <span className="font-display text-2xl font-bold tabular-nums">{formatRs(amounts.grandTotalPaise)}</span>
            </div>
            {saiTotals && (
              <div className="mt-1.5 flex items-baseline justify-between px-3 text-sm">
                <span className="font-semibold">Both bills</span>
                <span className="font-bold tabular-nums">{formatRs(amounts.grandTotalPaise + saiTotals.grandTotalPaise)}</span>
              </div>
            )}
            <label className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2" title="Printed big on the bill for the tempo driver">
              <span className="text-sm font-semibold">Total bundles <span className="font-normal text-muted-foreground">(optional)</span></span>
              <input type="number" inputMode="numeric" min="1" max={MAX_BUNDLES} step="1" placeholder="—" value={bundles}
                onChange={e => setBundles(e.target.value.replace(/\D/g, '').slice(0, 3))}
                aria-label="Total bundles"
                className="h-10 w-20 rounded-lg border border-input bg-background px-2 text-center text-lg font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-ring" />
            </label>
            <label className="mt-2 flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2" title="Printed with the bundles as 7B/2K">
              <span className="text-sm font-semibold">Total cartons <span className="font-normal text-muted-foreground">(optional)</span></span>
              <input type="number" inputMode="numeric" min="1" max={MAX_CARTONS} step="1" placeholder="—" value={cartons}
                onChange={e => setCartons(e.target.value.replace(/\D/g, '').slice(0, 3))}
                aria-label="Total cartons"
                className="h-10 w-20 rounded-lg border border-input bg-background px-2 text-center text-lg font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-ring" />
            </label>
            {(() => {
              // Carton pack on the order (owner, 7 Dec 2026): no cartons typed = packed in bundles only.
              const warn = billingNotes ? cartonWarning(billingNotes.notes, cartonsNum) : null
              return warn && <p role="status" className="mt-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400">⚠ {warn}</p>
            })()}
            <div className="mt-3 hidden lg:block">
              {generateHint && <p className="mb-2 text-xs text-amber-700 dark:text-amber-400">{generateHint}</p>}
              <button type="button" onClick={() => { void handlePrint().then(focusScan) }} disabled={!canGenerate}
                className="h-12 w-full rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
                {isEdit ? (isSaving ? 'Saving…' : 'Save changes to the bill') : isSaving ? 'Generating…' : forOrder ? 'Bill this order' : onBillGenerated ? 'Generate bill → Receipts' : 'Generate & print bill'}
              </button>
              {directBill && !forOrder && !isEdit && (
                <button type="button" onClick={() => { void saveDraftAndNew() }} disabled={!canSaveDraft}
                  className="mt-2 h-10 w-full rounded-xl border border-border px-4 text-sm font-semibold hover:bg-muted disabled:opacity-50">
                  {savingDraft ? 'Saving draft…' : 'Save as draft & new bill'}
                </button>
              )}
            </div>
            {billLines.length > 0 && (
              <button type="button" onClick={() => setDeleteTarget('__all__')} className="mt-2 w-full rounded-lg px-3 py-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-destructive">
                {isEdit ? 'Discard changes (the bill stays as it was)' : directBill ? 'Clear the bill (discard draft)' : 'Clear all'}
              </button>
            )}
          </aside>
        </div>

        {/* Phones: totals and Generate stay at the bottom, just above the app's bottom menu bar (4rem). */}
        {/* ⚡ Order: the screen covers the app (and its menu bar), so the bar sits at the very bottom. */}
        <div className={`fixed inset-x-0 z-30 border-t border-border bg-background/95 px-3 py-2 backdrop-blur md:bottom-0 lg:hidden ${forOrder || isEdit ? 'bottom-0 pb-[max(0.5rem,env(safe-area-inset-bottom))]' : 'bottom-[calc(4rem+env(safe-area-inset-bottom))]'}`}>
          <div className="mx-auto flex max-w-3xl items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[11px] text-muted-foreground">{saiTotals ? `2 bills (Shayona + Sai) · ${totalQty} box(es)` : `Net payable · ${totalQty} box(es)`}</p>
              <p className="font-display text-lg font-bold tabular-nums text-foreground">{formatRs(amounts.grandTotalPaise + (saiTotals?.grandTotalPaise ?? 0))}</p>
              {generateHint && <p className="truncate text-[11px] text-amber-700 dark:text-amber-400">{generateHint}</p>}
            </div>
            {directBill && !forOrder && !isEdit && (
              <button type="button" onClick={() => { void saveDraftAndNew() }} disabled={!canSaveDraft}
                className="h-12 w-24 shrink-0 rounded-xl border border-border px-2 text-xs font-semibold leading-tight disabled:opacity-50">
                {savingDraft ? 'Saving…' : 'Save draft & new'}
              </button>
            )}
            <button type="button" onClick={() => { void handlePrint() }} disabled={!canGenerate}
              className="h-12 shrink-0 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground disabled:opacity-50">
              {isEdit ? (isSaving ? 'Saving…' : 'Save changes') : isSaving ? 'Generating…' : forOrder ? 'Bill this order' : 'Generate bill'}
            </button>
          </div>
        </div>

        {/* ── Side panel: box without QR, added by hand ── */}
        {handOpen && (
          <SidePanel title="Add a box by hand" onClose={closeHand}>
            <p className="mb-4 text-sm text-muted-foreground">For a box whose QR is damaged or missing, or another brand&apos;s item (OD, Alora …). Other brands go on their own Sai bill (no GST) at 0 % discount.</p>
            <form onSubmit={e => { handleManualAdd(e); closeHand() }} className="space-y-3">
              <div className="relative">
                <label htmlFor="b-art" className="text-sm font-medium">Article</label>
                <input id="b-art" type="text" autoComplete="off" value={artQuery} placeholder="Search article…" autoFocus
                  onChange={e => { setArtQuery(e.target.value); setManualArt(e.target.value.toUpperCase()); setArtSelected(false) }}
                  onFocus={() => setArtSelected(false)}
                  className="mt-1 h-11 w-full rounded-xl border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring" />
                {artQuery && !artSelected && artResults.length > 0 && (
                  <ul className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-xl border border-border bg-popover shadow-xl">
                    {artResults.map(a => (
                      <li key={a} onMouseDown={e => { e.preventDefault(); setArtQuery(a); setManualArt(a.toUpperCase()); setArtSelected(true) }}
                        className="cursor-pointer px-3 py-2 font-mono text-sm hover:bg-muted">{a}</li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-sm font-medium">MRP (₹)
                  <input type="number" min="0" step="0.01" value={manualMrp} onChange={e => setManualMrp(e.target.value)} placeholder="0.00"
                    className="mt-1 h-11 w-full rounded-xl border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring" />
                </label>
                <label className="text-sm font-medium">Boxes
                  <input type="number" min="1" value={manualQty} onChange={e => setManualQty(e.target.value === '' ? '' : parseInt(e.target.value) || 1)}
                    className="mt-1 h-11 w-full rounded-xl border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring" />
                </label>
                <label className="text-sm font-medium">Size <span className="font-normal text-muted-foreground">(optional)</span>
                  <input type="text" value={manualSize} onChange={e => setManualSize(e.target.value)} maxLength={20} autoComplete="off" placeholder="e.g. 7"
                    className="mt-1 h-11 w-full rounded-xl border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring" />
                </label>
                <label className="text-sm font-medium">Colour <span className="font-normal text-muted-foreground">(optional)</span>
                  <input type="text" value={manualColour} onChange={e => setManualColour(e.target.value)} maxLength={40} autoComplete="off" placeholder="e.g. BLACK"
                    className="mt-1 h-11 w-full rounded-xl border border-input bg-background px-3 text-sm uppercase focus:outline-none focus:ring-2 focus:ring-ring" />
                </label>
              </div>
              <label className="block text-sm font-medium">Brand
                <select value={manualBrand} onChange={e => setManualBrand(e.target.value)}
                  className="mt-1 h-11 w-full rounded-xl border border-input bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring">
                  <option value="">From the article master</option>
                  <option value={RELAXO_BRAND}>Relaxo (Sparx, Flite, Bahamas)</option>
                  {COMMON_OTHER_BRANDS.map(b => <option key={b} value={b}>{`${b} — Sai bill`}</option>)}
                  <option value="__new__">+ New brand…</option>
                </select>
              </label>
              {manualBrand === '__new__' && (
                <input type="text" value={newBrand} onChange={e => setNewBrand(e.target.value)} maxLength={40} autoComplete="off" placeholder="Brand name, e.g. PARAGON" aria-label="New brand"
                  className="h-11 w-full rounded-xl border border-input bg-background px-3 text-sm uppercase focus:outline-none focus:ring-2 focus:ring-ring" />
              )}
              <button type="submit" className="h-12 w-full rounded-xl bg-primary text-sm font-bold text-primary-foreground hover:bg-primary/90">Add to bill</button>
            </form>
          </SidePanel>
        )}

        {/* ── Side panel: saved drafts ── */}
        {draftsOpen && directBill && (
          <SidePanel title="Draft bills" onClose={closeDrafts}>
            <p className="mb-4 text-sm text-muted-foreground">Bills that were started and not generated. Every scan is saved as it happens.</p>
            {draftId != null && (
              <div className="mb-3 rounded-xl border-2 border-primary/60 px-3 py-2.5">
                <p className="text-sm font-semibold"><span data-no-translate>{selectedVendor?.name || 'No retailer yet'}</span> <span className="text-muted-foreground">· #{draftId}</span></p>
                <p className="text-xs text-muted-foreground">{`Open now · ${billLines.length} line(s) · ${totalQty} box(es)`}</p>
                {billLines.length > 0 && (
                  <button type="button" onClick={() => { setDraftsOpen(false); void saveDraftAndNew() }} disabled={!canSaveDraft}
                    className="mt-2 rounded-lg border border-border px-2.5 py-1 text-xs font-semibold hover:bg-muted disabled:opacity-50">
                    Start a new bill (keep this as draft)
                  </button>
                )}
              </div>
            )}
            {otherDrafts.length === 0 && <p className="text-sm text-muted-foreground">No other saved drafts.</p>}
            {otherDrafts.length > 0 && (
              <ul className="divide-y divide-border rounded-xl border border-border">
                {otherDrafts.map(d => (
                  <li key={d.id} className="flex items-center gap-2 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium"><span data-no-translate>{d.shopkeeperName || 'No retailer yet'}</span> <span className="text-muted-foreground">· #{d.id}</span></p>
                      <p className="text-[11px] text-muted-foreground">
                        {d.boxes} box{d.boxes === 1 ? '' : 'es'}{d.manualPairs ? ` + ${d.manualPairs} typed` : ''} · {d.billerName || '—'} · {new Date(d.updatedAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                      </p>
                    </div>
                    <button type="button" onClick={() => { setDraftsOpen(false); void resumeDraft(d.id).then(focusScan) }} className="rounded-lg bg-primary px-2.5 py-1.5 text-xs font-semibold text-primary-foreground">Open</button>
                    <button type="button" onClick={() => discardDraftById(d.id)} className="rounded-lg border border-border px-2.5 py-1.5 text-xs text-destructive hover:bg-muted">Discard</button>
                  </li>
                ))}
              </ul>
            )}
          </SidePanel>
        )}

        {articleDialog && (
          <NewArticleDialog
            rawQr={articleDialog.rawQr}
            parsed={articleDialog.parsed}
            mode={articleDialog.mode}
            existingName={articleDialog.existingName}
            saveScan={false}
            closeLabel="Close (the box stays on the bill)"
            onClose={() => { closeArticleDialog(false); focusScan() }}
            onSaveLater={async () => { closeArticleDialog(false); focusScan(); return true }}
            onLinked={async () => { closeArticleDialog(true); focusScan() }}
          />
        )}

        {/* ── Confirm dialog ── */}
        {deleteTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
            <DialogKeys onClose={() => { setDeleteTarget(null); focusScan() }} />
            <div className="w-full max-w-sm space-y-4 rounded-xl border border-border bg-background p-6 shadow-xl">
              <h3 className="text-base font-semibold">{deleteTarget === '__all__' ? (isEdit ? 'Discard your changes?' : 'Clear all items?') : 'Remove this line?'}</h3>
              <p className="text-sm text-muted-foreground">
                {deleteTarget === '__all__'
                  ? isEdit ? 'The bill stays exactly as it was. Boxes scanned in this edit are freed.'
                    : directBill ? 'The draft is discarded and its boxes are freed. Nothing is billed.' : 'All scanned items will be removed from the bill.'
                  : 'All boxes of this line are removed from the bill.'}
              </p>
              <div className="flex gap-2 pt-1">
                <Button data-primary data-destructive variant="destructive" className="flex-1" onClick={() => { void (deleteTarget === '__all__' ? clearBill() : removeLine(deleteTarget)).then(focusScan) }}>
                  {deleteTarget === '__all__' ? (isEdit ? 'Discard changes' : 'Clear all') : 'Remove'}
                </Button>
                <Button data-autofocus variant="outline" className="flex-1" onClick={() => { setDeleteTarget(null); focusScan() }}>Cancel</Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
