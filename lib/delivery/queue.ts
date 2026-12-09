// Dispatch queue (Orders → Dispatcher): bills ready to pick up or out for delivery, each with its
// shop's phone and place, plus the active delivery partners (owner, 4 Dec 2026). Server only; the
// caller has checked the user (dispatcher, admin, accountant).
//
// 2 queries in parallel. The shop comes with each bill (by retailerId, else by party name as before)
// instead of the whole retailer list, so the screen gets only the shops it shows.

import { asc, eq, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { deliveryPartners } from '@/lib/db/schema'
import type { DriverLite } from './match'
import type { DbOrTx } from '@/lib/db/types'

export type DispatchOrder = {
  id: number
  orderNumber: string
  shopkeeperName: string
  status: string
  packedAt: Date | null
  /** Sale bill number (what the driver's paper shows) and when it was billed; a direct bill has no packedAt. */
  billNo: string | null
  billedAt: Date | null
  totalBundles: number | null
  /** Cartons (migration 0030); shown with the bundles as "7B/2K". */
  totalCartons: number | null
  dispatcherId: string | null
  deliveryAgentName: string | null
  shopkeeperPhone: string | null
  /** Address and city for display. */
  shopkeeperAddress: string | null
  retailerId: string | null
  area: string
  city: string
  address: string
}

export type DeliveryDriver = DriverLite

export async function loadDispatchQueue(conn: DbOrTx = db): Promise<{ dispatchOrders: DispatchOrder[]; drivers: DeliveryDriver[] }> {
  const [orderRows, drivers] = await Promise.all([
    conn.execute<{
      id: number; orderNumber: string; shopkeeperName: string; status: string; packedAt: Date | null
      billNo: string | null; billedAt: Date | null
      totalBundles: number | null; totalCartons: number | null; dispatcherId: string | null; deliveryAgentName: string | null
      retailerId: string | null; phone: string | null; address: string | null; city: string | null; area: string | null
    }>(sql`
      SELECT o.id, o."orderNumber", o."shopkeeperName", o.status, o."packedAt", o."billNo", o."billedAt", o."totalBundles", o."totalCartons",
             o."dispatcherId", o."deliveryAgentName",
             r.id AS "retailerId", r.phone, r.address, r.city, r.area
      FROM orders o
      LEFT JOIN LATERAL (
        SELECT id, phone, address, city, area FROM retailers
        WHERE id = o."retailerId" OR (o."retailerId" IS NULL AND "partyName" = o."shopkeeperName")
        ORDER BY (id = o."retailerId") DESC NULLS LAST
        LIMIT 1
      ) r ON true
      WHERE o.status IN ('billed', 'dispatched')
      ORDER BY o."packedAt" DESC`),
    conn.select({ id: deliveryPartners.id, name: deliveryPartners.name, phone: deliveryPartners.phone, areas: deliveryPartners.areas })
      .from(deliveryPartners).where(eq(deliveryPartners.status, 'active')).orderBy(asc(deliveryPartners.name)),
  ])
  return {
    dispatchOrders: orderRows.rows.map((o) => ({
      id: Number(o.id),
      orderNumber: o.orderNumber,
      shopkeeperName: o.shopkeeperName,
      status: o.status,
      packedAt: o.packedAt,
      billNo: o.billNo,
      billedAt: o.billedAt,
      totalBundles: o.totalBundles,
      totalCartons: o.totalCartons,
      dispatcherId: o.dispatcherId,
      deliveryAgentName: o.deliveryAgentName,
      shopkeeperPhone: o.phone || null,
      shopkeeperAddress: [o.address, o.city].filter(Boolean).join(', ') || null,
      retailerId: o.retailerId,
      area: o.area ?? '',
      city: o.city ?? '',
      address: o.address ?? '',
    })),
    drivers,
  }
}
