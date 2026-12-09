'use client'

// Warehouse Scanner: count a sealed carton at stocktake (lib/inventory/stocktake-carton.ts).
// Shows the proposed pairs per size; the worker confirms it, chooses another, or types the pairs.
// "Open — I'll scan its pairs": an open carton is not counted; its pairs are scanned one by one.
// Article + colour not in the master (admins only): the card asks for its colour — one of the
// article's colours without a colour code, or a new one — and, for a new code, its name and segment
// (suggested from the code's last letter). Counting adds it to the master first (owner, 7 Dec 2026).
// Everyone else (and a size not in the master): the carton is counted as waiting — its pairs go into
// stock when an admin adds the article or size (owner, 9 Dec 2026; ask.waitFor says so).

import { useEffect, useMemo, useRef, useState } from 'react'
import { SEGMENTS, describeOnlyFor, formatSizes } from '@/lib/catalog/assortments'
import type { StocktakeAnswer, StocktakeCartonAsk } from '@/lib/inventory/stocktake-carton'

const inputCls = 'rounded-lg border border-border bg-background px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring'

type Props = {
  ask: StocktakeCartonAsk
  /** Cartons scanned while this card is open (they come next). */
  waiting: number
  busy: boolean
  error: string
  onCount: (answer: StocktakeAnswer) => void
  onCancel: () => void
}

