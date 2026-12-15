// Which of the three bill series a bill belongs to (owner, 2 Dec 2026; lib/billing/bill-number.ts):
// Shayona = GST bills, Sai = party bills without GST, Cash = walk-in (no party, no ledger).
// Used by Biller → Receipts' filter and the accounts email (lib/billing/accounts-mail.ts). Client-safe.

export type BillKind = 'shayona' | 'sai' | 'cash'
export const BILL_KINDS: readonly BillKind[] = ['shayona', 'sai', 'cash']
export const BILL_KIND_LABEL: Record<BillKind, string> = { shayona: 'Shayona', sai: 'Sai', cash: 'Cash' }

/** Same rule as billSeriesFor: walk-in first, then no-GST. */
export function billKindOf(a: { taxType: string; walkIn: boolean }): BillKind {
  return a.walkIn ? 'cash' : a.taxType === 'untaxed' ? 'sai' : 'shayona'
}

/** The kinds asked for, known ones only, in the usual order; none or junk = all three. */
export function cleanBillKinds(raw: unknown): BillKind[] {
  const asked = new Set(Array.isArray(raw) ? raw.map(String) : [])
  const kinds = BILL_KINDS.filter((k) => asked.has(k))
  return kinds.length ? kinds : [...BILL_KINDS]
}

/** SQL for a sale_bills row's kind (alias "sb"). */
export const BILL_KIND_SQL = `CASE WHEN sb."retailerId" IS NULL THEN 'cash' WHEN sb."taxType" = 'untaxed' THEN 'sai' ELSE 'shayona' END`

/** Today as YYYY-MM-DD in India time (the bill date's calendar). */
export function istDay(d: Date = new Date()): string {
  return new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10)
}
