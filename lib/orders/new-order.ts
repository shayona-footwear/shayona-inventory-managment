// A new staff order (salesman / admin). Server only. Used by app/actions/orders.ts (createOrder, and
// sendOrderAction for orders sent from the phone's outbox, lib/outbox.ts).

import { eq, sql } from 'drizzle-orm'
import { orderItems, orders, retailers } from '@/lib/db/schema'
import type { Db, Tx } from '@/lib/db/types'
import type { Role } from '@/lib/permissions'
import { audit } from '@/lib/audit'
import { nextOrderNumber } from './order-number'
import { cleanArticleNotes } from './article-notes'
import { enforceCredit } from '@/lib/payments/credit'
import { cleanBillAs, type BillAs } from './bill-as'

export interface OrderItemInput {
  artNumber: string
  colorNumber?: string
  sizeNumber?: string
  /** Exact article code (the name can cover several codes with the same sizes). */
  artCode?: string
  quantityOrdered: number
}

export interface CreateOrderInput {
  shopkeeperName: string
  notes?: string
  /** Per-article note: MRP only / Mix / words (lib/orders/article-notes.ts). Kept for articles on the order only. */
  articleNotes?: unknown
  items: OrderItemInput[]
  /** Admin only: place the order although the party is on credit hold (lib/payments/credit.ts). */
  overrideCredit?: boolean
  /** The phone's id (lib/outbox.ts, migration 0032): sending the same order again returns the one saved. */
  clientId?: string
  /** Shayona / Sai / Cash (lib/orders/bill-as.ts); missing = Shayona. */
  billAs?: BillAs
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Exact (case-insensitive) retailer match for the typed party name. */
export async function retailerIdFor(tx: Tx, name: string): Promise<string | null> {
  const [r] = await tx.select({ id: retailers.id }).from(retailers)
    .where(sql`lower(btrim(${retailers.partyName})) = lower(btrim(${name}))`).limit(1)
  return r?.id ?? null
}

/**
 * Header and lines are written together or not at all. With a clientId (the phone's outbox) the order
 * already saved under it is returned first — before the credit check, so a resend is never refused —
 * and two sends at the same moment still make one order (ON CONFLICT). +1 indexed lookup for those.
 */
export async function saveNewOrder(db: Db, u: { id: string; name: string; roles: Role[] }, input: CreateOrderInput) {
  if (!input.items.length) throw new Error('At least one item required')
  const clientId = input.clientId ?? null
  if (clientId !== null && !UUID.test(clientId)) throw new Error('Bad request: missing order id. Reload the page.')
  const savedUnder = (tx: Tx, id: string) => tx.select().from(orders).where(eq(orders.clientId, id)).limit(1).then((r) => r[0])

  return db.transaction(async (tx) => {
    if (clientId) {
      const prev = await savedUnder(tx, clientId)
      if (prev) return prev
    }
    const retailerId = await retailerIdFor(tx, input.shopkeeperName)
    // Credit hold (owner, 22 Nov 2026): unpaid past the party's credit days → no new order unless an admin allows it.
    const held = retailerId
      ? await enforceCredit(tx, { retailerId }, { allowed: u.roles.includes('admin'), requested: input.overrideCredit === true })
      : null
    const [created] = await tx.insert(orders).values({
      orderNumber: await nextOrderNumber(tx),
      shopkeeperName: input.shopkeeperName,
      retailerId,
      salesmanId: u.id,
      notes: input.notes,
      articleNotes: cleanArticleNotes(input.articleNotes, input.items.map(i => i.artNumber)),
      status: 'pending',
      billAs: cleanBillAs(input.billAs),
      clientId,
    }).onConflictDoNothing({ target: orders.clientId, where: sql`${orders.clientId} IS NOT NULL` }).returning()
    // The same order sent twice at the same moment: the other send saved it.
    if (!created) return (await savedUnder(tx, clientId!))!
    await tx.insert(orderItems).values(
      input.items.map((item) => ({
        orderId: created.id,
        artNumber: item.artNumber.toUpperCase(),
        colorNumber: item.colorNumber?.toUpperCase(),
        sizeNumber: item.sizeNumber?.toUpperCase(),
        artCode: item.artCode?.trim().toUpperCase() || null,
        quantityOrdered: item.quantityOrdered,
      }))
    )
    if (held) {
      await audit(tx, { actor: { id: u.id, name: u.name }, action: 'order.credit_override', entityType: 'order', entityId: created.id,
        after: { retailerId, overduePaise: held.overduePaise, creditDays: held.creditDays, oldest: held.overdue[0] ?? null } })
    }
    return created
  })
}
