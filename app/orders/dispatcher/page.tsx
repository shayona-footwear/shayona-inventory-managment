import { requirePageUser } from '@/lib/authz'
import { loadDispatchQueue } from '@/lib/delivery/queue'
import { DispatcherDashboard } from './dispatcher-dashboard'

export const metadata = { title: 'Dispatcher — Orders & Billing | Shayona' }

export default async function DispatcherPage() {
  const me = await requirePageUser({ anyRole: ['dispatcher', 'admin'], elseTo: '/orders' })
  // 2 queries in parallel: the bills with their shop, and the delivery partners (lib/delivery/queue.ts).
  const { dispatchOrders, drivers } = await loadDispatchQueue()
  return <DispatcherDashboard orders={dispatchOrders} drivers={drivers} currentDispatcherId={me.id} />
}
