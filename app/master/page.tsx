import { requirePageUser } from '@/lib/authz'
import { getAllUsers } from '@/app/actions/users'
import { MasterDashboard } from './master-dashboard'
import { getVendors } from '@/app/actions/vendors'
import { getArticles, getCatalogReviewItems, getMissingArticles } from '@/app/actions/articles'
import { getSets } from '@/app/actions/sets'
import { getSuppliers } from '@/app/actions/suppliers'
import { getAssortments } from '@/app/actions/assortments'
import { getDeliveryPartners } from '@/app/actions/delivery'

export const metadata = {
  title: 'Master - Shayona Inventory',
  description: 'User management, role assignment & master data',
}

export default async function MasterPage() {
  let currentUserId = ''
  let isAccountant = false
  const me = await requirePageUser({ anyRole: ['admin', 'accountant'] })
  currentUserId = me.id
  isAccountant = !me.roles.includes('admin') && me.roles.includes('accountant')

  // The two big lists (articles ~1.1 MB, retailers ~0.35 MB of the 1.5 MB) start now but do not hold the page
  // back: Master shows at once and they stream into the same response (audit PERF-03, 15 Dec 2026).
  const vendors = getVendors()
  const articles = getArticles()
  const [allUsers, sets, missingArticles, suppliers, catalogReviewItems, assortments, deliveryPartners] = await Promise.all([
    getAllUsers(),
    getSets(),
    getMissingArticles(),
    getSuppliers(),
    getCatalogReviewItems(),
    getAssortments(),
    getDeliveryPartners(),
  ])

  return (
    <MasterDashboard
      users={allUsers}
      currentUserId={currentUserId}
      vendors={vendors}
      articles={articles}
      missingArticles={missingArticles}
      catalogReviewItems={catalogReviewItems}
      sets={sets}
      suppliers={suppliers}
      assortments={assortments}
      deliveryPartners={deliveryPartners}
      isAccountant={isAccountant}
    />
  )
}
