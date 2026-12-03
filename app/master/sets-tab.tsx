'use client'

import { useState, useTransition, useRef } from 'react'
import { useListKeys } from '@/lib/shortcuts/list'
import { saveSet, deleteSet } from '@/app/actions/sets'
import type { OrderSet } from '@/app/actions/sets'
import { DialogKeys } from '@/components/dialog-keys'

export type { OrderSet }

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Serialize quantities map to a display string like "6×1, 7×2, 8×2, 9×2, 10×1" */
function qtyDisplay(q: Record<string, number>): string {
  return Object.entries(q)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `${k}×${v}`)
    .join(', ')
}

// The form (owner, 4 Dec 2026: typing "6:1, 7:2, …" was hard): From / To size makes one row per
// size at 1 pair, − / + change the pairs, and the name fills itself as "6x10 - 6" (sizes, pairs).

type SizeRow = { size: string; qty: number }

const MAX_SPAN = 15 // sizes in one set; a typo like 6 → 100 must not make 95 rows
const sizeSort = (a: string, b: string) => Number(a) - Number(b) || a.localeCompare(b)

/** Rows for sizes from..to; a size already in the form keeps its pairs, a new one starts at 1. */
function rangeRows(from: string, to: string, prev: SizeRow[]): SizeRow[] | null {
  const f = Number(from), t = Number(to)
  if (!Number.isInteger(f) || !Number.isInteger(t) || f < 0 || t < f || t - f >= MAX_SPAN) return null
  const out: SizeRow[] = []
  for (let s = f; s <= t; s++) out.push({ size: String(s), qty: prev.find(r => r.size === String(s))?.qty ?? 1 })
  return out
}

/** "6x10 - 6": first and last size with pairs, and the total pairs. */
function suggestName(rows: SizeRow[]): string {
  const used = rows.filter(r => r.qty > 0)
  if (used.length === 0) return ''
  const total = used.reduce((t, r) => t + r.qty, 0)
  const first = used[0].size, last = used[used.length - 1].size
  return `${first === last ? first : `${first}x${last}`} - ${total}`
}

// ── Component ─────────────────────────────────────────────────────────────────

interface Props {
  initialSets: OrderSet[]
  onListChange?: (list: OrderSet[]) => void
}

