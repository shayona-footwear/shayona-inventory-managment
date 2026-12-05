'use client'

// Pick Up (Orders → Dispatcher; owner, 4 Dec 2026): one driver takes one bill, or several ticked
// bills together. The drivers who go to the bills' area are offered first (Master → Delivery
// partners, lib/delivery/match.ts — worked out here, no query); any other name can be typed. A shop
// without an area can be given one here, so next time its drivers are suggested.
// Saving is 1 statement (pickUpBills); setting an area is 1 small transaction.

import { useState } from 'react'
import { Phone, Truck } from 'lucide-react'
import { DialogKeys } from '@/components/dialog-keys'
import { pickUpBills, setRetailerArea } from '@/app/actions/delivery'
import { driverAreas, normPlace, suggestDrivers } from '@/lib/delivery/match'
import { packagesLabel } from '@/lib/billing/bundles'
import type { DeliveryDriver, DispatchOrder } from '@/lib/delivery/queue'

const MAX_BUNDLES = 999

/** Bundles and cartons one bill goes out as (owner, 5 Dec 2026: shown together as "7B/2K"). */
export type Packages = { bundles: number; cartons: number }

interface Props {
  bills: DispatchOrder[]
  drivers: DeliveryDriver[]
  onClose: () => void
  /** After saving: the bills picked up now (others were picked up by someone else meanwhile). */
  onDone: (result: { doneIds: number[]; skipped: number; packages: Record<number, Packages>; driverName: string }) => void
  /** A shop's area was saved. */
  onAreaSet: (retailerId: string, area: string) => void
}

const place = (b: DispatchOrder) => [b.area, b.city].filter(Boolean).join(', ')

