'use client'

// Opening a page with no internet: the app's worker (public/sw.js) serves its saved copy, but it
// saves one only on a full page load, not when the page was reached from the menu. A salesman's pages
// save themselves here, at most once a day per phone (1 page load = that page's usual queries). A
// redirect (signed out) is never saved. Same as the scanner (components/scanner-page.tsx).

/** Must match PAGES_CACHE in public/sw.js. */
const PAGES_CACHE = 'shayona-pages-v5'
const DAY = 24 * 3600_000

export function savePageForOffline(path: string) {
  if (!navigator.onLine || !('caches' in window)) return
  const key = `shayona.page-saved:${path}`
  try { if (Date.now() - Number(window.localStorage.getItem(key) ?? 0) < DAY) return } catch { return }
  void (async () => {
    try {
      const res = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'text/html' } })
      if (!res.ok || res.redirected) return
      await (await caches.open(PAGES_CACHE)).put(path, res)
      window.localStorage.setItem(key, String(Date.now()))
    } catch { /* try again next time */ }
  })()
}