export function SetsTab({ initialSets, onListChange }: Props) {
  // Keyboard: ↑↓ / j k rows, Enter edits, / filters, n new (lib/shortcuts/list.ts).
  const listRef = useRef<HTMLDivElement>(null)
  useListKeys(listRef, { label: 'Sets list', newLabel: 'New set', onNew: () => openAdd() })
  const [sets, setSets] = useState<OrderSet[]>(initialSets)

  function updateSets(next: OrderSet[]) {
    setSets(next)
    onListChange?.(next)
  }

  // ── Modal state ──
  const [modalMode, setModalMode] = useState<'add' | 'edit' | null>(null)
  const [editTarget, setEditTarget] = useState<OrderSet | null>(null)
  const [formName, setFormName] = useState('')
  // Until the name is typed by hand it follows the sizes and pairs ("6x10 - 6").
  const [nameTyped, setNameTyped] = useState(false)
  const [fromSize, setFromSize] = useState('')
  const [toSize, setToSize] = useState('')
  const [rows, setRows] = useState<SizeRow[]>([])
  const [formError, setFormError] = useState('')
  const shownName = nameTyped ? formName : suggestName(rows)
  const totalPairs = rows.reduce((t, r) => t + r.qty, 0)
  const rangeBad = (fromSize !== '' && toSize !== '') && !rangeRows(fromSize, toSize, [])

  function changeRange(from: string, to: string) {
    setFromSize(from)
    setToSize(to)
    const next = rangeRows(from, to, rows)
    if (next) setRows(next)
  }

  function changeQty(size: string, delta: number) {
    setRows(prev => prev.map(r => r.size === size ? { ...r, qty: Math.max(0, Math.min(99, r.qty + delta)) } : r))
  }
  const [isSaving, startSave] = useTransition()

  // ── Delete state ──
  const [deleteTarget, setDeleteTarget] = useState<OrderSet | null>(null)
  const [isDeleting, startDelete] = useTransition()

  function openAdd() {
    setFormName('')
    setNameTyped(false)
    setFromSize('')
    setToSize('')
    setRows([])
    setFormError('')
    setEditTarget(null)
    setModalMode('add')
  }

  function openEdit(s: OrderSet) {
    const existing = Object.entries(s.quantities)
      .filter(([, v]) => v > 0)
      .sort(([a], [b]) => sizeSort(a, b))
      .map(([size, qty]) => ({ size, qty }))
    // Sizes 6..10 with a gap (no 8) still open as 6 to 10; the missing size shows at 0.
    const from = existing[0]?.size ?? ''
    const to = existing[existing.length - 1]?.size ?? ''
    const ranged = rangeRows(from, to, existing)
    const formRows = ranged ? ranged.map(r => ({ ...r, qty: existing.find(e => e.size === r.size)?.qty ?? 0 })) : existing
    setFormName(s.name)
    // A name in the "6x10 - 6" form keeps following the pairs; any other name is kept as typed.
    setNameTyped(s.name.trim() !== suggestName(formRows))
    setFromSize(ranged ? from : '')
    setToSize(ranged ? to : '')
    setRows(formRows)
    setFormError('')
    setEditTarget(s)
    setModalMode('edit')
  }

  function handleSave() {
    const name = shownName.trim()
    const quantities = Object.fromEntries(rows.filter(r => r.qty > 0).map(r => [r.size, r.qty]))
    if (Object.keys(quantities).length === 0) {
      setFormError('Enter From and To size, and at least one pair.')
      return
    }
    if (!name) { setFormError('Set name is required.'); return }
    // The name is unique (order_sets_name_unique); say so here instead of a failed save.
    if (sets.some(s => s.id !== editTarget?.id && s.name.trim().toLowerCase() === name.toLowerCase())) {
      setFormError(`A set named "${name}" already exists. Change the name.`)
      return
    }
    setFormError('')
    startSave(async () => {
      try {
        const updated = await saveSet({
          name,
          quantities,
          ...(editTarget ? { id: editTarget.id } : {}),
        })
        updateSets(updated)
        setModalMode(null)
      } catch (err) {
        setFormError((err as Error).message ?? 'Save failed.')
      }
    })
  }

  function handleDeleteConfirm() {
    if (!deleteTarget) return
    startDelete(async () => {
      const updated = await deleteSet(deleteTarget.id)
      updateSets(updated)
      setDeleteTarget(null)
    })
  }

  const inputCls = 'w-full rounded-lg border border-border bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring'

  return (
    <div ref={listRef}>
      {/* ── Toolbar ── */}
      <div className="flex items-center justify-between mb-4">
        <p className="text-xs text-muted-foreground">
          Define size+quantity templates that salesmen can apply in one tap when creating orders.
        </p>
        <button
          onClick={openAdd}
          className="ml-4 shrink-0 rounded-lg bg-foreground text-background px-4 py-2 text-sm font-semibold hover:opacity-90 transition-opacity"
        >
          + Add Set
        </button>
      </div>

      {sets.length === 0 && (
        <p className="text-center py-10 text-sm text-muted-foreground">No sets defined yet</p>
      )}

      {/* ── Mobile: card list ── */}
      <div className="sm:hidden space-y-3">
        {sets.map(s => (
          <div key={s.id} data-list-row className="rounded-2xl border border-border bg-card overflow-hidden">
            <div className="px-4 pt-4 pb-3">
              <p className="font-semibold text-base text-foreground">{s.name}</p>
              <p className="text-xs text-muted-foreground mt-1 break-all">
                {qtyDisplay(s.quantities) || '—'}
              </p>
            </div>
            <div className="border-t border-border px-4 py-3 flex gap-2">
              <button
                type="button"
                data-row-open
                onClick={() => openEdit(s)}
                className="flex-1 rounded-xl border border-border bg-background py-2.5 text-sm font-medium hover:bg-muted active:scale-95 transition-all"
              >
                Edit
              </button>
              <button
                onClick={() => setDeleteTarget(s)}
                className="flex-1 rounded-xl border border-red-200 bg-background py-2.5 text-sm font-medium text-red-600 hover:bg-red-50 active:scale-95 transition-all dark:border-red-800 dark:text-red-400 dark:hover:bg-red-900/20"
              >
                Delete
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* ── Desktop: table ── */}
      <div className="hidden sm:block rounded-xl border border-border overflow-hidden">
        <div className="overflow-x-auto">
        <table className="w-full text-sm table-fixed">
          <thead className="bg-muted/50 border-b border-border">
            <tr>
              <th className="text-left pl-4 pr-2 py-2.5 font-semibold text-[11px] text-muted-foreground uppercase tracking-wide whitespace-nowrap w-[48px]">ID</th>
              <th className="text-left px-2 py-2.5 font-semibold text-[11px] text-muted-foreground uppercase tracking-wide whitespace-nowrap w-[140px]">Set Name</th>
              <th className="text-left px-2 py-2.5 font-semibold text-[11px] text-muted-foreground uppercase tracking-wide">Sizes × Qtys</th>
              <th className="pr-4 pl-2 py-2.5 w-[140px] whitespace-nowrap"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {sets.map(s => (
              <tr key={s.id} data-list-row className="hover:bg-muted/30 transition-colors">
                <td className="pl-4 pr-2 py-3 font-mono text-xs text-muted-foreground">{s.id}</td>
                <td className="px-2 py-3 font-medium text-foreground truncate">{s.name}</td>
                <td className="px-2 py-3 text-xs text-muted-foreground truncate">
                  {qtyDisplay(s.quantities) || '—'}
                </td>
                <td className="pr-4 pl-2 py-3 whitespace-nowrap w-[140px]">
                  <div className="flex gap-1.5 justify-end">
                    <button
                      type="button"
                      data-row-open
                      onClick={() => openEdit(s)}
                      className="rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-muted transition-colors"
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => setDeleteTarget(s)}
                      className="rounded-md border border-red-200 px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50 transition-colors dark:border-red-800 dark:text-red-400 dark:hover:bg-red-900/20"
                    >
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>

      {/* ── Add / Edit Modal ── */}
      {modalMode && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm"
          onClick={() => setModalMode(null)}
        >
          <DialogKeys onClose={() => setModalMode(null)} />
          <div
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl border border-border bg-background shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            {/* Drag handle (mobile only) */}
            <div className="sm:hidden flex justify-center pt-3 pb-1">
              <div className="w-10 h-1 rounded-full bg-border" />
            </div>

            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <p className="font-semibold text-base text-foreground">
                {modalMode === 'add' ? 'Add Set' : 'Edit Set'}
              </p>
              <button
                onClick={() => setModalMode(null)}
                className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-muted transition-colors"
              >
                <svg className="w-4 h-4 text-muted-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto max-h-[65vh]">
              {formError && (
                <p role="alert" className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20 rounded-lg px-3 py-2">{formError}</p>
              )}

              {/* Sizes: From / To (number keypad on phones) */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="set-from" className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1">
                    From size *
                  </label>
                  <input
                    id="set-from"
                    data-autofocus
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={fromSize}
                    onChange={e => changeRange(e.target.value.replace(/\D/g, ''), toSize)}
                    className={`${inputCls} text-center text-base font-semibold tabular-nums`}
                    placeholder="6"
                  />
                </div>
                <div>
                  <label htmlFor="set-to" className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1">
                    To size *
                  </label>
                  <input
                    id="set-to"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={toSize}
                    onChange={e => changeRange(fromSize, e.target.value.replace(/\D/g, ''))}
                    className={`${inputCls} text-center text-base font-semibold tabular-nums`}
                    placeholder="10"
                  />
                </div>
              </div>
              {rangeBad && (
                <p className="-mt-2 text-xs text-amber-600 dark:text-amber-400">
                  To size must be the same as or bigger than From size (at most {MAX_SPAN} sizes).
                </p>
              )}

              {/* Pairs per size */}
              {rows.length > 0 && (
                <div>
                  <p className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide mb-1">Pairs per size</p>
                  <ul className="divide-y divide-border rounded-xl border border-border">
                    {rows.map(r => (
                      <li key={r.size} className={`flex items-center justify-between px-3 py-1.5 ${r.qty === 0 ? 'opacity-50' : ''}`}>
                        <span className="text-base font-bold tabular-nums">Size {r.size}</span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => changeQty(r.size, -1)}
                            disabled={r.qty === 0}
                            aria-label={`Less for size ${r.size}`}
                            className="h-10 w-10 rounded-lg border border-border text-lg font-semibold hover:bg-muted active:scale-95 transition-all disabled:opacity-30"
                          >
                            −
                          </button>
                          <span className="w-9 text-center text-base font-bold tabular-nums" aria-live="polite">{r.qty}</span>
                          <button
                            type="button"
                            onClick={() => changeQty(r.size, 1)}
                            aria-label={`More for size ${r.size}`}
                            className="h-10 w-10 rounded-lg border border-border text-lg font-semibold hover:bg-muted active:scale-95 transition-all"
                          >
                            +
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1.5 flex justify-between text-xs text-muted-foreground">
                    <span>A size at 0 is left out of the set.</span>
                    <span>Total <span className="font-semibold text-foreground tabular-nums">{totalPairs}</span> pairs</span>
                  </p>
                </div>
              )}

              <div>
                <label htmlFor="set-name" className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1">
                  Set Name *
                </label>
                <input
                  id="set-name"
                  value={shownName}
                  onChange={e => { setFormName(e.target.value); setNameTyped(true) }}
                  className={inputCls}
                  placeholder="Fills in from the sizes, e.g. 6x10 - 6"
                />
                {!nameTyped && shownName && (
                  <p className="text-[11px] text-muted-foreground mt-1">Filled in from the sizes and pairs. Type to change it.</p>
                )}
              </div>
            </div>

            <div className="flex gap-2 px-5 py-4 border-t border-border">
              <button
                onClick={() => setModalMode(null)}
                disabled={isSaving}
                className="flex-1 rounded-xl border border-border px-3 py-3 text-sm font-medium hover:bg-muted transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button data-primary
                onClick={handleSave}
                disabled={isSaving}
                className="flex-1 rounded-xl bg-foreground text-background px-3 py-3 text-sm font-semibold hover:opacity-90 active:scale-95 transition-all disabled:opacity-60"
              >
                {isSaving ? 'Saving…' : modalMode === 'add' ? 'Add Set' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Delete confirm dialog ── */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm"
          onClick={() => setDeleteTarget(null)}
        >
          <DialogKeys onClose={() => setDeleteTarget(null)} />
          <div
            className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl border border-border bg-background shadow-2xl p-5"
            onClick={e => e.stopPropagation()}
          >
            <div className="sm:hidden flex justify-center mb-4">
              <div className="w-10 h-1 rounded-full bg-border" />
            </div>
            <p className="font-semibold text-base text-foreground mb-1">Delete Set</p>
            <p className="text-sm text-muted-foreground mb-5">
              Delete <span className="font-medium text-foreground">{deleteTarget.name}</span>? This cannot be undone.
            </p>
            <div className="flex gap-2">
              <button data-autofocus
                onClick={() => setDeleteTarget(null)}
                disabled={isDeleting}
                className="flex-1 rounded-xl border border-border px-3 py-3 text-sm font-medium hover:bg-muted transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button data-primary data-destructive
                onClick={handleDeleteConfirm}
                disabled={isDeleting}
                className="flex-1 rounded-xl bg-red-600 text-white px-3 py-3 text-sm font-semibold hover:bg-red-700 active:scale-95 transition-all disabled:opacity-60"
              >
                {isDeleting ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
