// Reports → Old ERP check as an Excel workbook. Server only.

import ExcelJS from 'exceljs'
import { dmy, type CheckResult, type Match } from './compare'

const MONEY = '#,##,##0;[Red]-#,##,##0'
const rupees = (paise: number | null) => (paise == null ? null : Math.round(paise) / 100)
const nos = (m: Match, side: 'prod' | 'old') => m[side].map((b) => b.no).join(' + ')
const dates = (m: Match, side: 'prod' | 'old') => m[side].map((b) => dmy(b.date)).join(' + ')
const totalOf = (m: Match, side: 'prod' | 'old') => (m[side].some((b) => b.totalPaise == null) ? null : rupees(m[side].reduce((s, b) => s + (b.totalPaise ?? 0), 0)))

function sheet(wb: ExcelJS.Workbook, name: string, cols: Array<[string, number, 'money'?]>, rows: unknown[][]) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] })
  ws.columns = cols.map(([header, width, kind]) => ({ header, width, style: { alignment: { vertical: 'top', wrapText: true }, ...(kind === 'money' ? { numFmt: MONEY } : {}) } }))
  ws.getRow(1).font = { bold: true }
  ws.addRows(rows)
  if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } }
  return ws
}

export function buildOldErpWorkbook(r: CheckResult): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook()
  const roundoff = r.same.filter((m) => m.status === 'roundoff')
  sheet(wb, 'Summary', [['What', 70], ['Bills', 10]], [
    [`Production bills checked (${dmy(r.period.from)} – ${dmy(r.period.to)})`, r.checked],
    ['Enter in the old software (not there)', r.enter.length],
    ['Correct in the old software', r.correct.length],
    ['Party or date differs, amounts right', r.partyDate.length],
    ['Same (exact)', r.same.length - roundoff.length],
    ['Same, ₹1 round off only', roundoff.length],
    ['Old bills with no production bill', r.oldOnly.length],
    ['Returns in the old software', r.returns.length],
    [''],
    ...r.warnings.map((w) => [w]),
  ])
  sheet(wb, 'Enter', [['Bill', 9], ['Date', 11], ['Party', 34], ['Code', 9], ['GST', 12], ['Article', 14], ['MRP', 10], ['Disc %', 8], ['Rate', 8], ['Pairs', 7], ['Amount', 11, 'money'], ['Bill total', 12, 'money'], ['Note', 40]],
    r.enter.flatMap((e) => e.lines.map((l, i) => [e.bill.billNo, dmy(e.bill.billDate), e.bill.party + (e.bill.walkIn ? ' (walk-in)' : ''), e.bill.partyCode,
      e.bill.taxType === 'inter_state' ? 'IGST' : e.bill.taxType === 'intra_state' ? 'CGST + SGST' : 'No GST', l.art, l.mrp, l.disc, l.rate, l.qty, l.rate * l.qty,
      i === 0 ? rupees(e.bill.totalPaise) : null, i === 0 ? e.note : ''])))
  sheet(wb, 'Correct', [['Prod bill', 9], ['Prod date', 11], ['Old bill', 12], ['Old date', 11], ['Party', 34], ['Production ₹', 12, 'money'], ['Old ₹', 12, 'money'], ['Step', 90], ['Effect ₹ (old − prod)', 14, 'money']],
    r.correct.flatMap((m) => [...m.steps.map((s) => s.text), ...m.notes].map((t, i) => {
      const s = m.steps[i]
      return [nos(m, 'prod'), dates(m, 'prod'), nos(m, 'old'), dates(m, 'old'), m.prod[0].party, i === 0 ? totalOf(m, 'prod') : null, i === 0 ? totalOf(m, 'old') : null, t, s?.effectPaise ? rupees(s.effectPaise) : null]
    })))
  sheet(wb, 'Party or date', [['Prod bill', 9], ['Prod date', 11], ['Old bill', 12], ['Old date', 11], ['Party', 34], ['Production ₹', 12, 'money'], ['Old ₹', 12, 'money'], ['What', 90]],
    r.partyDate.map((m) => [nos(m, 'prod'), dates(m, 'prod'), nos(m, 'old'), dates(m, 'old'), m.prod[0].party, totalOf(m, 'prod'), totalOf(m, 'old'), m.notes.join(' ')]))
  sheet(wb, 'Same', [['Prod bill', 9], ['Prod date', 11], ['Old bill', 12], ['Old date', 11], ['Party', 34], ['Production ₹', 12, 'money'], ['Old ₹', 12, 'money'], ['Round off', 10, 'money']],
    r.same.map((m) => [nos(m, 'prod'), dates(m, 'prod'), nos(m, 'old'), dates(m, 'old'), m.prod[0].party, totalOf(m, 'prod'), totalOf(m, 'old'), rupees(m.diffPaise)]))
  sheet(wb, 'Old only', [['Old bill', 10], ['Date', 11], ['Code', 9], ['Party', 38], ['Pairs', 7], ['Amount ₹', 12, 'money'], ['Items (rate × pairs)', 90]],
    r.oldOnly.map((o) => [o.ref.no, dmy(o.ref.date), o.ref.code, o.ref.party, o.ref.pairs, rupees(o.ref.totalPaise), o.items]))
  sheet(wb, 'Old returns', [['Return no', 10], ['Date', 11], ['Code', 9], ['Party', 38], ['Pairs', 7], ['Amount ₹', 12, 'money'], ['Items', 90]],
    r.returns.map((x) => [x.no, dmy(x.date), x.code, x.party, x.pairs, rupees(x.amountPaise), x.items]))
  return wb
}
