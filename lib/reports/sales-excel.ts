// Reports → Sales as an Excel workbook (one sheet per card, plus every retailer). Server only.
// Amounts are in rupees with 2 decimals, so the totals add up in Excel exactly as on screen.

import ExcelJS from 'exceljs'
import type { PeriodRange } from './periods'
import { rangeText } from './periods'
import type { RetailerRow, SalesReport } from './sales'
import { KIND_LABEL, divisionLabel } from './sales-labels'

const rs = (paise: number) => Math.round(paise) / 100
const MONEY = '#,##,##0.00'

function sheet(wb: ExcelJS.Workbook, name: string, columns: Array<{ header: string; key: string; width?: number; money?: boolean }>, rows: Record<string, unknown>[]) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] })
  ws.columns = columns.map((c) => ({ header: c.header, key: c.key, width: c.width ?? 14, style: c.money ? { numFmt: MONEY } : {} }))
  ws.getRow(1).font = { bold: true }
  ws.addRows(rows)
  return ws
}

export function buildSalesWorkbook(rep: SalesReport, retailers: RetailerRow[], r: PeriodRange, filterText: string): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook()
  const s = sheet(wb, 'Summary', [{ header: 'What', key: 'k', width: 34 }, { header: 'This period', key: 'a', width: 18 }, { header: 'Compared with', key: 'b', width: 18 }], [
    { k: 'Period', a: rangeText(r.from, r.to), b: rangeText(r.prevFrom, r.prevTo) },
    { k: 'Filters', a: filterText || 'None' },
    { k: 'Sales (₹, with GST, as saved on bills)', a: rs(rep.cur.amt), b: rs(rep.prev.amt) },
    { k: 'Bills', a: rep.cur.bills, b: rep.prev.bills },
    { k: 'Pairs', a: rep.cur.pairs, b: rep.prev.pairs },
    { k: 'Retailers who bought', a: rep.cur.retailers, b: rep.prev.retailers },
    { k: 'Cancelled bills (not counted)', a: rep.cancelled.count },
    ...(rep.creditNotes ? [{ k: 'Credit notes (₹)', a: rs(rep.creditNotes.amt) }, { k: 'Sales after credit notes (₹)', a: rs(rep.cur.amt - rep.creditNotes.amt) }] : []),
  ])
  s.getColumn('a').numFmt = MONEY
  s.getColumn('b').numFmt = MONEY

  sheet(wb, 'By day', [{ header: 'Date', key: 'day' }, { header: 'Bills', key: 'bills' }, { header: 'Sales ₹', key: 'amt', money: true, width: 16 }],
    rep.days.map((d) => ({ day: d.day, bills: d.bills, amt: rs(d.amt) })))
  sheet(wb, 'By bill type', [{ header: 'Bill type', key: 'k', width: 26 }, { header: 'Bills', key: 'bills' }, { header: 'Sales ₹', key: 'amt', money: true, width: 16 }],
    rep.kinds.map((k) => ({ k: KIND_LABEL[k.kind] ?? k.kind, bills: k.bills, amt: rs(k.amt) })))
  sheet(wb, 'By division', [{ header: 'Division', key: 'd', width: 22 }, { header: 'Pairs', key: 'pairs' }, { header: 'Sales ₹', key: 'amt', money: true, width: 16 }],
    rep.divisions.map((d) => ({ d: divisionLabel(d.division), pairs: d.pairs, amt: rs(d.amt) })))
  const groupCols = (h: string) => [{ header: h, key: 'k', width: 24 }, { header: 'Retailers', key: 'ret' }, { header: 'Bills', key: 'bills' }, { header: 'Pairs', key: 'pairs' },
    { header: 'Sales ₹', key: 'amt', money: true, width: 16 }, { header: 'Compared with ₹', key: 'prev', money: true, width: 16 }]
  const groupRows = (rows: SalesReport['regions']) => rows.map((g) => ({ k: g.label, ret: g.retailers, bills: g.bills, pairs: g.pairs, amt: rs(g.amt), prev: rs(g.prevAmt) }))
  sheet(wb, 'By visit day', groupCols('Visit day'), groupRows(rep.visitDays))
  sheet(wb, 'By region', groupCols('Region (area)'), groupRows(rep.regions))
  sheet(wb, 'By salesman', [{ header: 'Who took the order', key: 'n', width: 26 }, { header: 'Bills', key: 'bills' }, { header: 'Pairs', key: 'pairs' },
    { header: 'Sales ₹', key: 'amt', money: true, width: 16 }, { header: 'Compared with ₹', key: 'prev', money: true, width: 16 }],
    rep.who.map((w) => ({ n: w.name, bills: w.bills, pairs: w.pairs, amt: rs(w.amt), prev: rs(w.prevAmt) })))
  sheet(wb, 'Retailers', [{ header: 'Retailer', key: 'n', width: 32 }, { header: 'Region (area)', key: 'area', width: 18 }, { header: 'City', key: 'city', width: 14 },
    { header: 'Visit day', key: 'day', width: 12 }, { header: 'Bills', key: 'bills' },
    { header: 'Pairs', key: 'pairs' }, { header: 'Sales ₹', key: 'amt', money: true, width: 16 }, { header: 'Compared with ₹', key: 'prev', money: true, width: 16 },
    { header: 'Owes now ₹', key: 'owes', money: true, width: 16 }, { header: 'Over 90 days ₹', key: 'o90', money: true, width: 16 }],
    retailers.map((x) => ({ n: x.name, area: x.area, city: x.city, day: x.day, bills: x.bills, pairs: x.pairs, amt: rs(x.amt), prev: rs(x.prevAmt), owes: rs(x.owesPaise), o90: rs(x.over90Paise) })))
  sheet(wb, 'Top articles', [{ header: 'Article', key: 'c', width: 16 }, { header: 'Division', key: 'd', width: 16 }, { header: 'Pairs', key: 'pairs' }, { header: 'Sales ₹', key: 'amt', money: true, width: 16 }],
    rep.articles.map((a) => ({ c: a.code, d: divisionLabel(a.division), pairs: a.pairs, amt: rs(a.amt) })))
  sheet(wb, 'Bought before, not now', [{ header: 'Retailer', key: 'n', width: 32 }, { header: 'Area', key: 'area', width: 18 }, { header: 'Bought before ₹', key: 'amt', money: true, width: 16 }],
    rep.lapsed.rows.map((x) => ({ n: x.name, area: x.area, amt: rs(x.prevAmt) })))
  sheet(wb, 'Cancelled bills', [{ header: 'Bill', key: 'b' }, { header: 'Date', key: 'd' }, { header: 'Party', key: 'p', width: 28 }, { header: 'Amount ₹', key: 'amt', money: true, width: 16 },
    { header: 'Reason', key: 'why', width: 36 }, { header: 'Cancelled by', key: 'by', width: 18 }],
    rep.cancelled.rows.map((c) => ({ b: c.billNo, d: c.billDate, p: c.party, amt: rs(c.amt), why: c.reason, by: c.by })))
  return wb
}
