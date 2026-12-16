'use client'

// Preview of the printed orders, exactly as they print (owner, 27 Nov 2026: "a preview for print order
// just like billing"). Same shape as the bill preview (components/bill-preview-dialog.tsx): the pages
// are drawn in a frame on this page and printed from there — no pop-up window, so a pop-up blocker
// cannot stop it. Paper choices show the pages each needs; least paper is chosen first.
// Database work: none (the order lines are already on the screen).

import { useEffect, useMemo, useRef, useState } from 'react'
import { Printer, X } from 'lucide-react'
import { estimatePickListPages, pickListHtml, type ColourMode, type FormatEstimate, type Orientation, type PageSize, type PickOrder } from '@/lib/orders/pick-list-print'
import { DialogKeys } from '@/components/dialog-keys'
import { printFrame } from '@/lib/print-preview'

const FORMATS: ReadonlyArray<{ pageSize: PageSize; orientation: Orientation }> = [
  { pageSize: 'A5', orientation: 'portrait' }, { pageSize: 'A5', orientation: 'landscape' },
  { pageSize: 'A4', orientation: 'portrait' }, { pageSize: 'A4', orientation: 'landscape' },
]
const COLOUR_KEY = 'pickList.colour'
const label = (f:{ pageSize: PageSize; orientation: Orientation }) => `${f.pageSize} ${f.orientation === 'portrait' ? '↕' : '↔'}`

export function PickListPreview({ orders, hindiFor, onClose }: {
  orders: PickOrder[]
  /** Hindi shop names (printed beside the English name). Not waited for longer than 4 s. */
  hindiFor: (name: string) => Promise<string>
  onClose: () => void
}) {
  const [est, setEst] = useState<FormatEstimate[] | null>(null)
  const [format, setFormat] = useState<{ pageSize: PageSize; orientation: Orientation } | null>(null)
  const [hindi, setHindi] = useState<string[] | null>(null)
  const [ready, setReady] = useState<{ pages: number } | null>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  // Taken once when the preview opens (a new array from the parent on each render must not redraw it).
  const [list] = useState(orders)
  const hindiRef = useRef(hindiFor)
  // Colour as name or as code (owner, 1 Dec 2026). Name first (every picker knows it); the last
  // choice is remembered on this device.
  const [colour, setColour] = useState<ColourMode>(() => (typeof window !== 'undefined' && localStorage.getItem(COLOUR_KEY) === 'code' ? 'code' : 'name'))
  function pickColour(m: ColourMode) {
    setColour(m)
    try { localStorage.setItem(COLOUR_KEY, m) } catch { /* private mode: not remembered */ }
  }

  useEffect(() => {
    let live = true
    const names = Promise.all(list.map((o) => hindiRef.current(o.shopkeeperName).catch(() => '')))
    Promise.race([names, new Promise<null>((r) => setTimeout(() => r(null), 4000))])
      .then((h) => { if (live) setHindi(h ?? list.map(() => '')) })
    return () => { live = false }
  }, [list])

  useEffect(() => {
    let live = true
    // Pages per paper (drawn off-screen, placed as the print does); least paper preselected once.
    // Counted again when Name / Code changes (codes are shorter: fewer lines wrap).
    estimatePickListPages(list, colour)
      .then((r) => { if (!live) return; setEst(r); setFormat((f) => f ?? (r[0] ? { pageSize: r[0].pageSize, orientation: r[0].orientation } : { pageSize: 'A5', orientation: 'portrait' })) })
      .catch(() => { if (live) setFormat((f) => f ?? { pageSize: 'A5', orientation: 'portrait' }) })
    return () => { live = false }
  }, [list, colour])

  const html = useMemo(() => {
    if (!format || !hindi) return ''
    const named = list.map((o, i) => ({ ...o, hindiName: hindi[i] || undefined }))
    return pickListHtml(named, format.pageSize, format.orientation, { autoPrint: false, colour })
  }, [list, format, hindi, colour])

  // The frame says when its pages are placed; printing before that would print a blank sheet.
  useEffect(() => {
    setReady(null)
    function onMessage(e: MessageEvent) {
      if (e.source !== frame.current?.contentWindow) return
      const d = e.data as { pickList?: string; pages?: number } | null
      if (d?.pickList === 'ready') setReady({ pages: Number(d.pages) || 0 })
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [html])

  function print() {
    const w = frame.current?.contentWindow
    if (!w || !ready) return
    printFrame(w)
  }

  const pairs = list.reduce((s, o) => s + o.items.reduce((t, i) => t + i.quantityOrdered, 0), 0)
  const pagesFor = (f: { pageSize: PageSize; orientation: Orientation }) => est?.find((e) => e.pageSize === f.pageSize && e.orientation === f.orientation)?.pages
  const least = est?.[0]

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/70" role="dialog" aria-modal="true" aria-label="Print orders preview">
      <DialogKeys onClose={onClose} />
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-card px-3 py-2.5 sm:px-4">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold text-foreground">Print orders</p>
          <p className="truncate text-xs text-muted-foreground">
            {list.length} order{list.length === 1 ? '' : 's'} · {pairs} pairs{ready ? ` · ${ready.pages} page${ready.pages === 1 ? '' : 's'}` : ''}
          </p>
        </div>
        <div className="flex rounded-lg border border-border p-0.5" role="group" aria-label="Colour shown as">
          {(['name', 'code'] as const).map((m) => (
            <button key={m} type="button" onClick={() => pickColour(m)} aria-pressed={colour === m}
              title={m === 'name' ? 'Colour name (BLACK OLIVE)' : 'Colour code (BKOL); a colour without a code shows its name'}
              className={`rounded-md px-2.5 py-1.5 text-xs font-semibold ${colour === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
              {m === 'name' ? 'Name' : 'Code'}
            </button>
          ))}
        </div>
        <div className="flex rounded-lg border border-border p-0.5" role="group" aria-label="Paper">
          {FORMATS.map((f) => {
            const on = format?.pageSize === f.pageSize && format?.orientation === f.orientation
            const n = pagesFor(f)
            const isLeast = least && least.pageSize === f.pageSize && least.orientation === f.orientation
            return (
              <button key={label(f)} type="button" onClick={() => setFormat(f)} aria-pressed={on}
                title={`${f.pageSize} ${f.orientation}${n ? ` · ${n} page${n === 1 ? '' : 's'}` : ''}${isLeast ? ' · least paper' : ''}`}
                className={`rounded-md px-2 py-1 text-left text-xs font-semibold leading-tight ${on ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
                <span className="block">{label(f)}</span>
                <span className={`block text-[10px] font-normal ${on ? 'opacity-90' : ''}`}>{n ? `${n} pg${isLeast ? ' ✓' : ''}` : '…'}</span>
              </button>
            )
          })}
        </div>
        <button type="button" onClick={print} disabled={!ready} aria-label="Print these orders" title="Print"
          className="flex h-10 items-center gap-2 rounded-lg bg-primary px-3.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
          <Printer className="h-4 w-4" aria-hidden /><span className="hidden sm:inline">Print</span>
        </button>
        <button type="button" onClick={onClose} aria-label="Close preview"
          className="flex h-10 w-10 items-center justify-center rounded-lg border border-border hover:bg-muted">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div className="relative min-h-0 flex-1 bg-neutral-300 dark:bg-neutral-800">
        {!html && <p className="p-6 text-center text-sm text-muted-foreground">Preparing the pages…</p>}
        {html && <iframe ref={frame} title="Printed orders" srcDoc={html} className="h-full w-full border-0" />}
      </div>
    </div>
  )
}
