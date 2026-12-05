'use client'

// Master → Shop → Extra discount (owner, 4 Dec 2026): % off MRP for an article (all colours or one
// colour), the same for every retailer, with an optional last day. The shop shows a badge and the
// "Extra discount" sections; a shop order of that article carries "Shop extra discount 10%" as its
// article note for the staff who confirm, pick and bill it.

import { useMemo, useState, useTransition } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { deleteShopDiscount, saveShopDiscount } from '@/app/actions/shop-admin'
import type { DiscountRow } from '@/lib/shop/store-admin'
import { todayInIndia } from '@/lib/shop/store-model'

const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')
type Form = { id?: number; artName: string; color: string; pct: string; endsOn: string; note: string }
const EMPTY: Form = { artName: '', color: '', pct: '', endsOn: '', note: '' }

export function DiscountsTab({ initial, articles }: { initial: DiscountRow[]; articles: Array<{ name: string; colors: string[] }> }) {
  const [rows, setRows] = useState(initial)
  const [form, setForm] = useState<Form | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, start] = useTransition()
  const today = todayInIndia()
  const colours = useMemo(() => articles.find((a) => a.name.toUpperCase() === form?.artName.trim().toUpperCase())?.colors ?? [], [articles, form?.artName])

  const save = () => form && start(async () => {
    setError(null)
    try {
      setRows(await saveShopDiscount({ id: form.id, artName: form.artName, color: form.color, pct: Number(form.pct), endsOn: form.endsOn || null, note: form.note }))
      setForm(null)
    } catch (e) { setError(errMsg(e)) }
  })
  const remove = (r: DiscountRow) => {
    if (!confirm(`Remove the extra discount on ${r.artName}${r.color ? ` ${r.color}` : ''}?`)) return
    start(async () => { try { setRows(await deleteShopDiscount(r.id)) } catch (e) { setError(errMsg(e)) } })
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-sm text-muted-foreground">Extra discount on MRP for every retailer. The shop shows “Extra 10% off” on the article and lists it under Extra discount. Shop orders of it carry the discount as the article note.</p>
        {!form && <button type="button" onClick={() => { setForm(EMPTY); setError(null) }} className="flex h-10 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground"><Plus className="h-4 w-4" aria-hidden />Add extra discount</button>}
      </div>

      {form && (
        <div className="grid gap-3 rounded-2xl border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-5">
          <label className="text-sm font-medium lg:col-span-1">Article name
            <input list="shop-discount-articles" value={form.artName} onChange={(e) => setForm({ ...form, artName: e.target.value, color: '' })} placeholder="e.g. FL-185"
              className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-2 text-sm" />
            <datalist id="shop-discount-articles">{articles.map((a) => <option key={a.name} value={a.name} />)}</datalist>
          </label>
          <label className="text-sm font-medium">Colour
            <select value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-2 text-sm">
              <option value="">All colours</option>
              {colours.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium">Extra discount %
            <input value={form.pct} onChange={(e) => setForm({ ...form, pct: e.target.value.replace(/[^\d.]/g, '') })} inputMode="decimal" placeholder="10"
              className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-2 text-sm" />
          </label>
          <label className="text-sm font-medium">Last day (blank = until removed)
            <input type="date" value={form.endsOn} min={today} onChange={(e) => setForm({ ...form, endsOn: e.target.value })}
              className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-2 text-sm" />
          </label>
          <label className="text-sm font-medium">Note for staff (optional)
            <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value.slice(0, 200) })} placeholder="e.g. old stock clearance"
              className="mt-1 h-10 w-full rounded-lg border border-input bg-background px-2 text-sm" />
          </label>
          <div className="flex gap-2 sm:col-span-2 lg:col-span-5">
            <button type="button" disabled={busy} onClick={save} className="h-10 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
            <button type="button" disabled={busy} onClick={() => setForm(null)} className="h-10 rounded-xl border border-border px-4 text-sm font-semibold hover:bg-muted">Cancel</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-700 dark:text-red-300">{error}</p>}

      {rows.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">No extra discounts yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
              <tr><th className="px-3 py-2">Article</th><th className="px-3 py-2">Colour</th><th className="px-3 py-2 text-right">Extra %</th><th className="px-3 py-2">Last day</th><th className="px-3 py-2">Note</th><th className="px-3 py-2">Changed</th><th className="px-3 py-2" /></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => {
                const over = r.endsOn != null && r.endsOn < today
                return (
                  <tr key={r.id} className={over ? 'opacity-50' : ''}>
                    <td className="px-3 py-2 font-semibold" data-no-translate>{r.artName}</td>
                    <td className="px-3 py-2">{r.color || 'All colours'}</td>
                    <td className="px-3 py-2 text-right font-bold tabular-nums">{`${r.pct}%`}</td>
                    <td className="px-3 py-2">{r.endsOn ? `${new Date(`${r.endsOn}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}${over ? ' (over)' : ''}` : 'Until removed'}</td>
                    <td className="px-3 py-2 text-muted-foreground">{r.note}</td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">{`${new Date(r.updatedAt).toLocaleDateString('en-IN')}${r.updatedByName ? ` · ${r.updatedByName}` : ''}`}</td>
                    <td className="px-3 py-2">
                      <div className="flex justify-end gap-1">
                        <button type="button" aria-label="Change" onClick={() => setForm({ id: r.id, artName: r.artName, color: r.color, pct: String(r.pct), endsOn: r.endsOn ?? '', note: r.note })} className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-muted"><Pencil className="h-4 w-4" aria-hidden /></button>
                        <button type="button" aria-label="Remove" disabled={busy} onClick={() => remove(r)} className="flex h-8 w-8 items-center justify-center rounded-lg text-red-600 hover:bg-red-500/10"><Trash2 className="h-4 w-4" aria-hidden /></button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