export function PickupDialog({ bills, drivers, onClose, onDone, onAreaSet }: Props) {
  const single = bills.length === 1
  // The bundles / cartons the biller put on the bill, if any (changeable here).
  const [counts, setCounts] = useState<Record<number, { b: string; k: string }>>(() =>
    Object.fromEntries(bills.map(b => [b.id, { b: b.totalBundles ? String(b.totalBundles) : '', k: b.totalCartons ? String(b.totalCartons) : '' }])))
  const setCount = (id: number, kind: 'b' | 'k', v: string) =>
    setCounts(prev => ({ ...prev, [id]: { ...prev[id], [kind]: v.replace(/\D/g, '').slice(0, 3) } }))
  const [driverName, setDriverName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  // Areas set in this dialog (the bills' own copy updates when the dialog reports it).
  const [areaSet, setAreaSet] = useState<Record<string, string>>({})

  const shops = bills.map(b => ({ area: (b.retailerId && areaSet[b.retailerId]) || b.area, city: b.city, address: b.address }))
  const suggestions = suggestDrivers(drivers, shops) // a few drivers × a few bills: cheap on every render
  const suggestedIds = new Set(suggestions.map(s => s.driver.id))
  const others = drivers.filter(d => !suggestedIds.has(d.id))
  const chosen = drivers.find(d => normPlace(d.name) === normPlace(driverName)) ?? null

  // Each bill: bundles and/or cartons (empty = 0), at least one of them.
  const asNum = (s: string | undefined) => (s ? Number(s) : 0)
  const packs: Packages[] = bills.map(b => ({ bundles: asNum(counts[b.id]?.b), cartons: asNum(counts[b.id]?.k) }))
  const goodPack = (p: Packages) => p.bundles + p.cartons >= 1 && p.bundles <= MAX_BUNDLES && p.cartons <= MAX_BUNDLES
  const packsOk = packs.every(goodPack)
  const totalLabel = packagesLabel(packs.reduce((s, p) => s + p.bundles, 0), packs.reduce((s, p) => s + p.cartons, 0))
  const missing = packs.filter(p => !goodPack(p)).length
  const canConfirm = packsOk && driverName.trim() !== '' && !saving

  async function confirm() {
    if (!canConfirm) return
    setSaving(true)
    setError('')
    try {
      const list = bills.map((b, i) => ({ orderId: b.id, bundles: packs[i].bundles, cartons: packs[i].cartons }))
      const name = chosen?.name ?? driverName.replace(/\s+/g, ' ').trim()
      const doneIds = await pickUpBills(list, name, chosen?.id ?? null)
      onDone({ doneIds, skipped: bills.length - doneIds.length, packages: Object.fromEntries(list.map(l => [l.orderId, { bundles: l.bundles, cartons: l.cartons }])), driverName: name })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save. Try again.')
      setSaving(false)
    }
  }

  const inputCls = 'w-full rounded-lg border border-border bg-card px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500'

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4" onClick={() => !saving && onClose()}>
      <DialogKeys onClose={() => !saving && onClose()} label="Pick up" />
      <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-2xl bg-background border border-border p-6 shadow-lg" onClick={e => e.stopPropagation()}>
        <h2 className="text-base font-semibold mb-1">{single ? 'Confirm Pick Up' : `Pick up ${bills.length} bills together`}</h2>
        {single && (
          <p className="text-xs text-muted-foreground mb-4">
            {bills[0].shopkeeperName}{place(bills[0]) && <> · {place(bills[0])}</>}
          </p>
        )}

        <div className="space-y-4">
          {/* Bundles + cartons: two boxes for one bill, two per bill when several. Shown as 7B/2K. */}
          {single ? (
            <div>
              <p className="text-xs font-medium mb-1.5">Bundles / cartons <span className="text-red-500">*</span> <span className="font-normal text-muted-foreground">(at least one)</span></p>
              <div className="flex items-center gap-3">
                <label className="flex flex-1 items-center gap-2 text-xs text-muted-foreground" htmlFor="totalBundles">
                  Bundles
                  <input id="totalBundles" type="number" inputMode="numeric" min="0" max={MAX_BUNDLES}
                    value={counts[bills[0].id].b} onChange={e => setCount(bills[0].id, 'b', e.target.value)}
                    placeholder="—" className={`${inputCls} text-center text-base font-bold`} />
                </label>
                <label className="flex flex-1 items-center gap-2 text-xs text-muted-foreground" htmlFor="totalCartons">
                  Cartons
                  <input id="totalCartons" type="number" inputMode="numeric" min="0" max={MAX_BUNDLES}
                    value={counts[bills[0].id].k} onChange={e => setCount(bills[0].id, 'k', e.target.value)}
                    placeholder="—" className={`${inputCls} text-center text-base font-bold`} />
                </label>
              </div>
              {totalLabel && <p className="mt-1.5 text-right text-sm font-bold tabular-nums" aria-live="polite">{totalLabel}</p>}
            </div>
          ) : (
            <div>
              <p className="text-xs font-medium mb-1.5">Bundles / cartons per bill <span className="text-red-500">*</span></p>
              <div className="rounded-xl border border-border divide-y divide-border">
                <div className="flex items-center gap-2 px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  <span className="flex-1">Bill</span><span className="w-14 text-center">Bundles</span><span className="w-14 text-center">Cartons</span>
                </div>
                {bills.map(b => (
                  <div key={b.id} className="flex items-center gap-2 px-3 py-2">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{b.shopkeeperName}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">{[b.orderNumber, place(b)].filter(Boolean).join(' · ')}</span>
                    </span>
                    <input type="number" inputMode="numeric" min="0" max={MAX_BUNDLES} aria-label={`Bundles for ${b.shopkeeperName}`}
                      value={counts[b.id].b} onChange={e => setCount(b.id, 'b', e.target.value)}
                      placeholder="—" className="w-14 rounded-lg border border-border bg-card px-1 py-1.5 text-sm text-center focus:outline-none focus:ring-2 focus:ring-orange-500" />
                    <input type="number" inputMode="numeric" min="0" max={MAX_BUNDLES} aria-label={`Cartons for ${b.shopkeeperName}`}
                      value={counts[b.id].k} onChange={e => setCount(b.id, 'k', e.target.value)}
                      placeholder="—" className="w-14 rounded-lg border border-border bg-card px-1 py-1.5 text-sm text-center focus:outline-none focus:ring-2 focus:ring-orange-500" />
                  </div>
                ))}
                {/* What the driver loads: the sum typed (bills left empty are counted when filled) */}
                <div className="flex items-center gap-3 bg-muted/40 px-3 py-2">
                  <span className="flex-1 text-sm font-semibold">Total{missing > 0 && <span className="ml-1 text-[11px] font-normal text-muted-foreground">({missing} bill{missing === 1 ? '' : 's'} still empty)</span>}</span>
                  <span className="shrink-0 whitespace-nowrap text-right text-base font-bold tabular-nums" aria-live="polite">{totalLabel || '—'}</span>
                </div>
              </div>
            </div>
          )}

          {/* A shop with no area: give it one, so its drivers are suggested */}
          {single && bills[0].retailerId && !bills[0].area && !areaSet[bills[0].retailerId] && (
            <ShopAreaField retailerId={bills[0].retailerId} choices={driverAreas(drivers)}
              onSaved={area => { setAreaSet(prev => ({ ...prev, [bills[0].retailerId!]: area })); onAreaSet(bills[0].retailerId!, area) }} />
          )}

          {/* Driver */}
          <div>
            <label className="block text-xs font-medium mb-1.5" htmlFor="deliveryAgent">
              Driver <span className="text-red-500">*</span>
            </label>
            {suggestions.length > 0 && (
              <div className="mb-2 space-y-1.5" role="group" aria-label="Drivers who go there">
                <p className="text-[11px] text-muted-foreground">Goes there</p>
                {suggestions.map(s => (
                  <DriverButton key={s.driver.id} driver={s.driver} selected={chosen?.id === s.driver.id} onPick={setDriverName}
                    detail={`${s.areas.join(', ')}${single ? '' : ` · ${s.shops} of ${bills.length} bills`}`} />
                ))}
              </div>
            )}
            {suggestions.length === 0 && drivers.length > 0 && (
              <p className="mb-2 text-[11px] text-muted-foreground">No saved driver goes to {single ? 'this shop’s area' : 'these areas'}. Choose one or type a name.</p>
            )}
            <input id="deliveryAgent" type="text" list="delivery-drivers" required autoComplete="off"
              value={driverName} onChange={e => setDriverName(e.target.value)}
              placeholder={drivers.length ? 'Choose or type the driver' : 'Driver name'} className={inputCls} />
            <datalist id="delivery-drivers">
              {[...suggestions.map(s => s.driver), ...others].map(d => <option key={d.id} value={d.name}>{d.areas.join(', ')}</option>)}
            </datalist>
            {chosen && !suggestedIds.has(chosen.id) && chosen.phone && (
              <a href={`tel:${chosen.phone}`} className="mt-1.5 inline-flex items-center gap-1 text-xs text-primary hover:underline">
                <Phone className="h-3 w-3" /> {chosen.phone}
              </a>
            )}
          </div>
        </div>

        {error && <p role="alert" className="mt-4 text-sm text-red-600 dark:text-red-400">{error}</p>}

        <div className="flex gap-3 mt-6">
          <button type="button" onClick={onClose} disabled={saving}
            className="flex-1 rounded-lg border border-border px-4 py-2 text-sm font-medium hover:bg-muted transition-colors disabled:opacity-50">
            Cancel
          </button>
          <button type="button" data-primary onClick={confirm} disabled={!canConfirm}
            className="flex-1 rounded-lg bg-orange-500 px-4 py-2 text-sm font-medium text-white hover:bg-orange-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
            {saving ? 'Saving…' : single ? 'Confirm Pick Up' : `Pick up ${bills.length} bills${packsOk && totalLabel ? ` · ${totalLabel}` : ''}`}
          </button>
        </div>
      </div>
    </div>
  )
}

