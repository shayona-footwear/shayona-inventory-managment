'use client'

// Article note on an order (owner, 3 Dec 2026; lib/orders/article-notes.ts): the tag every order
// view shows under the article, and the editor in New Order (Mix, the article's MRPs, any MRP,
// words).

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
      <span aria-hidden>📝 </span>{label}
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
    const next: Record<string, unknown> = { ...(note ?? {}), ...patch }
    for (const k of drop) delete next[k]
    onChange(cleanNote(next))
  }
  const pickMix = () => {
    setOtherMrp('')
    if (note?.mix) set({}, ['mix'])
    else set({ mix: true }, ['mrp'])
  }
  const pickMrp = (m: number) => {
    setOtherMrp('')
    if (note?.mrp === m) set({}, ['mrp'])
    else set({ mrp: m }, ['mix'])
  }
  const typeMrp = (raw: string) => {
    const v = raw.replace(/[^0-9.]/g, '').slice(0, 8)
    setOtherMrp(v)
    const n = Number(v)
    if (v && Number.isFinite(n) && n > 0) set({ mrp: n }, ['mix'])
    else set({}, ['mrp'])
  }

  const chip = (on: boolean) =>
    `min-h-9 rounded-lg border px-3 text-sm font-semibold transition-colors ${
      on ? 'border-amber-500 bg-amber-500 text-white dark:border-amber-500 dark:bg-amber-600'
         : 'border-border bg-background text-foreground hover:bg-muted'}`

  return (
    <div className="space-y-2 rounded-lg border border-amber-300/70 bg-amber-50/60 p-2.5 dark:border-amber-700/50 dark:bg-amber-900/15"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        // Enter in a box closes the note (it is inside the order form: never submit the order from here).
        if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); onDone() }
        else if (e.key === 'Escape') { e.preventDefault(); onDone() }
      }}>
      <p className="text-xs font-semibold text-foreground">Note for {artNumber}</p>
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={chip(!!note?.mix)} aria-pressed={!!note?.mix} onClick={pickMix}>Mix</button>
        {mrps === null && <span className="px-1 text-xs text-muted-foreground">MRPs…</span>}
        {mrps?.map((m) => (
          <button key={m} type="button" className={chip(note?.mrp === m)} aria-pressed={note?.mrp === m} onClick={() => pickMrp(m)}>
            {formatMrp(m)}
          </button>
        ))}
        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          <span>MRP ₹</span>
          <input
            type="text" inputMode="decimal" value={otherMrp} onChange={(e) => typeMrp(e.target.value)}
            aria-label={`Other MRP for ${artNumber}`} placeholder="other"
            className="h-9 w-20 rounded-lg border border-border bg-background px-2 text-sm text-foreground tabular-nums focus:outline-none focus:ring-2 focus:ring-ring"
          />
        </label>
      </div>
      <input
        type="text" value={text} maxLength={NOTE_TEXT_MAX}
        onChange={(e) => { setText(e.target.value); set({ text: e.target.value }) }}
        aria-label={`Note for ${artNumber}`} placeholder="Anything else (optional)"
        className="h-9 w-full rounded-lg border border-border bg-background px-2.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          {note?.mrp != null ? 'Billing warns if another MRP is scanned.' : ''}
        </span>
        <div className="flex shrink-0 gap-1.5">
          {note && (
            <button type="button" onClick={() => { setOtherMrp(''); setText(''); onChange(null) }}
              className="min-h-9 rounded-lg px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">Clear</button>
          )}
          <button type="button" onClick={onDone}
            className="min-h-9 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90">Done</button>
        </div>
      </div>
    </div>
  )
}
