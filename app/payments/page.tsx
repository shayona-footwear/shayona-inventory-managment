import { requirePageUser } from '@/lib/authz'
import { hasPermission } from '@/lib/permissions'
import { db, withDbRetry } from '@/lib/db'
import { listOutstanding, listPartyChoices } from '@/lib/payments/queries'
import { listBanks } from '@/lib/payments/slips'
import { PaymentsPage } from '@/components/payments/payments-page'

export const metadata = {
  title: 'Payments - Shayona Inventory',
  description: 'What parties owe, money received, cheques',
}

// First paint, in parallel: party list and banks, plus the outstanding page for the office (a salesman
// has no Outstanding tab). Other tabs load when opened.
export default async function Payments() {
  const u = await requirePageUser({ permission: 'payments.view' })
  const canRecord = hasPermission(u.roles, 'payments.record')
  const [outstanding, parties, banks] = await Promise.all([
    canRecord ? withDbRetry(() => listOutstanding(db)) : null,
    withDbRetry(() => listPartyChoices(db)),
    withDbRetry(() => listBanks(db, { activeOnly: true })),
  ])
  return <PaymentsPage userId={u.id} initialOutstanding={outstanding} parties={parties} banks={banks} canRecord={canRecord}
    canCollect={hasPermission(u.roles, 'payments.collect')} />
}
