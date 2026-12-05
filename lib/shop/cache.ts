import { revalidateTag } from 'next/cache'

/**
 * The retailer shop catalogue (article colours with photos + latest MRP) is reference data, so it
 * is cached (AGENTS.md: cache reference data with clear invalidation). Anything that changes what
 * the shop shows — photos, article master edits, a new MRP — calls this.
 */
export const SHOP_CATALOGUE_TAG = 'shop-catalogue'

/** Store extras (owner, 4 Dec 2026): article types, extra discounts and the published home page. */
export const SHOP_STORE_TAG = 'shop-store'

export function revalidateShopCatalogue(): void {
  try {
    revalidateTag(SHOP_CATALOGUE_TAG, 'max')
  } catch {
    // Outside a request (scripts, tests): nothing is cached there.
  }
}

/**
 * Store extras changed (a discount, a type, the published page): the next shop visit reads them
 * fresh instead of showing the old copy once (a discount must not show after it is removed).
 */
export function refreshShopStoreNow(): void {
  try {
    revalidateTag(SHOP_STORE_TAG, { expire: 0 })
  } catch {
    // Outside a request (scripts, tests).
  }
}
