// Stocktake report as an Excel workbook: people, pairs by hour per person, and every entry of the day.
// Server only.

import ExcelJS from 'exceljs'
import type { ReportRow, StocktakeReport } from './stocktake-report'
import { hourText, istTime } from './stocktake-report-format'

const KIND: Record<ReportRow['kind'], string> = { box: 'Box', manual: 'By hand', carton: 'Sealed carton' }

export function buildStocktakeWorkbook(rep: StocktakeReport, rows: ReportRow[]): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook()

  const ps = wb.addWorksheet('People', { views: [{ state: 'frozen', ySplit: 2 }] })
  ps.addRow([`Stocktake · ${rep.day} (IST) · undone scans are not in the totals`]).font = { bold: true }
  ps.addRow(['Person', 'Pairs', 'Boxes', 'By hand pairs', 'Sealed cartons', 'Carton pairs', 'Not in master pairs', 'Undone', 'First scan', 'Last scan', 'Busy hours', 'Pairs per busy hour', 'Longest break (min)']).font = { bold: true }
  for (const p of rep.people) {
    ps.addRow([p.name, p.pairs, p.boxes, p.manualPairs, p.cartons, p.cartonPairs, p.missingPairs, p.undone,
      p.first ? istTime(p.first) : '', p.last ? istTime(p.last) : '', p.busyHours, p.busyHours ? Math.round(p.pairs / p.busyHours) : 0, p.longestGapMin ?? ''])
  }
  const sum = (f: (p: StocktakeReport['people'][number]) => number) => rep.people.reduce((t, p) => t + f(p), 0)
  ps.addRow(['Total', sum((p) => p.pairs), sum((p) => p.boxes), sum((p) => p.manualPairs), sum((p) => p.cartons), sum((p) => p.cartonPairs), sum((p) => p.missingPairs), sum((p) => p.undone)]).font = { bold: true }
  ps.getColumn(1).width = 24

  const hours = [...new Set(rep.hours.map((h) => h.hour))].sort((a, b) => a - b)
  const hs = wb.addWorksheet('By hour', { views: [{ state: 'frozen', xSplit: 1, ySplit: 1 }] })
  hs.addRow(['Pairs', ...hours.map(hourText), 'Total']).font = { bold: true }
  for (const p of rep.people) {
    const cells = hours.map((h) => rep.hours.find((x) => x.who === p.who && x.hour === h)?.pairs ?? 0)
    hs.addRow([p.name, ...cells.map((v) => v || null), p.pairs])
  }
  hs.addRow(['All', ...hours.map((h) => rep.hours.filter((x) => x.hour === h).reduce((t, x) => t + x.pairs, 0)), sum((p) => p.pairs)]).font = { bold: true }
  hs.getColumn(1).width = 24

  const es = wb.addWorksheet('Scans', { views: [{ state: 'frozen', ySplit: 1 }] })
  es.columns = [
    { header: 'Time', key: 'time', width: 10 }, { header: 'Person', key: 'name', width: 22 }, { header: 'Type', key: 'kind', width: 14 },
    { header: 'Article', key: 'article', width: 14 }, { header: 'Colour', key: 'colour', width: 10 }, { header: 'Size', key: 'size', width: 8 },
    { header: 'Pairs', key: 'pairs', width: 7 }, { header: 'Area', key: 'area', width: 14 }, { header: 'Note', key: 'note', width: 22 },
  ]
  es.getRow(1).font = { bold: true }
  for (const r of rows) {
    es.addRow({
      time: istTime(r.at), name: r.name, kind: KIND[r.kind], article: r.article, colour: r.colour, size: r.size,
      pairs: r.status === 'voided' ? 0 : r.pairs, area: r.area,
      note: r.status === 'voided' ? 'Undone (not counted)' : r.missing ? 'Not in master yet' : '',
    })
  }
  if (rows.length >= 20000) es.addRow({ time: '', name: 'Only the first 20,000 entries are listed.' })
  return wb
}
