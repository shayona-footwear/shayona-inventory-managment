'use client'

// Master → Delivery partners (owner, 4 Dec 2026): tempo drivers, their contact number and the areas
// they go to (an area can have several drivers). Orders → Dispatcher suggests them on Pick Up for a
// bill whose shop is in one of those areas (lib/delivery/match.ts). Shop areas are often blank, so
// "Shops with no area" lets you set them here; each one set makes the next suggestion work.
// Queries: the list comes with the Master page (1 query); save / delete 1 transaction each.

import { useMemo, useRef, useState } from 'react'
import { Pencil, Phone, Plus, Trash2, Truck, X } from 'lucide-react'
import { DialogKeys } from '@/components/dialog-keys'
import { askConfirm } from '@/components/confirm-dialog'
import { useShowMore } from '@/components/show-more'
import { useListKeys } from '@/lib/shortcuts/list'
import { deleteDeliveryPartner, saveDeliveryPartner, type DeliveryPartner, type DeliveryPartnerInput } from '@/app/actions/delivery'
import { cleanAreas, normPlace, placeMatch } from '@/lib/delivery/match'
import { ShopAreaField } from '@/components/orders/pickup-dialog'
import type { Vendor } from './vendors-tab'

interface Props {
  partners: DeliveryPartner[]
  onPartnersChange: (list: DeliveryPartner[]) => void
  vendors: Vendor[]
  onVendorsChange: (list: Vendor[]) => void
}

const EMPTY: DeliveryPartnerInput = { name: '', phone: '', areas: [], notes: '', status: 'active' }

export function DeliveryTab({ partners, onPartnersChange, vendors, onVendorsChange }: Props) {
  const [form, setForm] = useState<DeliveryPartnerInput | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  useListKeys(listRef, { label: 'Delivery partners', newLabel: 'New delivery partner', onNew: () => setForm({ ...EMPTY }) })

  const activeShops = useMemo(() => vendors.filter(v => v.status === 'active'), [vendors])

  /** Areas and towns already on shops (and drivers), with how many shops: choices when typing an area. */
  const placeChoices = useMemo(() => {
    const m = new Map<string, { label: string; shops: number }>()
    const add = (raw: string | null | undefined, shops: number) => {
      const label = (raw ?? '').replace(/\s+/g, ' ').trim()
      const k = normPlace(label)
      if (!k) return
      const cur = m.get(k)
      if (cur) cur.shops += shops
      else m.set(k, { label, shops })
    }
    for (const v of activeShops) { add(v.area, 1); if (normPlace(v.city) !== normPlace(v.area)) add(v.city, 1) }
    for (const p of partners) for (const a of p.areas) add(a, 0)
    return [...m.values()].sort((a, b) => b.shops - a.shops || a.label.localeCompare(b.label))
  }, [activeShops, partners])

  /** How many active shops each driver goes to (area, city or address names one of their areas). */
  function shopsFor(areas: string[]): number {
    if (!areas.length) return 0
    let n = 0
    for (const v of activeShops) if (placeMatch(areas, v)) n++
    return n
  }

  const sorted = [...partners].sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === 'active' ? -1 : 1))

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs text-muted-foreground flex-1 min-w-[12rem]">
          Tempo drivers and the areas they go to. On Pick Up, the dispatcher is shown the drivers who go to the bill’s area.
        </p>
        <button type="button" onClick={() => setForm({ ...EMPTY })}
          className="inline-flex items-center gap-1.5 rounded-lg bg-foreground text-background px-4 py-2 text-sm font-semibold hover:opacity-90">
          <Plus className="h-4 w-4" /> Add driver
        </button>
      </div>

      <div ref={listRef} className="grid gap-3 sm:grid-cols-2">
        {sorted.length === 0 && (
          <p className="text-sm text-muted-foreground py-8 text-center sm:col-span-2">No delivery partners yet. Add your tempo drivers and the areas they go to.</p>
        )}
        {sorted.map(p => (
          <div key={p.id} data-list-row className={`rounded-xl border border-border bg-card p-4 ${p.status === 'inactive' ? 'opacity-60' : ''}`}>
            <div className="flex items-start gap-3">
              <Truck className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-sm">{p.name}{p.status === 'inactive' && <span className="ml-2 text-[11px] font-normal text-muted-foreground">Inactive</span>}</p>
                {p.phone && (
                  <a href={`tel:${p.phone}`} className="inline-flex items-center gap-1 text-xs text-primary hover:underline"><Phone className="h-3 w-3" />{p.phone}</a>
                )}
                <div className="mt-2 flex flex-wrap gap-1">
                  {p.areas.length === 0 && <span className="text-[11px] text-muted-foreground">No areas yet</span>}
                  {p.areas.map(a => <span key={a} className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium">{a}</span>)}
                </div>
                {p.areas.length > 0 && <p className="mt-1.5 text-[11px] text-muted-foreground">Goes to {shopsFor(p.areas)} of your shops</p>}
                {p.notes && <p className="mt-1 text-xs text-muted-foreground whitespace-pre-line">{p.notes}</p>}
              </div>
              <button type="button" data-row-open onClick={() => setForm({ ...p })} aria-label={`Edit ${p.name}`} title="Edit"
                className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground">
                <Pencil className="h-4 w-4" />
              </button>
            </div>
          </div>
        ))}
      </div>

      <ShopsWithoutArea vendors={vendors} onVendorsChange={onVendorsChange} choices={placeChoices.map(c => c.label)} />

      {form && (
        <PartnerForm initial={form} choices={placeChoices} shopsFor={shopsFor}
          onClose={() => setForm(null)}
          onSaved={list => { onPartnersChange(list); setForm(null) }} />
      )}
    </div>
  )
}

