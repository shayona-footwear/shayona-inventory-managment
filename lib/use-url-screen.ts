'use client'

// The screen open inside a page (Biller → Receipts, Salesman → All Orders, a party's statement…)
// kept in the address as ?<param>=<value>, so a reload opens the same screen instead of the page's
// first one (owner, 4 Dec 2026: "refreshing takes me back to Overview"). Page tabs use the hash
// (lib/use-hash-tab.ts); this is for the screens inside them. No server request, no reload: the
// address is changed with history.replaceState, which the Next.js router follows.

import { useEffect, useLayoutEffect, useRef } from 'react'

function readParam(param: string): string | null {
  return new URLSearchParams(window.location.search).get(param)
}

/**
 * value: the screen shown now. restore: opens a screen (called on load, Back / Forward, and when a
 * menu link changes the address). valid: the values this page accepts. fallback: the page's first
 * screen — left out of the address, and opened again when a menu link drops the parameter.
 */
export function useUrlScreen<T extends string>(
  param: string,
  value: T,
  restore: (v: T) => void,
  valid: readonly T[] | ((v: string) => boolean),
  fallback: T,
) {
  const restoreRef = useRef(restore)
  const validRef = useRef(valid)
  const valueRef = useRef(value)
  useLayoutEffect(() => { restoreRef.current = restore; validRef.current = valid; valueRef.current = value })

  // Open the screen in the address: on load, and when the address changes without a reload.
  useEffect(() => {
    const isValid = (v: string): v is T => {
      const ok = validRef.current
      return typeof ok === 'function' ? ok(v) : ok.includes(v as T)
    }
    const read = (onLoad: boolean) => {
      const v = readParam(param)
      const next = v !== null && isValid(v) ? v : onLoad ? null : fallback
      if (next !== null && next !== valueRef.current) restoreRef.current(next)
    }
    read(true)
    const onChange = () => read(false)
    window.addEventListener('popstate', onChange)
    window.addEventListener('hashchange', onChange)
    return () => { window.removeEventListener('popstate', onChange); window.removeEventListener('hashchange', onChange) }
  }, [param, fallback])

  // Write the screen into the address (not on the first render: the address is read first).
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    if ((readParam(param) ?? fallback) === value) return
    const url = new URL(window.location.href)
    if (value === fallback) url.searchParams.delete(param)
    else url.searchParams.set(param, value)
    window.history.replaceState(null, '', url.pathname + url.search + url.hash)
  }, [param, value, fallback])
}
