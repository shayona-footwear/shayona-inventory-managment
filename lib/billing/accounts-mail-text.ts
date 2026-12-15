// The accounts email's subject and body (owner, 15 Dec 2026): the day's bills go to the old ERP's
// accounts as ONE PDF; the email lists each bill and the totals per series so the accountant can
// check what they enter. Pure (tested in tests/bill/accounts-mail.test.ts).

import { BILL_KINDS, BILL_KIND_LABEL, type BillKind } from '@/lib/billing/bill-kind'

export interface AccountsBillRow {
  no: string
  /** Bill date, YYYY-MM-DD. */
  date: string
  party: string
  gstin: string
  kind: BillKind
  pairs: number
  taxablePaise: number
  gstPaise: number
  totalPaise: number
  /** Automatic email: the bill was edited after an earlier email (this copy replaces it). */
  changed?: boolean
}

export interface CancelledRow { no: string; date: string; party: string; totalPaise: number; reason: string }

export interface AccountsMailInput {
  bills: AccountsBillRow[]
  cancelled?: CancelledRow[]
  shopName: string
  contact?: string
  /** True for the evening email (words say "since the last email"). */
  auto?: boolean
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** 2026-12-15 → 15 Dec 2026 */
export function dayText(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number)
  return y && m && d ? `${String(d).padStart(2, '0')} ${MONTHS[m - 1]} ${y}` : ymd
}

const rs = (paise: number) => `Rs. ${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

/** "15 Dec 2026", or "14 Dec 2026 – 15 Dec 2026" when the bills span days. */
export function datesText(dates: string[]): string {
  const sorted = [...new Set(dates)].sort()
  if (sorted.length === 0) return ''
  return sorted.length === 1 ? dayText(sorted[0]) : `${dayText(sorted[0])} – ${dayText(sorted[sorted.length - 1])}`
}

/** Bills in the order of the PDF: Shayona, Sai, Cash; each by date then bill number as given. */
export function sortForAccounts<T extends Pick<AccountsBillRow, 'kind' | 'date'>>(bills: T[]): T[] {
  return bills.map((b, i) => ({ b, i }))
    .sort((x, y) => BILL_KINDS.indexOf(x.b.kind) - BILL_KINDS.indexOf(y.b.kind) || x.b.date.localeCompare(y.b.date) || x.i - y.i)
    .map((x) => x.b)
}

export function seriesTotals(bills: AccountsBillRow[]): Array<{ kind: BillKind; bills: number; pairs: number; totalPaise: number }> {
  return BILL_KINDS.map((kind) => {
    const of = bills.filter((b) => b.kind === kind)
    return { kind, bills: of.length, pairs: of.reduce((s, b) => s + b.pairs, 0), totalPaise: of.reduce((s, b) => s + b.totalPaise, 0) }
  }).filter((t) => t.bills > 0)
}

export function pdfNameFor(bills: Pick<AccountsBillRow, 'date'>[]): string {
  const d = [...new Set(bills.map((b) => b.date))].sort()
  return d.length <= 1 ? `Bills-${d[0] ?? 'none'}.pdf` : `Bills-${d[0]}-to-${d[d.length - 1]}.pdf`
}

export function accountsMailContent(m: AccountsMailInput): { subject: string; text: string; html: string } {
  const bills = sortForAccounts(m.bills)
  const cancelled = m.cancelled ?? []
  const when = datesText(bills.map((b) => b.date)) || datesText(cancelled.map((c) => c.date))
  const subject = `Bills ${when} — ${bills.length} bill${bills.length === 1 ? '' : 's'}${cancelled.length ? `, ${cancelled.length} cancelled` : ''} — ${m.shopName}`
  const totals = seriesTotals(bills)
  const changed = bills.filter((b) => b.changed)
  const intro = bills.length
    ? `${m.auto ? 'Bills made since the last email' : `Bills of ${when}`}: ${bills.length}, all in the attached PDF (Shayona first, then Sai, then Cash).`
    : 'No new bills since the last email.'

  const text = [
    intro, '',
    ...totals.map((t) => `${BILL_KIND_LABEL[t.kind]}: ${t.bills} bills, ${t.pairs} pairs, ${rs(t.totalPaise)}`),
    ...(changed.length ? ['', `Changed after the last email (the attached copy replaces it): ${changed.map((b) => b.no).join(', ')}`] : []),
    ...(cancelled.length ? ['', 'Cancelled since the last email:', ...cancelled.map((c) => `- Bill ${c.no}, ${dayText(c.date)}, ${c.party}, ${rs(c.totalPaise)}${c.reason ? ` (${c.reason})` : ''}`)] : []),
    ...(bills.length ? ['', 'Bill | Date | Series | Party | GSTIN | Pairs | Taxable | GST | Total',
      ...bills.map((b) => `${b.no}${b.changed ? ' (changed)' : ''} | ${dayText(b.date)} | ${BILL_KIND_LABEL[b.kind]} | ${b.party} | ${b.gstin || '-'} | ${b.pairs} | ${rs(b.taxablePaise)} | ${rs(b.gstPaise)} | ${rs(b.totalPaise)}`)] : []),
    '', `Regards,`, m.shopName, ...(m.contact ? [m.contact] : []),
  ].join('\n')

  const td = 'padding:4px 8px;border-bottom:1px solid #ddd'
  const num = `${td};text-align:right;white-space:nowrap`
  const html = [
    `<p>${esc(intro)}</p>`,
    totals.length ? `<table style="border-collapse:collapse;font-size:14px">${totals.map((t) => `<tr><td style="${td}"><b>${BILL_KIND_LABEL[t.kind]}</b></td><td style="${num}">${t.bills} bills</td><td style="${num}">${t.pairs} pairs</td><td style="${num}"><b>${esc(rs(t.totalPaise))}</b></td></tr>`).join('')}</table>` : '',
    changed.length ? `<p><b>Changed after the last email</b> (the attached copy replaces it): ${esc(changed.map((b) => b.no).join(', '))}</p>` : '',
    cancelled.length ? `<p><b>Cancelled since the last email:</b></p><ul>${cancelled.map((c) => `<li>Bill ${esc(c.no)}, ${esc(dayText(c.date))}, ${esc(c.party)}, ${esc(rs(c.totalPaise))}${c.reason ? ` (${esc(c.reason)})` : ''}</li>`).join('')}</ul>` : '',
    bills.length ? `<table style="border-collapse:collapse;font-size:13px;margin-top:12px"><tr>${['Bill', 'Date', 'Series', 'Party', 'GSTIN', 'Pairs', 'Taxable', 'GST', 'Total'].map((h) => `<th style="${td};text-align:left">${h}</th>`).join('')}</tr>${bills.map((b) => `<tr><td style="${td}"><b>${esc(b.no)}</b>${b.changed ? ' <i>(changed)</i>' : ''}</td><td style="${td};white-space:nowrap">${esc(dayText(b.date))}</td><td style="${td}">${BILL_KIND_LABEL[b.kind]}</td><td style="${td}">${esc(b.party)}</td><td style="${td}">${esc(b.gstin || '-')}</td><td style="${num}">${b.pairs}</td><td style="${num}">${esc(rs(b.taxablePaise))}</td><td style="${num}">${esc(rs(b.gstPaise))}</td><td style="${num}"><b>${esc(rs(b.totalPaise))}</b></td></tr>`).join('')}</table>` : '',
    `<p>Regards,<br><b>${esc(m.shopName)}</b>${m.contact ? `<br>${esc(m.contact)}` : ''}</p>`,
  ].filter(Boolean).join('')

  return { subject, text, html }
}
