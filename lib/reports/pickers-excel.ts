// Reports → Pickers as an Excel workbook: one row per picker (pay to hand out) and every bill behind
// it, so the pay can be checked bill by bill. Server only.

import ExcelJS from 'exceljs'
import { rangeText, type DateRange } from './periods'
import type { PickerReport } from './pickers'
import { divisionLabel } from './sales-labels'
import { rateText } from './picker-rate'

const MONEY = '#,##,##0.00'

export function buildPickersWorkbook(rep: PickerReport, r: DateRange): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Pickers', { views: [{ state: 'frozen', ySplit: 3 }] })
  ws.addRow([`Pickers · ${rangeText(r.from, r.to)} · pay = billed pairs × rate on the bill date`]).font = { bold: true }
  ws.addRow([`Rates: ${rep.rates.map((s) => `${rateText(s.paise)} a pair from ${s.from}`).join('; ')}`])
  const head = ['Picker', 'Bills', 'Pairs', 'Sets', ...rep.divisions.map((d) => `${divisionLabel(d)} pairs`), 'Pay ₹']
  ws.addRow(head).font = { bold: true }
  for (const x of rep.rows) ws.addRow([x.name, x.bills, x.pairs, x.sets, ...rep.divisions.map((d) => x.divisions[d] ?? 0), x.pickerId === 'none' ? null : x.payPaise / 100])
  ws.addRow(['Total', rep.totals.bills, rep.totals.pairs, rep.totals.sets, ...rep.divisions.map((d) => rep.rows.reduce((t, x) => t + (x.divisions[d] ?? 0), 0)), rep.totals.payPaise / 100]).font = { bold: true }
  ws.getColumn(1).width = 26
  ws.getColumn(head.length).numFmt = MONEY
  ws.getColumn(head.length).width = 14

  const bs = wb.addWorksheet('Bills', { views: [{ state: 'frozen', ySplit: 1 }] })
  bs.columns = [
    { header: 'Picker', key: 'picker', width: 22 }, { header: 'Bill date', key: 'date', width: 12 }, { header: 'Bill', key: 'bill', width: 10 },
    { header: 'Order', key: 'order', width: 12 }, { header: 'Party', key: 'party', width: 28 }, { header: 'Direct bill', key: 'direct', width: 10 },
    { header: 'Shared with', key: 'with', width: 22 }, { header: 'Pairs', key: 'pairs', width: 8 }, { header: 'Sets', key: 'sets', width: 8 },
    { header: 'Rate ₹', key: 'rate', width: 9, style: { numFmt: MONEY } }, { header: 'Pay ₹', key: 'pay', width: 12, style: { numFmt: MONEY } },
  ]
  bs.getRow(1).font = { bold: true }
  for (const b of [...(rep.bills ?? [])].sort((a, c) => a.picker.localeCompare(c.picker) || a.billDate.localeCompare(c.billDate) || a.billId - c.billId)) {
    bs.addRow({ picker: b.picker, date: b.billDate, bill: b.billNo, order: b.orderNumber, party: b.party, direct: b.direct ? 'yes' : '', with: (b.with ?? []).join(', '), pairs: b.pairs, sets: b.sets, rate: b.ratePaise / 100, pay: b.payPaise / 100 })
  }
  return wb
}
