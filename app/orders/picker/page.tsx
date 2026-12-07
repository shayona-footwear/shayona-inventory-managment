import { requirePageUser } from '@/lib/authz'
import { getPickerQueue } from '@/app/actions/orders'
import { PickerDashboard } from './picker-dashboard'

export const metadata = { title: 'Picker — Orders & Billing | Shayona' }

export default async function PickerPage() {
  let currentPickerId = ''
  // Admins only: the Picker tab is off for pickers (owner, 7 Dec 2026); they land on Home.
  const me = await requirePageUser({ anyRole: ['admin'], elseTo: '/home' })
  currentPickerId = me.id

  const queue = await getPickerQueue()
  return <PickerDashboard queue={queue} currentPickerId={currentPickerId} />
}
