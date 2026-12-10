'use client'

// Direct bill of an order: the order check (owner, 4 Dec 2026: "confusing to check if the article was in
// the order or not, the scrolling list becomes quite big"). One card per ordered article; each colour a
// row of size chips (got / ordered). Size and colour changes sit in the article's own card, marked;
// articles not on the order are listed apart. A filter replaces the long scroll, and the card of the box
// just scanned is marked and scrolled to inside the panel (the page does not move). Screen only, 0 queries.

import { useEffect, useRef, useState } from 'react'
import type { OrderCheck } from '@/lib/billing/order-receipt'
import { noteFor, noteKey, type ArticleNotes } from '@/lib/orders/article-notes'
import { ArticleNoteChip } from '@/components/orders/article-note'

/** CheckArticle.key of the box just scanned, or NOT_ORDERED_KEY; null = none. */
export const NOT_ORDERED_KEY = '__not_ordered'

// Size change (a size not ordered, in an ordered colour) and colour change (a colour not ordered) in
// different colours (owner, 5 Dec 2026: both violet could not be told apart).
const SIZE_TEXT = 'text-sky-700 dark:text-sky-300'
const SIZE_CHIP = 'border-sky-400 bg-sky-500/10 text-sky-800 dark:text-sky-200'
const COLOUR_TEXT = 'text-pink-700 dark:text-pink-300'
const COLOUR_CHIP = 'border-pink-400 bg-pink-500/10 text-pink-800 dark:text-pink-200'

type Filter = 'all' | 'short' | 'changed' | 'notOrdered'

