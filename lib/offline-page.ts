'use client'

// Opening the app with no internet: the app's worker (public/sw.js) serves its saved copy of a page,
// but it saves one only on a full page load, not when the page was reached from the menu. The pages
// a salesman works in save themselves here (components/offline-pages.tsx), at most once a day per
// phone (1 page load = that page's usual queries). A redirect (signed out, another role's page) is
// never saved. The page's script and style files are fetched too — the worker keeps them — or the
// saved page would show but its buttons would not work. Same as the scanner (components/scanner-page.tsx).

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
      const html = await res.clone().text()
      await (await caches.open(PAGES_CACHE)).put(path, res)
      // Its scripts and styles: through the worker, which keeps every /_next/static file (no-op when kept).
      const assets = [...new Set(html.match(/\/_next\/static\/[^"'\s)\\]+/g) ?? [])].slice(0, 200)
      await Promise.all(assets.map((a) => fetch(a).catch(() => null)))
      window.localStorage.setItem(key, String(Date.now()))
    } catch { /* try again next time */ }
  })()
}
