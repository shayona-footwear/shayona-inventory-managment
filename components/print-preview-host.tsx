'use client'

// The shared print preview (lib/print-preview.ts): the page exactly as it prints, in a frame on this
// page, with Print and Close — same look as the bill preview. Mounted once in the app shell.
// Print is enabled when the frame has loaded (bills lay themselves out into pages as they load).

import { useEffect, useRef, useState } from 'react'
import { Printer, X } from 'lucide-react'
import { DialogKeys } from './dialog-keys'
import { closePrintPreview, currentPrintPreview, PRINT_PREVIEW_EVENT, type PrintPreviewState } from '@/lib/print-preview'

export function PrintPreviewHost() {
  const [p, setP] = useState<PrintPreviewState | null>(() => currentPrintPreview())
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const frame = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    const on = (e: Event) => setP((e as CustomEvent<PrintPreviewState | null>).detail)
    window.addEventListener(PRINT_PREVIEW_EVENT, on)
    return () => window.removeEventListener(PRINT_PREVIEW_EVENT, on)
  }, [])

  if (!p) return null
  const ready = !!p.html && loadedFor === p.html

  function print() {
    const w = frame.current?.contentWindow
    if (!w || !ready) return
    w.focus()
    w.print()
  }

  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-black/70" role="dialog" aria-modal="true" aria-label={`Print preview: ${p.title}`}>
      <DialogKeys onClose={closePrintPreview} />
      <div className="flex items-center gap-2 border-b border-border bg-card px-3 py-2.5 sm:px-4">
        <p className="min-w-0 flex-1 truncate text-sm font-bold text-foreground" data-no-translate>{p.title}</p>
        <button type="button" data-primary onClick={print} disabled={!ready} aria-label="Print" title="Print"
          className="flex h-10 items-center gap-2 rounded-lg bg-primary px-3.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
          <Printer className="h-4 w-4" aria-hidden /><span className="hidden sm:inline">Print</span>
        </button>
        <button type="button" onClick={closePrintPreview} aria-label="Close preview"
          className="flex h-10 w-10 items-center justify-center rounded-lg border border-border hover:bg-muted">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div className="relative min-h-0 flex-1 bg-neutral-300 dark:bg-neutral-800">
        {p.error && <p role="alert" className="p-6 text-center text-sm text-red-600 dark:text-red-400">{p.error}</p>}
        {!p.error && !p.html && <p className="p-6 text-center text-sm text-muted-foreground">Preparing…</p>}
        {p.html && (
          <iframe key={p.id} ref={frame} title={p.title} srcDoc={p.html} onLoad={() => setLoadedFor(p.html)}
            className="h-full w-full border-0 bg-white" />
        )}
      </div>
    </div>
  )
}
