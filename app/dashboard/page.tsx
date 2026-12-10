import { redirect } from 'next/navigation'
import { getSessionUser } from '@/lib/authz'
import { hasPermission } from '@/lib/permissions'
import { istToday } from '@/lib/reports/periods'
import { StocktakeReportPage } from '@/components/stocktake-report/stocktake-report-page'

export const metadata = {
  title: 'Stocktake report - Shayona Inventory',
  description: 'Godown stocktake: who counted what, hour by hour',
}

// Stocktake → More → Reports. The address stays /dashboard: the offline page cache (public/sw.js) keeps it.
export default async function Dashboard() {
  // Signed in is not enough: the account needs a role that allows this page.
  const u = await getSessionUser()
  if (!u) redirect('/sign-in')
  if (!hasPermission(u.roles, 'inventory.view')) redirect('/home')

  return <StocktakeReportPage today={istToday()} canSeeAll={hasPermission(u.roles, 'stocktake.report.all')} />
}
