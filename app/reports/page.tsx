import { requirePageUser } from '@/lib/authz'
import { hasPermission } from '@/lib/permissions'
import { db, withDbRetry } from '@/lib/db'
import { istToday, periodRange } from '@/lib/reports/periods'
import { salesReport, filterChoices } from '@/lib/reports/sales'
import { pickerReport } from '@/lib/reports/pickers'
import { DIVISIONS } from '@/lib/catalog/assortments'
import { ReportsPage } from '@/components/reports/reports-page'

export const metadata = {
  title: 'Reports - Shayona Inventory',
  description: 'Sales and picker pay for any period',
}

// First paint loads only the first tab the user may see: Sales = 2 queries in parallel (report with
// its comparison; salesman and region lists for the filters); Pickers (supervisor) = 1 query. The other tab loads when opened.
export default async function Reports() {
  const u = await requirePageUser({ permission: 'reports.view' })
  const canSales = hasPermission(u.roles, 'reports.sales')
  const canPickers = hasPermission(u.roles, 'reports.pickers')
  const today = istToday()
  const month = periodRange('month', today)
  const [initial, choices, pickers] = await Promise.all([
    canSales ? withDbRetry(() => salesReport(db, month)) : null,
    canSales ? withDbRetry(() => filterChoices(db)) : null,
    !canSales && canPickers ? withDbRetry(() => pickerReport(db, month)) : null,
  ])
  return (
    <ReportsPage
      today={today}
      sales={canSales && initial ? { initial, initialRange: month, salesmen: choices?.salesmen ?? [], regions: choices?.regions ?? [], divisions: [...DIVISIONS] } : null}
      pickers={canPickers ? { initial: pickers } : null}
      canEditRate={hasPermission(u.roles, 'reports.pickers.rate')}
    />
  )
}
