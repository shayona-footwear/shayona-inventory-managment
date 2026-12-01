import { requirePageUser } from '@/lib/authz'
import { db, withDbRetry } from '@/lib/db'
import { istToday, periodRange } from '@/lib/reports/periods'
import { salesReport, salesmanChoices } from '@/lib/reports/sales'
import { DIVISIONS } from '@/lib/catalog/assortments'
import { ReportsPage } from '@/components/reports/reports-page'

export const metadata = {
  title: 'Reports - Shayona Inventory',
  description: 'Sales for any period, compared with the period before',
}

// First paint: 2 queries in parallel (this month's Sales report with its comparison, salesman list).
// Every later period / filter change is 1 query through GET /api/reports.
export default async function Reports() {
  await requirePageUser({ permission: 'reports.sales' })
  const today = istToday()
  const range = periodRange('month', today)
  const [initial, salesmen] = await Promise.all([withDbRetry(() => salesReport(db, range)), withDbRetry(() => salesmanChoices(db))])
  return <ReportsPage today={today} initial={initial} initialRange={range} salesmen={salesmen} divisions={[...DIVISIONS]} />
}
