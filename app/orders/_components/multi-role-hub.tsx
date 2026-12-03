'use client'

import { ShopOrdersPanel } from '@/components/orders/shop-orders-panel'
import { useState, useEffect } from 'react'
import { PageNav } from '@/components/page-nav'
import { SalesmanDashboard } from '../salesman/salesman-dashboard'
import { PickerDashboard } from '../picker/picker-dashboard'
import { BillerDashboard } from '../biller/biller-dashboard'
import { DispatcherDashboard } from '../dispatcher/dispatcher-dashboard'
import type { DeliveryDriver, DispatchOrder } from '@/lib/delivery/queue'
import type { CatalogueData } from '@/app/actions/catalogue'
import type { BillingVendor } from '@/components/billing-scanner-page'
import type { OrderSet } from '@/app/actions/sets'
import { tablistKeyDown, useTabKeys } from '@/lib/shortcuts/tabs'

interface Props {
  roles: string[]
  salesmanOrders: any[]
  userName: string
  pickerQueue: any[]
  currentPickerId: string
  billerOrders: any[]
  currentBillerId: string
  dispatcherOrders: DispatchOrder[]
  deliveryDrivers?: DeliveryDriver[]
  catalogue: CatalogueData
  sets: OrderSet[]
  pickers: { id: string; name: string | null }[]
  billingVendors?: BillingVendor[]
}

// ── Shared GridTabBar ─────────────────────────────────────────────────────────
function gridColsClass(n: number): string {
  if (n <= 3) return `grid-cols-${n}`
  if (n === 4) return 'grid-cols-2'
  return 'grid-cols-3'
}

interface Tab { value: string; label: string }

function GridTabBar({ tabs, active, onChange }: { tabs: Tab[]; active: string; onChange: (v: string) => void }) {
  const mobileGrid = gridColsClass(tabs.length)
  return (
    <>
      {/* Mobile: segmented pill style arranged in grid / 2 rows */}
      <div className="sm:hidden mb-4">
        <div className={`grid ${mobileGrid} w-full items-center justify-center rounded-lg bg-muted p-[3px] gap-1 text-muted-foreground`} role="tablist" aria-label="Orders" onKeyDown={tablistKeyDown}>
          {tabs.map(tab => {
            const isActive = tab.value === active
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onChange(tab.value)}
                className={`inline-flex items-center justify-center whitespace-nowrap rounded-md border border-transparent px-2 py-2 text-xs font-medium transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  isActive
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-foreground/60 hover:text-foreground'
                }`}
              >
                {tab.label}
              </button>
            )
          })}
        </div>
      </div>
      {/* Desktop: single row pill/segment control */}
      <div className="hidden sm:block mb-6">
        <div
          className="grid w-full items-center justify-center rounded-lg bg-muted p-[3px] text-muted-foreground"
          style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
          role="tablist"
          aria-label="Orders"
          onKeyDown={tablistKeyDown}
        >
          {tabs.map(tab => {
            const isActive = active === tab.value
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onChange(tab.value)}
                className={`inline-flex items-center justify-center whitespace-nowrap rounded-md border border-transparent px-2 py-1.5 text-sm font-medium transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  isActive
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-foreground/60 hover:text-foreground'
                }`}
              >
                {tab.label}
              </button>
            )
          })}
        </div>
      </div>
    </>
  )
}

// ── Hub ───────────────────────────────────────────────────────────────────────

export function MultiRoleOrdersHub({
  roles,
  salesmanOrders,
  userName,
  pickerQueue,
  currentPickerId,
  billerOrders,
  currentBillerId,
  dispatcherOrders,
  deliveryDrivers = [],
  catalogue,
  sets,
  pickers,
  billingVendors = [],
}: Props) {
  const hasSalesman   = roles.includes('salesman')
  const hasPicker     = roles.includes('picker')
  const hasBiller     = roles.includes('biller')
  const hasDispatcher = roles.includes('dispatcher')

  const TABS: Tab[] = [
    ...(hasSalesman   ? [{ value: 'salesman',   label: 'Salesman' }]   : []),
    ...(hasPicker     ? [{ value: 'picker',     label: 'Picker' }]     : []),
    ...(hasBiller     ? [{ value: 'biller',     label: 'Biller' }]     : []),
    ...(hasDispatcher ? [{ value: 'dispatcher', label: 'Dispatcher' }] : []),
  ]

  const defaultTab = TABS[0]?.value || 'salesman'
  const [activeTab, setActiveTab] = useState(defaultTab)

  // Tab from the address (#picker); the sidebar changes it without reloading the page.
  useEffect(() => {
    const read = () => {
      const hash = window.location.hash.replace('#', '')
      if (TABS.some(t => t.value === hash)) setActiveTab(hash)
    }
    read()
    window.addEventListener('hashchange', read)
    return () => window.removeEventListener('hashchange', read)
  }, [])

  function handleTabChange(tab: string) {
    setActiveTab(tab)
    window.location.hash = tab
  }
  // Keyboard: Alt+1…9 switch tabs (the biller's own tabs inside use Alt+Shift).
  useTabKeys(TABS, handleTabChange, { group: 'Orders tabs' })

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-4xl mx-auto px-3 sm:px-4 py-4 sm:py-6">
        {/* Page header */}
        <div className="flex items-center justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-foreground">Orders<span className="hidden md:inline">{TABS.length > 1 ? ` · ${TABS.find(t => t.value === activeTab)?.label ?? ''}` : ''}</span></h1>
            {TABS.length > 1 && (
              <p className="hidden sm:block text-sm text-muted-foreground mt-0.5">Switch between your roles: orders, picking, billing, dispatch</p>
            )}
          </div>
          <PageNav />
        </div>

        {/* Retailer shop orders waiting for staff: salesmen confirm them. */}
        {hasSalesman && <ShopOrdersPanel />}

        {/* Role tabs on phones only, and only with more than one role (one tab would be a dead button). */}
        {TABS.length > 1 && <div className="md:hidden"><GridTabBar tabs={TABS} active={activeTab} onChange={handleTabChange} /></div>}

        {hasSalesman && activeTab === 'salesman' && (
          <SalesmanDashboard orders={salesmanOrders} userName={userName} userId={currentPickerId} embedded catalogue={catalogue} sets={sets} pickers={pickers} />
        )}

        {hasPicker && activeTab === 'picker' && (
          <PickerDashboard queue={pickerQueue} currentPickerId={currentPickerId} embedded />
        )}

        {hasBiller && (
          <div className={activeTab === 'biller' ? '' : 'hidden'}>
            <BillerDashboard orders={billerOrders} currentBillerId={currentBillerId} vendors={billingVendors} articles={catalogue.articles.map(a => a.artNumber)} pickers={pickers} embedded />
          </div>
        )}

        {hasDispatcher && activeTab === 'dispatcher' && (
          <DispatcherDashboard orders={dispatcherOrders} drivers={deliveryDrivers} currentDispatcherId={currentBillerId} embedded />
        )}
      </div>
    </div>
  )
}
