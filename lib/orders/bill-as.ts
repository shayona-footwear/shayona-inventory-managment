// Bill as (owner, 10 Dec 2026; migration 0038): an order is marked Shayona Shoe Palace, Sai or Cash
// when the salesman places it (or later by an admin / biller), and the bill opens in that series.
// The biller can still change the type on the bill. Shared by client and server.

import type { TaxType } from '@/lib/billing/bill-totals'

export const BILL_AS = ['shayona', 'sai', 'cash'] as const
export type BillAs = (typeof BILL_AS)[number]

export const BILL_AS_LABEL: Record<BillAs, string> = { shayona: 'Shayona Shoe Palace', sai: 'Sai', cash: 'Cash' }
/** Short words for buttons and badges. */
export const BILL_AS_SHORT: Record<BillAs, string> = { shayona: 'Shayona', sai: 'Sai', cash: 'Cash' }
export const BILL_AS_HINT: Record<BillAs, string> = {
  shayona: 'GST bill (Shayona Shoe Palace)',
  sai: 'Sai bill without GST',
  cash: 'Cash walk-in bill: paid now, not on the party ledger',
}

export function isBillAs(v: unknown): v is BillAs {
  return typeof v === 'string' && (BILL_AS as readonly string[]).includes(v)
}

/** Unknown or missing → Shayona (the default, and what every order before 0038 is). */
export function cleanBillAs(v: unknown): BillAs {
  return isBillAs(v) ? v : 'shayona'
}

/**
 * The bill the order starts as: walk-in for Cash, else the GST type. Shayona uses the party's own GST
 * type, but a party set to "Without GST" in the master still starts as a GST bill (within state).
 */
export function billStartFor(billAs: BillAs | null | undefined, partyTaxType: TaxType | null | undefined): { walkIn: boolean; taxType: TaxType } {
  const party = partyTaxType ?? 'intra_state'
  if (billAs === 'cash') return { walkIn: true, taxType: 'untaxed' }
  if (billAs === 'sai') return { walkIn: false, taxType: 'untaxed' }
  if (billAs === 'shayona') return { walkIn: false, taxType: party === 'untaxed' ? 'intra_state' : party }
  return { walkIn: false, taxType: party }
}

/**
 * The mark a bill leaves on its order (owner, 15 Dec 2026: "once marked Sai it should remember, even
 * in Direct bill"): billing saves the series it was made in, so billing it again, editing it or
 * opening it later starts the same way. Walk-in = Cash, without GST = Sai, else Shayona.
 */
export function billAsOfBill(taxType: TaxType, walkIn: boolean): BillAs {
  return walkIn ? 'cash' : taxType === 'untaxed' ? 'sai' : 'shayona'
}
