import { NextResponse } from 'next/server'
import { AuthError, getSessionUser } from '@/lib/authz'
import { hasPermission } from '@/lib/permissions'
import { db, withDbRetry } from '@/lib/db'
import { checkRange } from '@/lib/reports/periods'
import { cleanFilters, salesReport, salesRetailers, OTHER_DIVISION, WHO_FIXED } from '@/lib/reports/sales'
import { buildSalesWorkbook } from '@/lib/reports/sales-excel'

// GET /api/reports?view=sales&from=2026-11-01&to=2026-11-27&pfrom=2026-10-01&pto=2026-10-27&who=&division=
//     /api/reports?view=sales-retailers&…   every retailer who bought (Show all)
//     /api/reports?view=sales-xlsx&…        the same as an Excel file (2 queries in parallel)
// Reports → Sales reads (docs/architecture/reports.md): one query each, never cached (bills change).
// A GET route so the browser can run reads side by side (server actions run one at a time).
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams
  const view = p.get('view')
  try {
    const u = await getSessionUser()
    if (!u) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!hasPermission(u.roles, 'reports.sales')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const range = checkRange({ from: p.get('from') ?? '', to: p.get('to') ?? '', prevFrom: p.get('pfrom') ?? '', prevTo: p.get('pto') ?? '' })
    const filters = cleanFilters({ who: p.get('who'), division: p.get('division') })

    if (view === 'sales') {
      const data = await withDbRetry(() => salesReport(db, range, filters))
      return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } })
    }
    if (view === 'sales-retailers') {
      const data = await withDbRetry(() => salesRetailers(db, range, filters))
      return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } })
    }
    if (view === 'sales-xlsx') {
      const [rep, all] = await Promise.all([withDbRetry(() => salesReport(db, range, filters)), withDbRetry(() => salesRetailers(db, range, filters))])
      const whoName = filters.who.startsWith('u:') ? (rep.who.find((w) => w.who === filters.who)?.name ?? 'one salesman') : WHO_FIXED[filters.who as keyof typeof WHO_FIXED] ?? ''
      const filterText = [whoName && `Who: ${whoName}`, filters.division && `Division: ${filters.division === OTHER_DIVISION ? 'Other' : filters.division}`].filter(Boolean).join(' · ')
      const buf = await buildSalesWorkbook(rep, all, range, filterText).xlsx.writeBuffer()
      return new NextResponse(new Uint8Array(buf as ArrayBuffer), {
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="sales ${range.from} to ${range.to}.xlsx"`, // header values must be plain ASCII
          'Cache-Control': 'no-store',
        },
      })
    }
    return NextResponse.json({ error: 'Unknown view' }, { status: 400 })
  } catch (err) {
    if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.code === 'UNAUTHENTICATED' ? 401 : 403 })
    const msg = err instanceof Error ? err.message : ''
    if (/Choose the dates|is after|at most two years/.test(msg)) return NextResponse.json({ error: msg }, { status: 400 })
    console.error('[/api/reports]', view, err)
    return NextResponse.json({ error: 'Could not load' }, { status: 500 })
  }
}
