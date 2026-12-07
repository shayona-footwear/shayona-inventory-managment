'use client'

// The pages a salesman (or an admin collecting) needs with no internet — Home, Payments (Collect),
// Orders (New order) — are saved on the phone once a day while it is online (lib/offline-page.ts).
// Opened offline, the app starts on the saved Home and its buttons open the saved pages.

import { useEffect } from 'react'
import { savePageForOffline } from '@/lib/offline-page'

const PAGES = ['/home', '/payments', '/orders']

export function OfflinePages() {
  useEffect(() => {
    // After the page has settled, so it never slows the screen being opened.
    const t = setTimeout(() => { for (const p of PAGES) savePageForOffline(p) }, 4000)
    return () => clearTimeout(t)
  }, [])
  return null
}
