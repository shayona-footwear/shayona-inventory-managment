// Store extras for the retailer shop (owner, 4 Dec 2026): article types, extra discounts and the
// published home page. Reference data, cached next to the shop catalogue (lib/shop/catalogue.ts):
// tags SHOP_STORE_TAG (type / discount / page saves refresh it at once) and SHOP_CATALOGUE_TAG
// (article edits); at most 30 min old otherwise. Building it: 3 small queries in parallel.
// Expired discounts are dropped in the browser by date, so a cached copy never shows one late.
// Server only.

import { unstable_cache } from 'next/cache'
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import type { Db } from '@/lib/db/types'
import { SHOP_CATALOGUE_TAG, SHOP_STORE_TAG } from './cache'
import type { ShopDiscount } from './store-model'
import { cleanShopPage, type ShopPageData } from './page-model'

export interface ShopStoreExtras {
  /** article id → type, only articles that have a type and a photo. */
  types: Record<number, string>
  discounts: ShopDiscount[]
  /** The published home page; null = the default page. */
  page: ShopPageData | null
}

export async function buildShopStoreExtras(db: Db): Promise<ShopStoreExtras> {
  const [types, discounts, page] = await Promise.all([
    db.execute<{ id: number; t: string }>(sql`
      SELECT a.id, btrim(a."productType") AS t FROM articles a
      WHERE a.active AND btrim(coalesce(a."productType", '')) <> ''
        AND EXISTS (SELECT 1 FROM article_photos p WHERE p."articleId" = a.id)`),
    db.execute<{ artName: string; color: string; pct: string; endsOn: string | null }>(sql`
      SELECT "artName", color, pct, "endsOn"::text AS "endsOn" FROM shop_discounts
      WHERE "endsOn" IS NULL OR "endsOn" >= (now() AT TIME ZONE 'Asia/Kolkata')::date`),
    db.execute<{ published: unknown }>(sql`SELECT published FROM shop_pages WHERE slug = 'home'`),
  ])
  const published = page.rows[0]?.published
  return {
    types: Object.fromEntries(types.rows.map((r) => [r.id, r.t])),
    discounts: discounts.rows.map((d) => ({ artName: d.artName, color: d.color, pct: Number(d.pct), endsOn: d.endsOn })),
    page: published ? cleanShopPage(published) : null,
  }
}

export const getShopStoreExtras = unstable_cache(() => buildShopStoreExtras(db), ['shop-store-v1'], { tags: [SHOP_STORE_TAG, SHOP_CATALOGUE_TAG], revalidate: 1800 })
