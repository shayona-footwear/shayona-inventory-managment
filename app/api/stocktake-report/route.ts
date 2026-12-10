import { NextResponse } from 'next/server'
import { AuthError, getSessionUser } from '@/lib/authz'
import { hasPermission } from '@/lib/permissions'
import { db, withDbRetry } from '@/lib/db'
import { istToday } from '@/lib/reports/periods'
import { checkDay, ReportError, stocktakeReport, stocktakeReportRows } from '@/lib/inventory/stocktake-report'
import { buildStocktakeWorkbook } from '@/lib/inventory/stocktake-report-excel'

// GET /api/stocktake-report?day=2026-12-10          people, hours and the 14-day trend (1 statement)
//     /api/stocktake-report?day=2026-12-10&xlsx=1   the same + every entry of the day as Excel (2 statements in parallel)
// Admin / supervisor / accountant (stocktake.report.all) see everyone; anyone else only their own scans.
// Never cached: scans change all day.

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams
  try {
    const u = await getSessionUser()
    if (!u) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!hasPermission(u.roles, 'inventory.view')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const today = istToday()
    const day = checkDay(p.get('day') || today, today)
    const opts = { day, userId: hasPermission(u.roles, 'stocktake.report.all') ? null : u.id }

    if (p.get('xlsx') === '1') {
      const [rep, rows] = await Promise.all([withDbRetry(() => stocktakeReport(db, opts)), withDbRetry(() => stocktakeReportRows(db, opts))])
      const buf = await buildStocktakeWorkbook(rep, rows).xlsx.writeBuffer() as ArrayBuffer
      return new NextResponse(new Uint8Array(buf), {
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="stocktake ${day}.xlsx"`,
          'Cache-Control': 'no-store',
        },
      })
    }
    return NextResponse.json(await withDbRetry(() => stocktakeReport(db, opts)), { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.code === 'UNAUTHENTICATED' ? 401 : 403 })
    if (err instanceof ReportError) return NextResponse.json({ error: err.message }, { status: 400 })
    console.error('[/api/stocktake-report]', err)
    return NextResponse.json({ error: 'Could not load' }, { status: 500 })
  }
}
