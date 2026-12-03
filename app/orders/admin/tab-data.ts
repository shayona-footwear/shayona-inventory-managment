// Admin Orders hub: the data of ONE tab (server only). The page loads only Overview; the other tabs
// come from GET /api/orders/admin-tab?tab=… when opened (Orders speed, 22 Nov 2026). Queries per tab:
// overview 4, salesman 5, picker 1, biller 4, dispatcher 2, procurement 1 (in parallel). Salesman
// and Biller include the catalogue version (1 tiny query) so the browser's catalogue copy is
// downloaded again only after a Master change (lib/use-catalogue-cache.ts).

import { asc, eq } from 'drizzle-orm'
import { db } from '@/lib/db'
import { vendors } from '@/lib/db/schema'
import { retailerColumns, toBillingVendor } from '@/lib/retailer-columns'
import type { SessionUser } from '@/lib/authz'
import type { BillingVendor } from '@/components/billing-scanner-page'
import {
  getAllOrders, getAllSalesmanOrders, getBillerQueue, getOrderStats, getPickerQueue, getProcurementSummary,
} from '@/app/actions/orders'
import { loadDispatchQueue } from '@/lib/delivery/queue'
import { getUsersByRole } from '@/app/actions/users'
import { getSets } from '@/app/actions/sets'
import { listPickerChoices } from '@/lib/orders/pickers'
import { getCatalogueVersion } from '@/lib/catalog/version'

export const ADMIN_TABS = ['overview', 'salesman', 'picker', 'biller', 'dispatcher', 'procurement'] as const
export type AdminTab = (typeof ADMIN_TABS)[number]

/** Accountants see the picker / biller / dispatcher tabs only with that role too (as before). */
export function tabAllowed(tab: AdminTab, roles: readonly string[]): boolean {
  const accountantOnly = !roles.includes('admin') && roles.includes('accountant')
  if (!accountantOnly) return true
  return tab === 'picker' || tab === 'biller' || tab === 'dispatcher' ? roles.includes(tab) : true
}

/** Pickers to choose from: pickers + admins (admins can pick too), one row each. */
async function pickerChoices() {
  const [pickerRows, adminRows] = await Promise.all([getUsersByRole('picker'), getUsersByRole('admin')])
  return Array.from(new Map([...adminRows, ...pickerRows].map((p) => [p.id, p])).values())
    .map((p) => ({ id: p.id, name: p.name, email: p.email, role: 'picker' as const, createdAt: new Date() }))
}

export async function loadOverview() {
  const [stats, allOrders, pickers] = await Promise.all([getOrderStats(), getAllOrders(), pickerChoices()])
  return { stats, allOrders, pickers }
}

async function loadSalesman() {
  const [salesmanOrders, sets, pickers, catalogueVersion] = await Promise.all([getAllSalesmanOrders(), getSets(), pickerChoices(), getCatalogueVersion(db)])
  return { salesmanOrders, sets, pickers_list: pickers.map((p) => ({ id: p.id, name: p.name ?? null })), catalogueVersion }
}

async function loadBiller() {
  const [billerOrders, vendorRows, pickers, catalogueVersion] = await Promise.all([
    getBillerQueue(),
    db.select(retailerColumns).from(vendors).where(eq(vendors.status, 'active')).orderBy(asc(vendors.partyName)),
    listPickerChoices(db), // Direct bill: who picked it
    getCatalogueVersion(db),
  ])
  const billingVendors: BillingVendor[] = vendorRows.map(toBillingVendor)
  return { billerOrders, billingVendors, pickers, catalogueVersion }
}

/** Bills with their shop + delivery partners (2 queries in parallel, lib/delivery/queue.ts). */
function loadDispatcher() {
  return loadDispatchQueue()
}

export async function loadAdminTab(tab: AdminTab) {
  switch (tab) {
    case 'overview': return loadOverview()
    case 'salesman': return loadSalesman()
    case 'picker': return { pickerQueue: await getPickerQueue() }
    case 'biller': return loadBiller()
    case 'dispatcher': return loadDispatcher()
    case 'procurement': return { procurementRows: await getProcurementSummary({ status: 'pending' }) }
  }
}

export type AdminTabData = {
  overview: Awaited<ReturnType<typeof loadOverview>>
  salesman: Awaited<ReturnType<typeof loadSalesman>>
  picker: { pickerQueue: Awaited<ReturnType<typeof getPickerQueue>> }
  biller: Awaited<ReturnType<typeof loadBiller>>
  dispatcher: Awaited<ReturnType<typeof loadDispatcher>>
  procurement: { procurementRows: Awaited<ReturnType<typeof getProcurementSummary>> }
}

export type { SessionUser }