export function StocktakeCartonCard({ ask, waiting, busy, error, onCount, onCancel }: Props) {
  const single = ask.sizes.length === 1
  const [choice, setChoice] = useState<number | 'new' | null>(ask.proposal?.id ?? (ask.options.length && !single ? null : 'new'))
  const [segment, setSegment] = useState(ask.articleSegment ?? '')
  const [pairs, setPairs] = useState<Record<string, string>>(() => (single && ask.invoicePairs ? { [ask.sizes[0]]: String(ask.invoicePairs) } : {}))
  const total = useMemo(() => Object.values(pairs).reduce((n, v) => n + (Number(v) || 0), 0), [pairs])
  // The suggested one first. (When invoices show the pairs per carton, only assortments with that many come.)
  const options = useMemo(() => [...ask.options].sort((a, b) => Number(b.id === ask.proposal?.id) - Number(a.id === ask.proposal?.id)), [ask])
  const chosen = typeof choice === 'number' ? ask.options.find((o) => o.id === choice) ?? null : null
  const typedOk = total > 0 && (ask.invoicePairs == null || total === ask.invoicePairs) && (single || Boolean(segment))
  // Not in the master: which colour (a code-pending one, or a new name), and for a new code its name + segment.
  const na = ask.newArticle
  const [pending, setPending] = useState<number | 'other' | null>(na && !na.pendingColours.length ? 'other' : null)
  const [colour, setColour] = useState('')
  const [name, setName] = useState('')
  const [artSegment, setArtSegment] = useState(na?.segment ?? '')
  const articleOk = !na || ((typeof pending === 'number' || (pending === 'other' && colour.trim().length > 0)) && (na.codeKnown || (name.trim().length > 0 && Boolean(artSegment))))
  const ready = !busy && articleOk && (chosen != null || (choice === 'new' && typedOk))
  const countPairs = chosen ? chosen.packing : total
  // On a phone the card can open under the bottom menu bar: bring its Sealed / Open buttons into view.
  const actionsRef = useRef<HTMLDivElement>(null)
  useEffect(() => { actionsRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, [])

  function count() {
    if (!ready) return
    const newArticle = na ? (typeof pending === 'number' ? { pendingId: pending } : { colour: colour.trim(), name: na.codeKnown ? null : name.trim(), segment: na.codeKnown ? null : artSegment }) : null
    if (chosen) onCount({ assortmentId: chosen.id, addArticle: !chosen.covers, newArticle })
    else onCount({ newAssortment: { segment, sizes: ask.sizes.map((s) => ({ size: s, pairs: Number(pairs[s]) || 0 })).filter((s) => s.pairs > 0) }, newArticle })
  }

  return (
    <section data-form className="space-y-3 rounded-xl border-2 border-sky-500/60 bg-sky-50/50 p-4 dark:bg-sky-950/20" aria-label="Count carton">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-sky-700 dark:text-sky-300">Carton label — is this carton sealed?</p>
        <p className="text-sm font-semibold" data-no-translate>{ask.label}</p>
        <p className="text-xs text-muted-foreground" data-no-translate>
          {[ask.articleName, ask.mrp != null ? `MRP ₹${ask.mrp.toFixed(2)}` : null, ask.division, ask.invoicePairs ? `${ask.invoicePairs} pairs per carton on earlier invoices` : null].filter(Boolean).join(' · ')}
        </p>
        <p className="mt-1 text-[11px] text-muted-foreground">Sealed: its pairs are counted from the pairs per size below. Open: the carton is not counted — scan each pair inside it.</p>
        {ask.warnings.map((w) => <p key={w} className="mt-1 text-xs text-amber-700 dark:text-amber-400">{w}</p>)}
      </div>

      {ask.waitFor && (
        <p className="rounded-lg border border-amber-500/60 bg-background p-3 text-xs font-medium text-amber-800 dark:text-amber-300">{ask.waitFor}</p>
      )}

      {na && (
        <div className="space-y-2 rounded-lg border border-amber-500/60 bg-background p-3">
          <p className="text-xs font-semibold text-amber-700 dark:text-amber-400" data-no-translate>
            {na.codeKnown ? `${ask.colourCode} is a new colour of ${ask.articleCode} — it is added to the article master when you count` : `${ask.articleCode} ${ask.colourCode} is not in the article master — it is added when you count`}
          </p>
          {!na.codeKnown && (
            <>
              <label className="block text-xs">
                <span className="mb-1 block font-medium">Article name</span>
                <input value={name} onChange={(e) => setName(e.target.value)} disabled={busy} className={`${inputCls} w-full`} placeholder="As on the price list" aria-label="Article name" />
              </label>
              <label className="block text-xs">
                <span className="mb-1 block font-medium">Segment</span>
                <select value={artSegment} onChange={(e) => setArtSegment(e.target.value)} disabled={busy} className={`${inputCls} w-full`}>
                  <option value="">Choose…</option>
                  {SEGMENTS.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
                {na.segmentFromCode && artSegment === na.segment && <span className="mt-0.5 block text-[11px] text-muted-foreground" data-no-translate>{`From the code (${ask.articleCode.slice(-1)} = ${na.segment}); assortments below are suggested for it.`}</span>}
              </label>
            </>
          )}
          <p className="text-xs font-medium">Which colour is this carton?</p>
          {na.pendingColours.map((c) => (
            <label key={c.id} className={`flex items-center gap-2 rounded-lg border p-2 text-xs ${pending === c.id ? 'border-foreground' : 'border-border'}`}>
              <input type="radio" name="carton-colour" checked={pending === c.id} onChange={() => setPending(c.id)} disabled={busy} />
              <span><span className="font-semibold" data-no-translate>{c.color}</span><span className="ml-1.5 text-muted-foreground">no colour code yet</span></span>
            </label>
          ))}
          {na.pendingColours.length > 0 && (
            <label className="flex items-center gap-2 px-2 text-xs">
              <input type="radio" name="carton-colour" checked={pending === 'other'} onChange={() => setPending('other')} disabled={busy} />
              <span>Another colour</span>
            </label>
          )}
          {pending === 'other' && (
            <input value={colour} onChange={(e) => setColour(e.target.value)} disabled={busy} className={`${inputCls} w-full`} placeholder="Colour name, e.g. Mallard Grey Honey" aria-label="Colour name" />
          )}
        </div>
      )}

      <div className="space-y-1.5">
        {!single && <p className="text-sm font-medium">{ask.options.length ? 'Pairs in each size — check against the carton' : 'Pairs in each size'}</p>}
        {ask.options.length > 0 && !single && !ask.proposal && <p className="text-xs text-amber-700 dark:text-amber-400">More than one assortment fits. Choose the one in this carton.</p>}
        {!single && options.map((o) => (
          <label key={o.id} className={`flex items-start gap-2 rounded-lg border p-2.5 text-xs ${choice === o.id ? 'border-foreground bg-background' : 'border-border'}`}>
            <input type="radio" name="stocktake-assortment" checked={choice === o.id} onChange={() => setChoice(o.id)} disabled={busy} className="mt-0.5" />
            <span>
              <span className="font-mono text-sm font-semibold">{formatSizes(o.sizes)}</span>
              <span className="ml-1.5 font-semibold">{`${o.packing} pairs`}</span>
              <span className="ml-1.5 text-muted-foreground">{o.segment}</span>
              {o.id === ask.proposal?.id && <span className="ml-1.5 rounded bg-green-100 px-1 py-px text-[10px] font-semibold text-green-800 dark:bg-green-900/40 dark:text-green-300">Suggested</span>}
              {o.id === ask.lastUsedId && <span className="ml-1.5 text-[11px] text-green-700 dark:text-green-400">used last time for this article</span>}
              {o.onlyFor && (
                <span className={`block text-[11px] ${o.covers ? 'text-muted-foreground' : 'text-amber-700 dark:text-amber-400'}`} data-no-translate>
                  {o.covers ? `Only for ${describeOnlyFor(o.onlyFor)}` : `Only for ${describeOnlyFor(o.onlyFor)} — choosing it uses it for ${ask.articleCode} too`}
                </span>
              )}
            </span>
          </label>
        ))}
        {ask.options.length > 0 && !single && (
          <label className="flex items-center gap-2 px-2.5 text-xs">
            <input type="radio" name="stocktake-assortment" checked={choice === 'new'} onChange={() => setChoice('new')} disabled={busy} />
            <span>None of these is right: enter the pairs per size</span>
          </label>
        )}
        {choice === 'new' && (
          <div className="space-y-2 rounded-lg border border-border bg-background p-3">
            {!single && (
              <>
                <p className="text-xs text-muted-foreground">{ask.options.length ? 'Saved for this article in Master → Assortments (or, when the same pairs are already there, that one is used).' : 'No assortment for this carton in the master yet. Enter it once; it is saved to Master → Assortments for the next carton.'}</p>
                <label className="block text-xs">
                  <span className="mb-1 block font-medium">Segment</span>
                  <select value={segment} onChange={(e) => setSegment(e.target.value)} disabled={busy} className={`${inputCls} w-full`}>
                    <option value="">Choose…</option>
                    {SEGMENTS.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </label>
              </>
            )}
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
              {ask.sizes.map((s) => (
                <label key={s} className="text-xs">
                  <span className="mb-0.5 block text-center font-medium">{`Size ${s}`}</span>
                  <input inputMode="numeric" value={pairs[s] ?? ''} onChange={(e) => setPairs((p) => ({ ...p, [s]: e.target.value.replace(/\D/g, '').slice(0, 3) }))} disabled={busy}
                    className={`${inputCls} w-full px-1 text-center`} placeholder="0" aria-label={`Pairs of size ${s}`} />
                </label>
              ))}
            </div>
            <p className={`text-xs font-medium ${typedOk ? 'text-green-700 dark:text-green-400' : 'text-amber-700 dark:text-amber-400'}`}>
              {ask.invoicePairs != null ? `Total ${total} of ${ask.invoicePairs} pairs (from earlier invoices)` : `Total ${total} pairs`}
            </p>
          </div>
        )}
      </div>

      {error && <p role="alert" className="rounded-lg bg-red-50 p-2 text-xs text-red-700 dark:bg-red-950/30 dark:text-red-300">{error}</p>}
      <div ref={actionsRef} className="flex scroll-mb-[calc(5rem+env(safe-area-inset-bottom))] flex-col gap-2 sm:flex-row">
        <button data-primary onClick={count} disabled={!ready} className="flex-1 rounded-lg bg-foreground px-3 py-3 text-sm font-semibold text-background hover:opacity-90 disabled:opacity-50">
          {busy ? 'Saving…' : countPairs > 0 ? `Sealed — count +${countPairs} pairs${ask.waitFor ? ' (waits for master)' : ''}` : 'Sealed — count it'}
        </button>
        <button type="button" onClick={onCancel} disabled={busy} className="flex-1 rounded-lg border border-border px-3 py-3 text-sm font-semibold hover:bg-muted disabled:opacity-50">
          Open — I&apos;ll scan its pairs
        </button>
      </div>
      {waiting > 0 && <p className="text-[11px] text-muted-foreground">{`${waiting} more carton(s) scanned — they come next.`}</p>}
    </section>
  )
}