function DriverButton({ driver, selected, detail, onPick }: { driver: DeliveryDriver; selected: boolean; detail: string; onPick: (name: string) => void }) {
  return (
    <div className={`flex items-center gap-2 rounded-xl border px-3 py-2 transition-colors ${selected ? 'border-orange-500 bg-orange-500/10' : 'border-border hover:bg-muted/50'}`}>
      <button type="button" onClick={() => onPick(driver.name)} aria-pressed={selected} className="flex min-w-0 flex-1 items-center gap-2 text-left">
        <Truck className={`h-4 w-4 shrink-0 ${selected ? 'text-orange-500' : 'text-muted-foreground'}`} />
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium">{driver.name}</span>
          <span className="block truncate text-[11px] text-muted-foreground">{detail}</span>
        </span>
      </button>
      {driver.phone && (
        <a href={`tel:${driver.phone}`} aria-label={`Call ${driver.name}`} title={driver.phone}
          className="shrink-0 rounded-lg p-2 text-primary hover:bg-muted">
          <Phone className="h-4 w-4" />
        </a>
      )}
    </div>
  )
}

/** "This shop has no area": pick one the drivers go to (or type), Save. */
export function ShopAreaField({ retailerId, choices = [], listId: sharedListId, onSaved, compact }: {
  retailerId: string
  /** Areas to choose from; or listId of a <datalist> the page already has (long lists). */
  choices?: string[]
  listId?: string
  onSaved: (area: string) => void
  compact?: boolean
}) {
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const listId = sharedListId ?? `shop-area-${retailerId}`

  async function save() {
    const area = value.replace(/\s+/g, ' ').trim()
    if (!area) return
    setSaving(true)
    setError('')
    try {
      onSaved(await setRetailerArea(retailerId, area))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the area.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={compact ? '' : 'rounded-xl border border-dashed border-border p-3'}>
      {!compact && <p className="mb-1.5 text-xs text-muted-foreground">This shop has no area. Set it once and its drivers are suggested next time.</p>}
      <div className="flex gap-2">
        <input list={listId} value={value} onChange={e => setValue(e.target.value)} disabled={saving} aria-label="Shop area"
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void save() } }}
          placeholder="Area, e.g. Varachha" maxLength={60}
          className="min-w-0 flex-1 rounded-lg border border-border bg-card px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500" />
        {!sharedListId && <datalist id={listId}>{choices.map(a => <option key={a} value={a} />)}</datalist>}
        <button type="button" onClick={save} disabled={saving || !value.trim()}
          className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-40">
          {saving ? 'Saving…' : 'Save area'}
        </button>
      </div>
      {error && <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  )
}
