import { redirect } from 'next/navigation'
import { getShopSession } from '@/lib/shop/auth'
import { getShopCatalogue } from '@/lib/shop/catalogue'
import { getShopStoreExtras } from '@/lib/shop/store'
import { Storefront } from '@/components/shop/store/storefront'

export const metadata = { title: 'Shayona order app' }
export const dynamic = 'force-dynamic' // signed-in retailer from the cookie

// Session from the signed cookie (no query); catalogue and store extras (types, extra discounts, home
// page) from the cache, in parallel (no query most of the time; 3 + 3 small ones when it was cleared).
export default async function ShopPage() {
  const s = await getShopSession()
  if (!s) redirect('/shop/sign-in')
  const [catalogue, extras] = await Promise.all([getShopCatalogue(), getShopStoreExtras()])
  return <Storefront catalogue={catalogue} extras={extras} retailerId={s.retailerId} retailerName={s.name} />
}
