'use client'

// Master → Shop → Types (owner, 4 Dec 2026): the shop type of each article code (Sandal, Slipper,
// School, Shoes …) and any missing segment. Never guessed from the code or name: from the owner's
// Excel (download the list, fill Type, upload it) or set here for ticked codes.

import { useMemo, useRef, useState, useTransition } from 'react'
import { Download, Upload } from 'lucide-react'
import { applyShopTypeUpload, previewShopTypeUpload, setShopCodeDetails } from '@/app/actions/shop-admin'
import type { TypeRow, TypeUploadPreview } from '@/lib/shop/store-admin'
import { PRODUCT_TYPES, SEGMENTS } from '@/lib/catalog/assortments'

const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')
// Same list as Master → Articles → Type (owner, 15 Dec 2026); other types can still be typed here.
const SUGGESTED: readonly string[] = PRODUCT_TYPES
const PAGE = 200

export function TypesTab({ initial, canEdit }: { initial: TypeRow[]; canEdit: boolean }) {
  const [rows, setRows] = useState(initial)
  const [q, setQ] = useState('')
  const [only, setOnly] = useState<'all' | 'noType' | 'noSegment' | 'photo'>('noType')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [type, setType] = useState('')
  const [shown, setShown] = useState(PAGE)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<(TypeUploadPreview & { fileName: string }) | null>(null)
  const [busy, start] = useTransition()
  const fileRef = useRef<HTMLInputElement>(null)

  const types = useMemo(() => [...new Set([...SUGGESTED, ...rows.flatMap((r) => r.type.split(', ').filter(Boolean))])].sort(), [rows])
  const list = useMemo(() => {
    const n = q.toLowerCase().replace(/[^a-z0-9]/g, '')
    return rows.filter((r) => (only === 'all' || (only === 'noType' && !r.type) || (only === 'noSegment' && !r.segment) || (only === 'photo' && r.withPhoto > 0))
      && (!n || `${r.name}${r.code}${r.division ?? ''}${r.type}${r.segment}`.toLowerCase().replace(/[^a-z0-9]/g, '').includes(n)))
  }, [rows, q, only])
  const counts = useMemo(() => ({ noType: rows.filter((r) => !r.type).length, noSegment: rows.filter((r) => !r.segment).length }), [rows])

  const apply = (input: { type?: string; segment?: string }, what: string) => start(async () => {
    setError(null); setMsg(null)
    try {
      const r = await setShopCodeDetails({ codes: [...picked], ...input })
      setRows(r.rows); setPicked(new Set()); setMsg(`${what}: ${r.changed} colour${r.changed === 1 ? '' : 's'} changed.`)
    } catch (e) { setError(errMsg(e)) }
  })
  const choose = (file: File | undefined) => file && start(async () => {
    setError(null); setMsg(null)
    const fd = new FormData(); fd.set('file', file)
    try { setPreview(await previewShopTypeUpload(fd)) } catch (e) { setError(errMsg(e)) }
  })
  const confirmUpload = () => preview && start(async () => {
    try {
      const r = await applyShopTypeUpload(preview.rows, preview.fileName)
      setRows(r.rows); setPreview(null); setMsg(`Uploaded: ${r.types} code${r.types === 1 ? '' : 's'} got a type, ${r.segments} a segment.`)
    } catch (e) { setError(errMsg(e)) }
  })
  const allPicked = list.length > 0 && list.slice(0, shown).every((r) => picked.has(r.code))

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground">{`${rows.length} article codes · ${counts.noType} without a type · ${counts.noSegment} without a segment. The shop menu and filters use these.`}</p>
        <a href="/api/shop/types" className="flex h-10 items-center gap-1.5 rounded-xl border border-border px-3 text-sm font-semibold hover:bg-muted"><Download className="h-4 w-4" aria-hidden />Download list (Excel)</a>
        {canEdit && (
          <>
            <button type="button" disabled={busy} onClick={() => fileRef.current?.click()} className="flex h-10 items-center gap-1.5 rounded-xl bg-primary px-3 text-sm font-bold text-primary-foreground disabled:opacity-50"><Upload className="h-4 w-4" aria-hidden />Upload filled list</button>
            <input ref={fileRef} type="file" accept=".xlsx" hidden onChange={(e) => { choose(e.target.files?.[0]); e.target.value = '' }} />
          </>
        )}
      </div>
      <p className="text-xs text-muted-foreground">How to upload: download the list, type the Type (Sport Shoes, Sneaker, Flip Flop, Sandal, Slipper) and any blank Segment, save it as .xlsx and upload it. A row with only artName sets every code of that article. Types in the file replace the ones here; a segment is only filled where it is blank.</p>

      {preview && (
        <div className="space-y-2 rounded-2xl border border-primary/40 bg-primary/5 p-4 text-sm">
          <p className="font-bold">{`${preview.fileName}: ${preview.typeChanges.length} code${preview.typeChanges.length === 1 ? '' : 's'} get a type, ${preview.segmentFills.length} get a segment.`}</p>
          {preview.typeChanges.length > 0 && (
            <p className="text-muted-foreground">{preview.typeChanges.slice(0, 12).map((c) => `${c.code}: ${c.from || '—'} → ${c.to}`).join(' · ')}{preview.typeChanges.length > 12 ? ' …' : ''}</p>
          )}
          {preview.problems.length > 0 && (
            <ul className="max-h-40 list-disc overflow-y-auto pl-5 text-amber-700 dark:text-amber-300">{preview.problems.map((p) => <li key={p}>{p}</li>)}</ul>
          )}
          <div className="flex gap-2">
            <button type="button" disabled={busy || (preview.typeChanges.length === 0 && preview.segmentFills.length === 0)} onClick={confirmUpload} className="h-10 rounded-xl bg-primary px-4 font-bold text-primary-foreground disabled:opacity-50">{busy ? 'Saving…' : 'Save these changes'}</button>
            <button type="button" disabled={busy} onClick={() => setPreview(null)} className="h-10 rounded-xl border border-border px-4 font-semibold hover:bg-muted">Cancel</button>
          </div>
        </div>
      )}
      {msg && <p className="rounded-lg bg-green-500/15 px-3 py-2 text-sm text-green-700 dark:text-green-300">{msg}</p>}
      {error && <p role="alert" className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-700 dark:text-red-300">{error}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <input value={q} onChange={(e) => { setQ(e.target.value); setShown(PAGE) }} placeholder="Search article, code, type" className="h-10 min-w-[12rem] flex-1 rounded-xl border border-input bg-background px-3 text-sm" />
        {([['noType', `No type (${counts.noType})`], ['noSegment', `No segment (${counts.noSegment})`], ['photo', 'In the shop (has photo)'], ['all', 'All']] as const).map(([k, label]) => (
          <button key={k} type="button" aria-pressed={only === k} onClick={() => { setOnly(k); setShown(PAGE) }}
            className={`h-9 rounded-full border px-3 text-xs font-semibold ${only === k ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:bg-muted'}`}>{label}</button>
        ))}
      </div>

      {canEdit && picked.size > 0 && (
        <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-2xl border border-primary/40 bg-card p-3 shadow-lg">
          <span className="text-sm font-bold">{`${picked.size} ticked`}</span>
          <input list="shop-types" value={type} onChange={(e) => setType(e.target.value)} placeholder="Type, e.g. Flip Flop" className="h-9 w-40 rounded-lg border border-input bg-background px-2 text-sm" />
          <datalist id="shop-types">{types.map((t) => <option key={t} value={t} />)}</datalist>
          <button type="button" disabled={busy || !type.trim()} onClick={() => apply({ type }, `Type ${type}`)} className="h-9 rounded-lg bg-primary px-3 text-sm font-bold text-primary-foreground disabled:opacity-50">Set type</button>
          <button type="button" disabled={busy} onClick={() => apply({ type: '' }, 'Type cleared')} className="h-9 rounded-lg border border-border px-3 text-sm font-semibold hover:bg-muted">Clear type</button>
          <span className="mx-1 h-6 w-px bg-border" />
          {SEGMENTS.map((s) => <button key={s} type="button" disabled={busy} onClick={() => apply({ segment: s }, `Segment ${s}`)} className="h-9 rounded-lg border border-border px-3 text-sm font-semibold hover:bg-muted">{s}</button>)}
          <button type="button" onClick={() => setPicked(new Set())} className="ml-auto h-9 px-2 text-sm font-semibold text-muted-foreground">Untick all</button>
        </div>
      )}

      <div className="overflow-x-auto rounded-2xl border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              {canEdit && <th className="w-10 px-3 py-2"><input type="checkbox" aria-label="Tick all shown" checked={allPicked} onChange={() => setPicked((p) => { const n = new Set(p); for (const r of list.slice(0, shown)) { if (allPicked) n.delete(r.code); else n.add(r.code) } return n })} /></th>}
              <th className="px-3 py-2">Article</th><th className="px-3 py-2">Code</th><th className="px-3 py-2">Division</th><th className="px-3 py-2">Segment</th><th className="px-3 py-2">Type</th><th className="px-3 py-2 text-right">Colours</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {list.slice(0, shown).map((r) => (
              <tr key={r.code} className={picked.has(r.code) ? 'bg-primary/5' : ''}>
                {canEdit && <td className="px-3 py-1.5"><input type="checkbox" aria-label={`Tick ${r.code}`} checked={picked.has(r.code)} onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(r.code)) n.delete(r.code); else n.add(r.code); return n })} /></td>}
                <td className="px-3 py-1.5 font-semibold" data-no-translate>{r.name}</td>
                <td className="px-3 py-1.5 font-mono text-xs" data-no-translate>{r.code}</td>
                <td className="px-3 py-1.5 text-muted-foreground">{r.division ?? ''}</td>
                <td className="px-3 py-1.5">{r.segment || <span className="text-amber-600">blank</span>}</td>
                <td className="px-3 py-1.5 font-semibold">{r.type || <span className="font-normal text-muted-foreground">—</span>}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">{`${r.colours}${r.withPhoto ? ` (${r.withPhoto} in shop)` : ''}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">Nothing matches.</p>}
      </div>
      {list.length > shown && <button type="button" onClick={() => setShown((n) => n + PAGE)} className="mx-auto block h-10 rounded-xl border border-border px-5 text-sm font-semibold hover:bg-muted">{`Show more (${list.length - shown} more)`}</button>}
    </div>
  )
}