export function OrderCheckPanel({ check, notes, lastKey }: { check: OrderCheck; notes: ArticleNotes | null; lastKey: string | null }) {
  const [filter, setFilter] = useState<Filter>('all')
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const list = listRef.current
    const card = lastKey ? list?.querySelector<HTMLElement>(`[data-check-key="${CSS.escape(lastKey)}"]`) : null
    if (!list || !card) return
    const top = card.offsetTop // the list is position: relative
    if (top < list.scrollTop || top + card.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTo({ top: Math.max(0, top - 8), behavior: 'smooth' })
  }, [lastKey, check])

  const allNotes = notes ?? {}
  // A note whose article has no card (should not happen) is still shown.
  const orphanNotes = Object.keys(allNotes).filter(k => !check.articles.some(a => noteKey(a.artNumber) === k))
  const changedCount = (a: OrderCheck['articles'][number]) => a.changes.size + a.changes.colour + a.changes.more
  const short = check.articles.filter(a => a.got < a.ordered)
  const changed = check.articles.filter(a => changedCount(a) > 0)
  const notOrderedBoxes = check.notOrdered.reduce((t, e) => t + e.qty, 0)
  const shown = filter === 'short' ? short : filter === 'changed' ? changed : filter === 'notOrdered' ? [] : check.articles
  const showNotOrdered = (filter === 'all' || filter === 'notOrdered') && check.notOrdered.length > 0
  const filters = [
    { key: 'all', label: 'All', n: check.articles.length, tone: '' },
    { key: 'short', label: 'Not complete', n: short.length, tone: 'text-amber-700 dark:text-amber-300' },
    { key: 'changed', label: 'Changes', n: changed.length, tone: 'text-violet-700 dark:text-violet-300' },
    { key: 'notOrdered', label: 'Not on order', n: notOrderedBoxes, tone: 'text-red-700 dark:text-red-300' },
  ] as const

  return (
    <div className="border-t border-border">
      <div className="flex flex-wrap items-center gap-1.5 px-4 py-2" role="group" aria-label="Show">
        {filters.filter(f => f.key === 'all' || f.n > 0 || filter === f.key).map(f => (
          <button key={f.key} type="button" aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}
            className={`h-8 rounded-full border px-3 text-xs font-semibold ${filter === f.key ? 'border-primary bg-primary text-primary-foreground' : `border-border bg-background hover:bg-muted ${f.tone}`}`}>
            {`${f.label} ${f.n}`}
          </button>
        ))}
      </div>
      <div ref={listRef} className="relative max-h-[55vh] overflow-y-auto border-t border-border lg:max-h-[26rem]">
        {orphanNotes.length > 0 && (
          <ul className="space-y-1 border-b border-border px-4 py-2" aria-label="Notes on the order">
            {orphanNotes.map(art => (
              <li key={art} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold" data-no-translate>{art}</span>
                <ArticleNoteChip note={noteFor(allNotes, art)} className="text-xs" />
              </li>
            ))}
          </ul>
        )}
        {shown.length === 0 && !showNotOrdered && (
          <p className="px-4 py-4 text-center text-sm text-muted-foreground">{filter === 'short' ? 'Every ordered article is complete.' : 'Nothing here.'}</p>
        )}
        <ul className="divide-y divide-border/60">
          {shown.map(a => {
            const done = a.got >= a.ordered
            const note = noteFor(allNotes, a.artNumber)
            return (
              <li key={a.key} data-check-key={a.key} className={`px-4 py-2.5 transition-colors ${a.key === lastKey ? 'bg-primary/10' : ''}`}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-sm font-bold text-foreground" data-no-translate>{a.artNumber}</span>
                  {note && <ArticleNoteChip note={note} className="text-xs" />}
                  {a.changes.size > 0 && <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${SIZE_TEXT} bg-sky-500/15`}>Size change</span>}
                  {a.changes.colour > 0 && <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${COLOUR_TEXT} bg-pink-500/15`}>Colour change</span>}
                  {a.changes.more > 0 && <span className="rounded-full bg-orange-500/15 px-2 py-0.5 text-[11px] font-semibold text-orange-700 dark:text-orange-300">{`+${a.changes.more} more than ordered`}</span>}
                  <span className="flex-1" />
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold tabular-nums ${done ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : a.got > 0 ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' : 'bg-muted text-muted-foreground'}`}>
                    {`${done ? '✓ ' : ''}${a.got} / ${a.ordered}`}
                  </span>
                </div>
                <div className="mt-1.5 space-y-1">
                  {a.colours.map(c => (
                    <div key={`${c.ordered ? 'o' : 'x'}:${c.colour}`} className="flex items-start gap-2">
                      <span className={`w-20 shrink-0 break-words pt-1 text-[11px] font-semibold uppercase leading-tight sm:w-28 ${c.ordered ? 'text-muted-foreground' : COLOUR_TEXT}`} data-no-translate>
                        {c.colour || '—'}
                        {!c.ordered && <span className="block text-[10px] font-medium normal-case">not ordered</span>}
                      </span>
                      <div className="flex min-w-0 flex-wrap gap-1">
                        {c.sizes.map(s => {
                          const full = s.ordered > 0 && s.got >= s.ordered
                          const tone = s.ordered === 0 ? (c.ordered ? SIZE_CHIP : COLOUR_CHIP)
                            : full ? 'border-emerald-400/60 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                            : s.got > 0 ? 'border-amber-400 bg-amber-500/10 text-amber-900 dark:text-amber-200'
                            : 'border-dashed border-border text-muted-foreground'
                          const said = s.ordered === 0
                            ? `Size ${s.size}: ${s.extra} box(es), ${c.ordered ? 'size' : 'colour'} not ordered`
                            : `Size ${s.size}: ${s.got} of ${s.ordered}${s.extra ? `, ${s.extra} more than ordered` : ''}`
                          return (
                            <span key={s.size} title={said} aria-label={said}
                              className={`inline-flex h-7 items-center gap-1 rounded-md border px-1.5 text-xs tabular-nums ${tone}`}>
                              <b className="text-[13px]" data-no-translate>{s.size || '—'}</b>
                              {s.ordered > 0 && <span>{full ? `${s.got} ✓` : `${s.got}/${s.ordered}`}</span>}
                              {s.extra > 0 && <span className={`font-bold ${s.ordered > 0 ? 'text-orange-700 dark:text-orange-300' : ''}`}>{`+${s.extra}`}</span>}
                            </span>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </li>
            )
          })}
        </ul>
        {showNotOrdered && (
          <section data-check-key={NOT_ORDERED_KEY} aria-label="Not on the order"
            className={`border-t border-border px-4 py-2.5 ${lastKey === NOT_ORDERED_KEY ? 'bg-red-500/10' : ''}`}>
            <p className="text-xs font-semibold text-red-700 dark:text-red-400">
              <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-red-500 align-middle" aria-hidden />
              {`Not on the order · ${notOrderedBoxes} box(es), billed as extra`}
            </p>
            <ul className="mt-1 flex flex-wrap gap-1">
              {check.notOrdered.map(e => (
                <li key={e.label} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-red-300 bg-red-500/10 px-2 text-xs text-red-800 dark:border-red-800 dark:text-red-200">
                  <span data-no-translate>{e.label}</span><b className="tabular-nums">{`+${e.qty}`}</b>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <p className="border-t border-border px-4 py-1.5 text-[11px] text-muted-foreground">
        <b>7 1/2</b> = 1 of 2 pairs · <b>7 2 ✓</b> = all 2 pairs · <span className={SIZE_TEXT}>blue</span> = size not ordered · <span className={COLOUR_TEXT}>pink</span> = colour not ordered · <span className="text-orange-700 dark:text-orange-300">+1</span> = more than ordered
      </p>
    </div>
  )
}
