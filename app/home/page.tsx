import { requirePageUser } from '@/lib/authz'
import { HomeMenuPage } from '@/components/home-menu-page'
import { db, withDbRetry } from '@/lib/db'
import { istToday, periodRange } from '@/lib/reports/periods'
import { myWork, type MyWork } from '@/lib/reports/pickers'
import type { AppRole } from '@/app/actions/users'

export const metadata = {
  title: 'Home - Shayona Inventory',
  description: 'Select a module to manage your warehouse inventory',
}

export default async function Home() {
  let role: AppRole = 'user'
  const u = await requirePageUser()
  role = (u.roles.join(',') || 'user') as AppRole

  // A picker's own pairs and pay today and this month (owner, 7 Dec 2026): 1 query, pickers only.
  // A failed load shows the card with Refresh instead of breaking Home.
  let work: MyWork | null = null
  if (u.roles.includes('picker')) {
    const today = istToday()
    work = await withDbRetry(() => myWork(db, u.id, today, periodRange('month', today).from)).catch((err) => {
      console.error('[home] my work', err)
      return null
    })
  }

  return <HomeMenuPage role={role} work={work} />
}
