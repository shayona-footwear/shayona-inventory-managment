import { requirePageUser } from '@/lib/authz'
import { hasPermission } from '@/lib/permissions'
import { db } from '@/lib/db'
import { getShopCatalogue } from '@/lib/shop/catalogue'
import { getShopStoreExtras } from '@/lib/shop/store'
import { getShopPageState, listDiscounts, listTypeRows } from '@/lib/shop/store-admin'
import { ShopAdmin } from '@/components/master/shop/shop-admin'

export const metadata = { title: 'Master · Shop - Shayona Inventory' }

// Master → Shop (owner, 4 Dec 2026): home page editor, extra discounts (admin) and article types
// (admin, accountant). Session (cached cookie) + catalogue and store extras (cached) + page state,
// discounts and type list: 3 small queries in parallel.
export default async function MasterShopPage() {
  const me = await requirePageUser({ permission: 'articles.edit', elseTo: '/master' })
  const canEditShop = hasPermission(me.roles, 'shop.edit')
  const [catalogue, extras, pageState, discounts, typeRows] = await Promise.all([
    getShopCatalogue(),
    getShopStoreExtras(),
    canEditShop ? getShopPageState(db) : Promise.resolve(null),
    canEditShop ? listDiscounts(db) : Promise.resolve(null),
    listTypeRows(db),
  ])
  return (
    <ShopAdmin catalogue={catalogue} extras={extras} pageState={pageState} discounts={discounts} typeRows={typeRows}
      canEditShop={canEditShop} canEditTypes />
  )
}
