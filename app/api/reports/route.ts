import { NextResponse } from 'next/server'
import { AuthError, getSessionUser } from '@/lib/authz'
import { hasPermission, type Permission } from '@/lib/permissions'
import { db, withDbRetry } from '@/lib/db'
import { checkRange, istToday, periodRange } from '@/lib/reports/periods'
import { cleanFilters, salesReport, salesRetailers, NOT_SET, OTHER_DIVISION, WHO_FIXED } from '@/lib/reports/sales'
import { buildSalesWorkbook } from '@/lib/reports/sales-excel'
import { myWork, pickerReport } from '@/lib/reports/pickers'
import { buildPickersWorkbook } from '@/lib/reports/pickers-excel'

// GET /api/reports?view=sales&from=2026-11-01&to=2026-11-27&pfrom=2026-10-01&pto=2026-10-27&who=&division=
//     /api/reports?view=sales-retailers&…   every retailer who bought (Show all)
//     /api/reports?view=sales-xlsx&…        the same as an Excel file (2 queries in parallel)
//     /api/reports?view=pickers&from=&to=&picker=   pickers' pairs and pay (picker = one picker's bills too)
//     /api/reports?view=pickers-xlsx&from=&to=      every picker and every bill as an Excel file
//     /api/reports?view=my-work                      a picker's own week and month (picker role only)
// Reports reads (docs/architecture/reports.md): one query each, never cached (bills change).
// A GET route so the browser can run reads side by side (server actions run one at a time).

const NEEDS: Record<string, Permission> = {
  sales: 'reports.sales', 'sales-retailers': 'reports.sales', 'sales-xlsx': 'reports.sales',
  pickers: 'reports.pickers', 'pickers-xlsx': 'reports.pickers',
}
const json = (data: unknown) => NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } })
const xlsx = (buf: ArrayBuffer, name: string) => new NextResponse(new Uint8Array(buf), {
  headers: {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${name}"`, // header values must be plain ASCII
    'Cache-Control': 'no-store',
  },
})

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams
  const view = p.get('view') ?? ''
  try {
    const u = await getSessionUser()
    if (!u) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    if (view === 'my-work') {
      if (!u.roles.includes('picker')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      const today = istToday()
      const week = periodRange('week', today), month = periodRange('month', today)
      return json(await withDbRetry(() => myWork(db, u.id, today, week.from, month.from)))
    }

    const need = NEEDS[view]
    if (!need) return NextResponse.json({ error: 'Unknown view' }, { status: 400 })
    if (!hasPermission(u.roles, need)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    if (view === 'pickers' || view === 'pickers-xlsx') {
      const r = checkRange({ from: p.get('from') ?? '', to: p.get('to') ?? '', prevFrom: p.get('from') ?? '', prevTo: p.get('to') ?? '' })
      if (view === 'pickers') return json(await withDbRetry(() => pickerReport(db, r, p.get('picker') ?? '')))
      const all = await withDbRetry(() => pickerReport(db, r, '', { allBills: true }))
      return xlsx(await buildPickersWorkbook(all, r).xlsx.writeBuffer() as ArrayBuffer, `pickers ${r.from} to ${r.to}.xlsx`)
    }

    const range = checkRange({ from: p.get('from') ?? '', to: p.get('to') ?? '', prevFrom: p.get('pfrom') ?? '', prevTo: p.get('pto') ?? '' })
    const filters = cleanFilters({ who: p.get('who'), division: p.get('division'), day: p.get('day'), region: p.get('region') })
    if (view === 'sales') return json(await withDbRetry(() => salesReport(db, range, filters)))
    if (view === 'sales-retailers') return json(await withDbRetry(() => salesRetailers(db, range, filters)))
    // sales-xlsx
    const [rep, all] = await Promise.all([withDbRetry(() => salesReport(db, range, filters)), withDbRetry(() => salesRetailers(db, range, filters))])
    const whoName = filters.who.startsWith('u:') ? (rep.who.find((w) => w.who === filters.who)?.name ?? 'one salesman') : WHO_FIXED[filters.who as keyof typeof WHO_FIXED] ?? ''
    const notSet = (v: string) => (v === NOT_SET ? 'not set' : v)
    const filterText = [whoName && `Who: ${whoName}`, filters.division && `Division: ${filters.division === OTHER_DIVISION ? 'Other' : filters.division}`,
      filters.day && `Day: ${notSet(filters.day)}`, filters.region && `Region: ${notSet(filters.region)}`].filter(Boolean).join(' · ')
    return xlsx(await buildSalesWorkbook(rep, all, range, filterText).xlsx.writeBuffer() as ArrayBuffer, `sales ${range.from} to ${range.to}.xlsx`)
  } catch (err) {
    if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.code === 'UNAUTHENTICATED' ? 401 : 403 })
    const msg = err instanceof Error ? err.message : ''
    if (/Choose the dates|is after|at most two years/.test(msg)) return NextResponse.json({ error: msg }, { status: 400 })
    console.error('[/api/reports]', view, err)
    return NextResponse.json({ error: 'Could not load' }, { status: 500 })
  }
}
