'use client'

// Article note on an order (owner, 3 Dec 2026; lib/orders/article-notes.ts): the tag every order
// view shows under the article, and the editor in New Order (MRP only: the article's MRPs or any
// MRP; words). Mix is a colour since 4 Dec 2026 (lib/orders/mix-colour.ts), not a note.
// Carton pack + Disc % (owner, 7 Dec 2026): a toggle and the party's own line discount.

import { useEffect, useState } from 'react'
import { getArticleMrps } from '@/app/actions/orders'
import { NOTE_TEXT_MAX, cleanNote, formatMrp, noteLabel, type ArticleNote } from '@/lib/orders/article-notes'

/** The note as a small amber tag; nothing when there is no note. */
export function ArticleNoteChip({ note, className = '' }: { note: ArticleNote | null | undefined; className?: string }) {
  const label = noteLabel(note)
  if (!label) return null
  return (
    <span
      className={`inline-block max-w-full whitespace-normal break-words rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px] font-semibold leading-snug text-amber-900 dark:border-amber-700/60 dark:bg-amber-900/30 dark:text-amber-200 ${className}`}
    >
      {label}
    </span>
  )
}

// Known MRPs per article, asked once per article while the screen is open (one small query).
const mrpCache = new Map<string, Promise<number[]>>()
function knownMrps(artNumber: string): Promise<number[]> {
  const key = artNumber.trim().toUpperCase()
  let p = mrpCache.get(key)
  if (!p) {
    p = getArticleMrps(artNumber).catch(() => { mrpCache.delete(key); return [] })
    mrpCache.set(key, p)
  }
  return p
}

interface EditorProps {
  artNumber: string
  note: ArticleNote | null
  onChange: (note: ArticleNote | null) => void
  onDone: () => void
}

/** New Order: set the note of one article. Every change is kept at once (the order is saved later). */
export function ArticleNoteEditor({ artNumber, note, onChange, onDone }: EditorProps) {
  const [mrps, setMrps] = useState<number[] | null>(null)
  // Typed MRP shown as typed ("4", "49", "499"); the note keeps the number.
  const [otherMrp, setOtherMrp] = useState(() => (note?.mrp != null ? String(note.mrp) : ''))
  // Words as typed (the note keeps them trimmed — a space typed at the end must stay in the box).
  const [text, setText] = useState(note?.text ?? '')
  // Disc % as typed ("3", "35", "35.5").
  const [disc, setDisc] = useState(() => (note?.disc != null ? String(note.disc) : ''))

  useEffect(() => {
    let live = true
    knownMrps(artNumber).then((m) => { if (live) setMrps(m) })
    return () => { live = false }
  }, [artNumber])

  // A typed MRP that is not one of the buttons stays in the box.
  useEffect(() => {
    if (mrps && note?.mrp != null && mrps.includes(note.mrp)) setOtherMrp('')
  }, [mrps])

  const set = (patch: Partial<ArticleNote>, drop: (keyof ArticleNote)[] = []) => {
    // Mix moved to the colours (MIX, owner 4 Dec 2026): an older note's Mix goes when the note is changed.
    const next: Record<string, unknown> = { ...(note ?? {}), ...patch }
    delete next.mix
    for (const k of drop) delete next[k]
    onChange(cleanNote(next))
  }
  const pickMrp = (m: number) => {
    setOtherMrp('')
    if (note?.mrp === m) set({}, ['mrp'])
    else set({ mrp: m })
  }
  const typeMrp = (raw: string) => {
    const v = raw.replace(/[^0-9.]/g, '').slice(0, 8)
    setOtherMrp(v)
    const n = Number(v)
    if (v && Number.isFinite(n) && n > 0) set({ mrp: n })
    else set({}, ['mrp'])
  }
  const typeDisc = (raw: string) => {
    let v = raw.replace(/[^0-9.]/g, '').slice(0, 5)
    if (Number(v) > 100) v = '100'
    setDisc(v)
    const n = Number(v)
    if (v && Number.isFinite(n) && n >= 0) set({ disc: n })
    else set({}, ['disc'])
  }

  const chip = (on: boolean) =>
    `h-9 rounded-lg border px-2.5 text-sm font-semibold tabular-nums transition-colors ${
      on ? 'border-primary bg-primary text-primary-foreground'
         : 'border-border bg-background text-foreground hover:bg-muted'}`

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-muted/30 px-2.5 py-2"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        // Enter in a box closes the note (it is inside the order form: never submit the order from here).
        if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); onDone() }
        else if (e.key === 'Escape') { e.preventDefault(); onDone() }
      }}>
      {/* Carton pack (not bundles) and the party's own Disc % on this article */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={chip(!!note?.carton)} aria-pressed={!!note?.carton}
          onClick={() => (note?.carton ? set({}, ['carton']) : set({ carton: true }))}>
          Carton pack
        </button>
        <label className="flex items-center gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Disc</span>
          <span className="relative">
            <input
              type="text" inputMode="decimal" value={disc} onChange={(e) => typeDisc(e.target.value)}
              aria-label={`Discount % for ${artNumber}`} placeholder="—"
              className="h-9 w-16 rounded-lg border border-border bg-background pl-2 pr-5 text-sm text-foreground tabular-nums focus:outline-none focus:ring-2 focus:ring-ring"
            />
            <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-sm text-muted-foreground" aria-hidden>%</span>
          </span>
        </label>
      </div>
      {/* MRP only: the article's known MRPs, or type one */}
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`MRP only for ${artNumber}`}>
        <span className="text-xs font-medium text-muted-foreground">MRP only</span>
        {mrps?.map((m) => (
          <button key={m} type="button" className={chip(note?.mrp === m)} aria-pressed={note?.mrp === m} onClick={() => pickMrp(m)}>
            {formatMrp(m)}
          </button>
        ))}
        <span className="relative">
          <span className="pointer-events-none absolute inset-y-0 left-2 flex items-center text-sm text-muted-foreground" aria-hidden>₹</span>
          <input
            type="text" inputMode="decimal" value={otherMrp} onChange={(e) => typeMrp(e.target.value)}
            aria-label={`Other MRP for ${artNumber}`} placeholder={mrps?.length ? 'other' : 'MRP'}
            className="h-9 w-20 rounded-lg border border-border bg-background pl-5 pr-2 text-sm text-foreground tabular-nums focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </span>
      </div>
      <input
        type="text" value={text} maxLength={NOTE_TEXT_MAX}
        onChange={(e) => { setText(e.target.value); set({ text: e.target.value }) }}
        aria-label={`Note for ${artNumber}`} placeholder="Note (optional)"
        className="h-9 min-w-[10rem] flex-1 rounded-lg border border-border bg-background px-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
      />
      <div className="ml-auto flex shrink-0 gap-1.5">
        {note && (
          <button type="button" onClick={() => { setOtherMrp(''); setText(''); setDisc(''); onChange(null) }}
            className="h-9 rounded-lg px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">Clear</button>
        )}
        <button type="button" onClick={onDone}
          className="h-9 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90">Done</button>
      </div>
    </div>
  )
}