function PartnerForm({ initial, choices, shopsFor, onClose, onSaved }: {
  initial: DeliveryPartnerInput
  choices: { label: string; shops: number }[]
  shopsFor: (areas: string[]) => number
  onClose: () => void
  onSaved: (list: DeliveryPartner[]) => void
}) {
  const [f, setF] = useState(initial)
  const [areaText, setAreaText] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const isNew = !initial.id

  function addArea(raw: string) {
    const parts = raw.split(',').map(s => s.trim()).filter(Boolean)
    if (!parts.length) return
    setF(prev => ({ ...prev, areas: cleanAreas([...prev.areas, ...parts]) }))
    setAreaText('')
  }

  async function save() {
    // An area still in the box counts too.
    const areas = cleanAreas([...f.areas, ...areaText.split(',')])
    if (!f.name.trim()) { setError('Name is required.'); return }
    setSaving(true)
    setError('')
    try {
      onSaved(await saveDeliveryPartner({ ...f, areas }))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.')
      setSaving(false)
    }
  }

  async function remove() {
    if (!initial.id) return
    const ok = await askConfirm({ title: 'Remove driver', message: `Remove ${initial.name}? A driver who has taken bills cannot be removed; make them Inactive instead.`, confirmLabel: 'Remove', destructive: true })
    if (!ok) return
    setSaving(true)
    setError('')
    try {
      onSaved(await deleteDeliveryPartner(initial.id))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove.')
      setSaving(false)
    }
  }

  const pending = cleanAreas([...f.areas, ...areaText.split(',')])
  const reach = shopsFor(pending)
  const label = 'text-[10px] font-medium text-muted-foreground uppercase tracking-wide block mb-1'
  const input = 'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring'

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 sm:px-4" onClick={() => !saving && onClose()}>
      <DialogKeys onClose={() => !saving && onClose()} label={isNew ? 'New delivery partner' : 'Edit delivery partner'} />
      <div className="w-full sm:max-w-md max-h-[92dvh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-background border border-border p-5 shadow-lg" onClick={e => e.stopPropagation()}>
        <h2 className="text-base font-semibold mb-4">{isNew ? 'New delivery partner' : `Edit ${initial.name}`}</h2>
        <div className="space-y-3">
          <div>
            <label className={label} htmlFor="dp-name">Name *</label>
            <input id="dp-name" value={f.name} maxLength={80} onChange={e => setF({ ...f, name: e.target.value })} className={input} placeholder="Driver name" required />
          </div>
          <div>
            <label className={label} htmlFor="dp-phone">Contact no.</label>
            <input id="dp-phone" type="tel" inputMode="tel" value={f.phone} maxLength={40} onChange={e => setF({ ...f, phone: e.target.value })} className={input} placeholder="e.g. 98250 12345" />
          </div>
          <div>
            <label className={label} htmlFor="dp-area">Areas they go to</label>
            {f.areas.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {f.areas.map(a => (
                  <span key={a} className="inline-flex items-center gap-1 rounded-md bg-muted pl-2 pr-1 py-0.5 text-xs font-medium">
                    {a}
                    <button type="button" aria-label={`Remove ${a}`} onClick={() => setF(prev => ({ ...prev, areas: prev.areas.filter(x => x !== a) }))}
                      className="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"><X className="h-3 w-3" /></button>
                  </span>
                ))}
              </div>
            )}
            <div className="flex gap-2">
              <input id="dp-area" list="dp-area-choices" value={areaText} onChange={e => setAreaText(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); e.stopPropagation(); addArea(areaText) } }}
                className={input} placeholder="Type an area or town, Enter to add" />
              <button type="button" onClick={() => addArea(areaText)} disabled={!areaText.trim()}
                className="shrink-0 whitespace-nowrap rounded-lg border border-border px-3 text-sm font-medium hover:bg-muted disabled:opacity-40">Add</button>
            </div>
            <datalist id="dp-area-choices">
              {choices.map(c => <option key={c.label} value={c.label}>{c.shops ? `${c.shops} shop${c.shops === 1 ? '' : 's'}` : ''}</option>)}
            </datalist>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {pending.length ? `Matches ${reach} of your shops (by area, city or address).` : 'Choose from the areas already on your shops so the names match.'}
            </p>
          </div>
          <div>
            <label className={label} htmlFor="dp-notes">Notes</label>
            <textarea id="dp-notes" value={f.notes} maxLength={500} rows={2} onChange={e => setF({ ...f, notes: e.target.value })} className={input} placeholder="e.g. Tempo GJ05 …, comes after 4 pm" />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={f.status === 'active'} onChange={e => setF({ ...f, status: e.target.checked ? 'active' : 'inactive' })} className="h-4 w-4" />
            Active (shown on Pick Up)
          </label>
        </div>

        {error && <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}

        <div className="mt-5 flex gap-2">
          {!isNew && (
            <button type="button" onClick={remove} disabled={saving} aria-label="Remove driver" title="Remove"
              className="rounded-xl border border-border px-3 py-3 text-red-600 hover:bg-red-500/10 disabled:opacity-50"><Trash2 className="h-4 w-4" /></button>
          )}
          <button type="button" onClick={onClose} disabled={saving} className="flex-1 rounded-xl border border-border px-3 py-3 text-sm font-medium hover:bg-muted disabled:opacity-50">Cancel</button>
          <button type="button" data-primary onClick={save} disabled={saving} className="flex-1 rounded-xl bg-foreground text-background px-3 py-3 text-sm font-semibold hover:opacity-90 disabled:opacity-60">
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Active shops with a blank area: set one here so their drivers are suggested on Pick Up. */
function ShopsWithoutArea({ vendors, onVendorsChange, choices }: { vendors: Vendor[]; onVendorsChange: (list: Vendor[]) => void; choices: string[] }) {
  const [query, setQuery] = useState('')
  const missing = useMemo(() => vendors.filter(v => v.status === 'active' && !v.area.trim()), [vendors])
  const q = normPlace(query)
  const shown = q ? missing.filter(v => normPlace(`${v.partyName} ${v.address} ${v.city}`).includes(q)) : missing
  const { visible, more } = useShowMore(shown, 50, query)

  if (missing.length === 0) return null

  function saved(id: string, area: string) {
    onVendorsChange(vendors.map(v => v.id === id ? { ...v, area } : v))
  }

  return (
    <section className="rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        <div className="flex-1 min-w-[12rem]">
          <p className="text-sm font-semibold">Shops with no area ({missing.length})</p>
          <p className="text-[11px] text-muted-foreground">Drivers are suggested only for shops whose area, city or address names one of their areas.</p>
        </div>
        <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search shop, address, city" aria-label="Search shops with no area"
          className="w-full sm:w-56 rounded-lg border border-border bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring" />
      </div>
      <div className="divide-y divide-border">
        {visible.map(v => (
          <div key={v.id} className="flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center">
            <div className="min-w-0 sm:flex-1">
              <p className="truncate text-sm">{v.partyName}</p>
              <p className="truncate text-[11px] text-muted-foreground">{[v.address, v.city].filter(Boolean).join(', ') || 'No address'}</p>
            </div>
            <div className="sm:w-72"><ShopAreaField compact retailerId={v.id} listId="shop-area-choices" onSaved={area => saved(v.id, area)} /></div>
          </div>
        ))}
        <datalist id="shop-area-choices">{choices.map(a => <option key={a} value={a} />)}</datalist>
        {shown.length === 0 && <p className="px-4 py-4 text-sm text-muted-foreground">No shop matches.</p>}
      </div>
      {more}
    </section>
  )
}
