// Official sale bill numbers (owner, 22 Nov 2026; migration 0016). Server only.
//
// A bill takes its number inside the billing transaction: one locked UPDATE … RETURNING on the
// counter (the same pattern Carbon ERP uses after fixing a read-then-write race), so two bills can
// never share a number, and a bill that fails rolls the counter back (no gaps). An order that already
// has a number keeps it (sent back for editing, billed again). HSN is copied onto the bill lines in
// the same transaction.

import { sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'

// Three counters (owner, 2 Dec 2026): Shayona = GST bills; Sai = bills without GST for parties;
// cash walk-in = its own counter, so walk-in bills never use up Shayona or Sai numbers.

/** Shayona Shoe Palace — GST bills (migration 0016). */
export const SALE_BILL = 'sale_bill'
/** Sai — bills without GST for parties (owner, 23 Nov 2026; migration 0017). */
export const SALE_BILL_UNTAXED = 'sale_bill_untaxed'
/**
 * Cash walk-in customers (owner, 2 Dec 2026). No migration: the counter row is created by the first
 * walk-in bill or the first save in Master → Bill template (like the order counter).
 */
export const SALE_BILL_WALKIN = 'sale_bill_walkin'
export type BillSeries = typeof SALE_BILL | typeof SALE_BILL_UNTAXED | typeof SALE_BILL_WALKIN
export const BILL_SERIES: readonly BillSeries[] = [SALE_BILL, SALE_BILL_UNTAXED, SALE_BILL_WALKIN]
/** Prefix a counter starts with before its row exists ("C" is taken by cash receipt slips). */
export const DEFAULT_BILL_PREFIX: Record<BillSeries, string> = { [SALE_BILL]: '', [SALE_BILL_UNTAXED]: 'E', [SALE_BILL_WALKIN]: 'W' }
export const BILL_SERIES_NAME: Record<BillSeries, string> = {
  [SALE_BILL]: 'Shayona (GST bills)', [SALE_BILL_UNTAXED]: 'Sai (bills without GST)', [SALE_BILL_WALKIN]: 'cash walk-in bills',
}

export function billSeriesFor(taxType: string, walkIn = false): BillSeries {
  return walkIn ? SALE_BILL_WALKIN : taxType === 'untaxed' ? SALE_BILL_UNTAXED : SALE_BILL
}

export interface BillNumbering { prefix: string; next: number; padding: number; updatedByName: string; updatedAt: string }

/**
 * True when a bill number of one series could read as a number of the other (prefix "E" + 123 and
 * prefix "E1" + 23 both give "E123"), so the two series must not use these prefixes together.
 */
export function prefixesClash(a: string, b: string): boolean {
  const A = a.toUpperCase(), B = b.toUpperCase()
  const covers = (x: string, y: string) => x.startsWith(y) && /^[0-9]*$/.test(x.slice(y.length))
  return covers(A, B) || covers(B, A)
}

export function formatBillNo(prefix: string, n: number, padding: number): string {
  return `${prefix}${String(n).padStart(padding, '0')}`
}

/**
 * The order's bill number: its existing one, or the next from the series' counter. An order billed
 * again in another series (Shayona ↔ Sai ↔ walk-in) takes a new number; the old one stays on its
 * cancelled sale_bills row. A walk-in bill numbered before 2 Dec 2026 keeps its Sai number if billed
 * again as walk-in. 1–3 statements.
 */
export async function assignBillNo(tx: DbOrTx, orderId: number, series: BillSeries = SALE_BILL, wanted?: string): Promise<string> {
  if (wanted !== undefined) return setBillNo(tx, orderId, series, wanted)
  const cur = (await tx.execute<{ billNo: string | null; lastTax: string | null; lastWalkIn: boolean | null }>(sql`
    SELECT o."billNo", l."taxType" AS "lastTax", l."retailerId" IS NULL AS "lastWalkIn"
    FROM orders o
    LEFT JOIN LATERAL (SELECT b."taxType", b."retailerId" FROM sale_bills b WHERE b."orderId" = o.id ORDER BY b.id DESC LIMIT 1) l ON true
    WHERE o.id = ${orderId} FOR UPDATE OF o`)).rows[0]
  if (!cur) throw new Error('Order not found.')
  const lastSeries = cur.lastTax == null ? SALE_BILL : billSeriesFor(cur.lastTax, !!cur.lastWalkIn)
  if (cur.billNo && lastSeries === series) return cur.billNo
  const seq = (await tx.execute<{ prefix: string; n: string; padding: number }>(series === SALE_BILL_WALKIN
    ? sql`
    INSERT INTO document_sequences (name, prefix, next, padding, "updatedByName") VALUES (${series}, ${DEFAULT_BILL_PREFIX[series]}, 2, 0, 'first walk-in bill')
    ON CONFLICT (name) DO UPDATE SET next = document_sequences.next + 1
    RETURNING prefix, next - 1 AS n, padding`
    : sql`
    UPDATE document_sequences SET next = next + 1 WHERE name = ${series}
    RETURNING prefix, next - 1 AS n, padding`)).rows[0]
  if (!seq) throw new Error('Bill numbering is not set up (document_sequences).')
  const billNo = formatBillNo(seq.prefix, Number(seq.n), seq.padding)
  try {
    await tx.execute(sql`UPDATE orders SET "billNo" = ${billNo} WHERE id = ${orderId}`)
  } catch (e) {
    if (/orders_bill_no_key|duplicate key/i.test(String((e as Error).message) + String((e as { cause?: Error }).cause?.message ?? ''))) {
      throw new Error(`Bill number ${billNo} is already used. An admin should set "Next bill number" higher in Master → Bill template.`)
    }
    throw e
  }
  return billNo
}

/**
 * A bill number typed by an admin (Edit bill, owner 15 Dec 2026), read in the bill's series: "12",
 * "0012" and (prefix E) "e12" all give that series' number 12, formatted with its prefix and digits.
 * Null when it does not fit the series. Pure.
 */
export function parseTypedBillNo(typed: string, prefix: string, padding: number): { billNo: string; n: number } | null {
  let s = String(typed ?? '').trim()
  if (prefix && s.toUpperCase().startsWith(prefix.toUpperCase())) s = s.slice(prefix.length)
  if (!/^[0-9]{1,10}$/.test(s)) return null
  const n = Number(s)
  if (!(n >= 1)) return null
  return { billNo: formatBillNo(prefix, n, padding), n }
}

/**
 * Give the order the bill number an admin typed (Edit bill). It must fit the bill's series and be on
 * no other bill (active or cancelled); the series' counter is moved past it so a later bill never
 * takes it. 4 statements.
 */
async function setBillNo(tx: DbOrTx, orderId: number, series: BillSeries, wanted: string): Promise<string> {
  const s = await getBillNumbering(tx, series)
  const p = parseTypedBillNo(wanted, s.prefix, s.padding)
  if (!p) throw new Error(`Bill no. "${String(wanted).trim()}" does not fit the ${BILL_SERIES_NAME[series]}: type a number like ${formatBillNo(s.prefix, s.next, s.padding)}.`)
  if (p.billNo.length > 16) throw new Error('A GST bill number may have at most 16 characters.')
  const taken = (await tx.execute<{ orderNumber: string; cancelled: boolean }>(sql`
    SELECT o."orderNumber", NOT EXISTS (SELECT 1 FROM sale_bills a WHERE a."orderId" = o.id AND a.status = 'active') AS cancelled
    FROM orders o
    WHERE o.id <> ${orderId} AND (o."billNo" = ${p.billNo} OR EXISTS (SELECT 1 FROM sale_bills b WHERE b."orderId" = o.id AND b."billNo" = ${p.billNo}))
    LIMIT 1`)).rows[0]
  if (taken) throw new Error(`Bill no. ${p.billNo} is already used by ${taken.cancelled ? 'a cancelled bill' : 'another bill'} (${taken.orderNumber}). Bill numbers are never used twice.`)
  try {
    await tx.execute(sql`UPDATE orders SET "billNo" = ${p.billNo} WHERE id = ${orderId}`)
  } catch (e) {
    if (/orders_bill_no_key|duplicate key/i.test(String((e as Error).message) + String((e as { cause?: Error }).cause?.message ?? ''))) {
      throw new Error(`Bill no. ${p.billNo} is already used by another bill.`)
    }
    throw e
  }
  await tx.execute(sql`
    INSERT INTO document_sequences (name, prefix, next, padding, "updatedByName") VALUES (${series}, ${s.prefix}, ${p.n + 1}, ${s.padding}, 'bill no. typed on Edit bill')
    ON CONFLICT (name) DO UPDATE SET next = greatest(document_sequences.next, EXCLUDED.next)`)
  return p.billNo
}

/** Copy each line's HSN from the article (code, else name) onto the order's bill lines. 1 statement. */
export async function stampBillLineHsn(tx: DbOrTx, orderId: number): Promise<void> {
  await tx.execute(sql`
    UPDATE bill_lines b SET hsn = (
      SELECT a.hsn FROM articles a
      WHERE a.hsn <> '' AND (upper(btrim(a."artCode")) = upper(btrim(b."artNumber")) OR upper(btrim(a."artName")) = upper(btrim(b."artNumber")))
      ORDER BY (upper(btrim(a."artCode")) = upper(btrim(b."artNumber"))) DESC, a.active DESC LIMIT 1)
    WHERE b."orderId" = ${orderId} AND b.hsn IS NULL`)
}

/** Current numbering, for Master → Bill template. 1 query. */
export async function getBillNumbering(db: DbOrTx, series: BillSeries = SALE_BILL): Promise<BillNumbering> {
  const r = (await db.execute<{ prefix: string; next: string; padding: number; updatedByName: string; updatedAt: string }>(sql`
    SELECT prefix, next, padding, "updatedByName", "updatedAt" FROM document_sequences WHERE name = ${series}`)).rows[0]
  if (!r) return { prefix: DEFAULT_BILL_PREFIX[series] ?? '', next: 1, padding: 0, updatedByName: '', updatedAt: '' }
  return { prefix: r.prefix, next: Number(r.next), padding: r.padding, updatedByName: r.updatedByName, updatedAt: new Date(r.updatedAt).toISOString() }
}

/** Highest number already given with this prefix (a new "next" must be above it). 1 query. */
export async function highestBillNumber(db: DbOrTx, prefix: string): Promise<number> {
  const r = (await db.execute<{ max: string | null }>(sql`
    SELECT max(substring("billNo" FROM ${prefix.length + 1}::int)::bigint) AS max FROM orders
    WHERE "billNo" IS NOT NULL AND left("billNo", ${prefix.length}::int) = ${prefix}
      AND substring("billNo" FROM ${prefix.length + 1}::int) ~ '^[0-9]{1,15}$'`)).rows[0]
  return Number(r?.max ?? 0)
}
