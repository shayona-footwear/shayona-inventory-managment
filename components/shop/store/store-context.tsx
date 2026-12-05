'use client'

// What the shop sections (banner, tiles, article rows …) need from the store: the products, the
// menu values, and how to open a list or an article. The page editor (Master → Shop) gives the same
// sections a preview store, so what staff see while editing is what retailers get.

import { createContext, useContext } from 'react'
import type { ShopFilter, ShopProduct, facets } from '@/lib/shop/store-model'

export interface StoreApi {
  products: ShopProduct[]
  facets: ReturnType<typeof facets>
  /** Open the list for a filter (title shown above it). */
  browse: (filter: ShopFilter, title?: string) => void
  openProduct: (key: string) => void
  /** Pairs in the cart per product key (for the "in cart" badge). */
  inCart: Record<string, number>
  /** True inside the page editor: links show where they go but do not leave the page. */
  preview?: boolean
}

const StoreCtx = createContext<StoreApi | null>(null)
export const StoreProvider = StoreCtx.Provider

export function useStore(): StoreApi {
  const v = useContext(StoreCtx)
  if (!v) throw new Error('Shop sections need a store.')
  return v
}
