'use server'

// Delivery partners (owner, 4 Dec 2026): tempo drivers, their phone and the areas they go to
// (Master → Delivery partners), Pick Up of one or several bills by one driver, and a shop's area
// set from Pick Up or Master so the drivers going there are suggested next time.

import { asc, eq, sql } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { db } from '@/lib/db'
import { deliveryPartners, retailers } from '@/lib/db/schema'
import { requireAnyRole, requirePermission } from '@/lib/authz'
import { audit } from '@/lib/audit'
import { bumpCatalogueVersion } from '@/lib/catalog/version'
import { cleanAreas } from '@/lib/delivery/match'
import { dispatchBills, type PickupBill } from '@/lib/delivery/dispatch'

export type DeliveryPartner = {
  id: number
  name: string
  phone: string
  areas: string[]
  notes: string
  status: 'active' | 'inactive'
}
export type DeliveryPartnerInput = Omit<DeliveryPartner, 'id'> & { id?: number }

const partnerColumns = {
  id: deliveryPartners.id,
  name: deliveryPartners.name,
  phone: deliveryPartners.phone,
  areas: deliveryPartners.areas,
  notes: deliveryPartners.notes,
  status: deliveryPartners.status,
}

function listPartners(): Promise<DeliveryPartner[]> {
  return db.select(partnerColumns).from(deliveryPartners).orderBy(asc(deliveryPartners.name))
}

function pgCode(e: unknown): string | undefined {
  return (e as { cause?: { code?: string } })?.cause?.code ?? (e as { code?: string })?.code
}

/** Every partner, A–Z. 1 query. */
export async function getDeliveryPartners(): Promise<DeliveryPartner[]> {
  await requireAnyRole('admin', 'accountant', 'dispatcher')
  return listPartners()
}

/** Add or change a partner. Returns the new list (2–4 statements). */
export async function saveDeliveryPartner(input: DeliveryPartnerInput): Promise<DeliveryPartner[]> {
  const u = await requirePermission('delivery.edit')
  const clean = {
    name: input.name.replace(/\s+/g, ' ').trim().slice(0, 80),
    phone: input.phone.replace(/\s+/g, ' ').trim().slice(0, 40),
    areas: cleanAreas(input.areas ?? []),
    notes: (input.notes ?? '').trim().slice(0, 500),
    status: input.status === 'inactive' ? 'inactive' as const : 'active' as const,
  }
  if (!clean.name) throw new Error('Enter the driver’s name.')
  try {
    await db.transaction(async (tx) => {
      if (input.id) {
        const [before] = await tx.select(partnerColumns).from(deliveryPartners).where(eq(deliveryPartners.id, input.id)).for('update')
        if (!before) throw new Error('This delivery partner was removed. Reload the page.')
        await tx.update(deliveryPartners).set({ ...clean, updatedAt: sql`now()` }).where(eq(deliveryPartners.id, input.id))
        await audit(tx, { actor: { id: u.id, name: u.name }, action: 'delivery_partner.updated', entityType: 'delivery_partner', entityId: input.id, before, after: clean })
      } else {
        const [row] = await tx.insert(deliveryPartners).values(clean).returning({ id: deliveryPartners.id })
        await audit(tx, { actor: { id: u.id, name: u.name }, action: 'delivery_partner.created', entityType: 'delivery_partner', entityId: row.id, after: clean })
      }
    })
  } catch (e) {
    if (pgCode(e) === '23505') throw new Error(`A delivery partner named ${clean.name} already exists.`)
    throw e
  }
  revalidatePath('/master')
  return listPartners()
}

/** Remove a partner who never took a bill; one who did is made inactive instead (history keeps them). */
export async function deleteDeliveryPartner(id: number): Promise<DeliveryPartner[]> {
  const u = await requirePermission('delivery.edit')
  try {
    await db.transaction(async (tx) => {
      const [before] = await tx.delete(deliveryPartners).where(eq(deliveryPartners.id, id)).returning(partnerColumns)
      if (before) await audit(tx, { actor: { id: u.id, name: u.name }, action: 'delivery_partner.deleted', entityType: 'delivery_partner', entityId: id, before })
    })
  } catch (e) {
    if (pgCode(e) === '23503') throw new Error('This driver has taken bills, so they stay in the history. Make them Inactive instead.')
    throw e
  }
  revalidatePath('/master')
  return listPartners()
}

/**
 * Pick Up: one driver takes these bills (one or many), each with its bundles. Bills another
 * dispatcher picked up a moment earlier are skipped. Returns the ids picked up now. 1 statement.
 */
export async function pickUpBills(bills: PickupBill[], driverName: string, partnerId: number | null): Promise<number[]> {
  const u = await requireAnyRole('dispatcher', 'admin')
  const done = await dispatchBills(db, u.id, { bills, driverName, partnerId })
  revalidatePath('/orders')
  revalidatePath('/orders/admin')
  return done
}

/**
 * Set a shop's area (from Pick Up or Master → Delivery partners), so the drivers going there are
 * suggested next time. Only the area changes. 4 statements in one transaction.
 */
export async function setRetailerArea(retailerId: string, area: string): Promise<string> {
  const u = await requirePermission('delivery.set_area')
  const clean = area.replace(/\s+/g, ' ').trim().slice(0, 60)
  await db.transaction(async (tx) => {
    const [before] = await tx.select({ area: retailers.area }).from(retailers).where(eq(retailers.id, retailerId)).for('update')
    if (!before) throw new Error('This shop was not found. Reload the page.')
    if (before.area === clean) return
    await tx.update(retailers).set({ area: clean, updatedAt: sql`now()` }).where(eq(retailers.id, retailerId))
    await bumpCatalogueVersion(tx) // retailers are in the Orders catalogue
    await audit(tx, { actor: { id: u.id, name: u.name }, action: 'retailer.area_set', entityType: 'retailer', entityId: retailerId, before, after: { area: clean } })
  })
  return clean
}
