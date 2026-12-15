// Readers for the two reports the old billing software exports (Reports → Old ERP check). Client-safe,
// no I/O: they take the printed lines (pdf-lines.ts) and return plain data.
//
//  Sales register — "Sales:- Bill Party+Deliverywise @Cost Rate Detail" (REPO3.TXT): every bill line
//    with party, bill no., date, item, pairs and RATE per pair. This is what the check needs most.
//  Ledger — "LEDGER ACCOUNT" (REPO2.TXT): every account. Gives the party CODE of each bill, the bill
//    total, and from the general-ledger accounts the taxable amount and GST; also returns (SLR).
//
// Both print dates as dd/mm/yy and repeat the date as '' when it is the same as the line above.

export type OldFileKind = 'register' | 'ledger'

export interface OldPeriod { from: string; to: string }

export interface RegisterLine { item: string; qty: number; rate: number }
export interface RegisterBill { no: string; date: string; party: string; lines: RegisterLine[] }

export interface LedgerDoc {
  kind: 'sale' | 'return'
  no: string
  date: string
  code: string
  party: string
  /** Rupees: a sale is a debit to the party, a return a credit. */
  amount: number
  items: Array<{ item: string; qty: number }>
}
export interface LedgerTax { taxable: number; cgst: number; sgst: number; igst: number }
export interface Ledger {
  period: OldPeriod | null
  parties: Array<{ code: string; name: string }>
  docs: LedgerDoc[]
  /** Sale bill no. → amounts from the sales and GST accounts (rupees). */
  tax: Record<string, LedgerTax>
}
export interface Register { period: OldPeriod | null; bills: RegisterBill[] }

/** dd/mm/yy → yyyy-mm-dd. */
export const isoDate = (d: string) => { const [dd, mm, yy] = d.split('/'); return `20${yy}-${mm}-${dd}` }

export function fileKind(lines: string[]): OldFileKind | null {
  const head = lines.slice(0, 40).join('\n')
  if (/Sales:-\s*Bill/i.test(head)) return 'register'
  if (/LEDGER ACCOUNT/i.test(head)) return 'ledger'
  return null
}

export function periodOf(lines: string[]): OldPeriod | null {
  for (const l of lines.slice(0, 40)) {
    const m = l.match(/Period:\s*(\d\d\/\d\d\/\d\d)\s+To\s+(\d\d\/\d\d\/\d\d)/i)
    if (m) return { from: isoDate(m[1]), to: isoDate(m[2]) }
  }
  return null
}

const num = (s: string) => { const v = parseFloat(String(s).replace(/,/g, '').trim()); return Number.isFinite(v) ? v : 0 }

/** "| 1| 5757|20/11/26|SALE RETAIL (|pul205 |BOX | | 9.000| 217.030| 1953.29|" */
const REGISTER_ROW = /^\|\s*\d+\|\s*(\d+)\|(\d\d\/\d\d\/\d\d)\|[^|]*\|([^|]*)\|[^|]*\|[^|]*\|\s*([\d.,]+)\|\s*([\d.,]+)\|\s*([\d.,]+)\|/

export function parseRegister(lines: string[]): Register {
  const bills = new Map<string, RegisterBill>()
  let party = ''
  for (const raw of lines) {
    const l = raw.trim()
    const p = l.match(/^Party\s*:\s*(.*)$/)
    if (p) { party = p[1].trim(); continue }
    const m = l.match(REGISTER_ROW)
    if (!m) continue
    const no = m[1]
    const b = bills.get(no) ?? { no, date: isoDate(m[2]), party, lines: [] }
    b.lines.push({ item: m[3].trim(), qty: num(m[4]), rate: num(m[5]) })
    bills.set(no, b)
  }
  return { period: periodOf(lines), bills: [...bills.values()] }
}

// The general-ledger accounts whose lines carry a bill's taxable amount and GST.
const TAX_ACCOUNTS: Record<string, keyof LedgerTax> = { '011011': 'taxable', '01S002': 'taxable', '78C001': 'cgst', '78S001': 'sgst', '78I001': 'igst' }
const ACCOUNT = /<<\*\*\s*([0-9A-Z]+)\s*\*\*>>\s*Name:-(.*)$/
/** "30/11/26 |SAL02 | 5904|SALE RETAIL (GST) | 18062.00| | 51911.00|D" (date may be ''). */
const LEDGER_ROW = /^(\d\d\/\d\d\/\d\d|'')\s*\|\s*([A-Z0-9 ]+?)\s*\|\s*(\d*)\|([^|]*)\|([^|]*)\|([^|]*)\|/
/** "| | |sm905 1550 2.00|" — an item of the document above. */
const LEDGER_ITEM = /^\|\s*\|\s*\|(.*?)\s+(\d+\.\d\d)\s*\|/

export function parseLedger(lines: string[]): Ledger {
  const parties: Ledger['parties'] = []
  const docs: LedgerDoc[] = []
  const tax: Record<string, LedgerTax> = {}
  let code = '', name = '', taxAcc: keyof LedgerTax | null = null, lastDate = '', cur: LedgerDoc | null = null
  for (const raw of lines) {
    const l = raw.trim()
    const a = l.match(ACCOUNT)
    if (a) { code = a[1]; name = a[2].trim(); parties.push({ code, name }); taxAcc = TAX_ACCOUNTS[code] ?? null; lastDate = ''; cur = null; continue }
    if (/CLOSING BALANCE/i.test(l)) { cur = null; continue }
    const m = l.match(LEDGER_ROW)
    if (m) {
      const date = m[1] === "''" ? lastDate : isoDate(m[1])
      lastDate = date
      cur = null
      const ref = m[2].replace(/\s+/g, ''), no = m[3], text = m[4].trim(), debit = num(m[5]), credit = num(m[6])
      const isSale = /^SAL/.test(ref), isReturn = /^SLR/.test(ref)
      if (!no || (!isSale && !isReturn)) continue
      if (taxAcc && isSale) {
        const t = (tax[no] ??= { taxable: 0, cgst: 0, sgst: 0, igst: 0 })
        t[taxAcc] += credit - debit
        continue
      }
      // A party account: its sale and return lines say "SALE RETAIL …" / "SALE BILL …". (The sales
      // account lists the same bills with the party's name, so those are not read as documents.)
      if (/^SALE (RETAIL|BILL)/i.test(text)) {
        cur = { kind: isSale ? 'sale' : 'return', no, date, code, party: name, amount: isSale ? debit : credit, items: [] }
        docs.push(cur)
      }
      continue
    }
    const it = l.match(LEDGER_ITEM)
    if (it && cur) cur.items.push({ item: it[1].trim(), qty: num(it[2]) })
  }
  return { period: periodOf(lines), parties, docs, tax }
}
