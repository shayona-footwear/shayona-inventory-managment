'use client'

// Sends what is waiting in the phone's outbox (lib/outbox.ts): when the app opens, when the phone
// comes online, when the app comes back to the front, and once a minute only while something waits —
// nothing runs while the outbox is empty. One item after another, so after a dead zone the database
// wakes once. Shows a small badge while anything waits or was refused.

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { onOutboxChange, readOutbox, type OutboxItem } from '@/lib/outbox'
import { flushOutbox } from '@/lib/outbox-send'
import { useOnline } from '@/lib/use-online'

export function OutboxSync({ userId }: { userId: string }) {
  const [items, setItems] = useState<OutboxItem[]>([])
  const [signIn, setSignIn] = useState(false)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const pathname = usePathname()

  const refresh = useCallback(() => setItems(readOutbox(userId)), [userId])
  const flush = useCallback(async () => {
    if (busyRef.current || !readOutbox(userId).some((x) => x.status === 'waiting')) return
    busyRef.current = true
    setBusy(true)
    try {
      setSignIn((await flushOutbox(userId)).signIn)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [userId])

  const online = useOnline(() => void flush())
  useEffect(() => {
    refresh()
    void flush()
    return onOutboxChange(refresh)
  }, [refresh, flush])
  useEffect(() => {
    const onFront = () => { if (document.visibilityState === 'visible') void flush() }
    document.addEventListener('visibilitychange', onFront)
    return () => document.removeEventListener('visibilitychange', onFront)
  }, [flush])

  const waiting = items.filter((x) => x.status === 'waiting').length
  const refused = items.filter((x) => x.status === 'refused')
  useEffect(() => {
    if (!waiting) return
    const t = setInterval(() => { if (navigator.onLine !== false) void flush() }, 60_000)
    return () => clearInterval(t)
  }, [waiting, flush])

  // Payments → Collections lists what waits itself, and its buttons sit where the badge would.
  if ((!waiting && !refused.length) || pathname === '/payments') return null
  const refusedHref = refused.some((x) => x.kind !== 'order') ? '/payments#collections' : '/orders/salesman'
  return (
    <div role="status" className="fixed inset-x-0 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 flex justify-center px-3 md:bottom-4 md:left-auto md:right-4 md:justify-end">
      <div className="flex max-w-md flex-wrap items-center gap-2 rounded-2xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 shadow-lg dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
        {waiting > 0 && (
          <span>
            {`${waiting} saved on this phone, waiting to send`}
            {signIn ? ' — sign in again to send' : !online ? ' — no signal' : ''}
          </span>
        )}
        {waiting > 0 && signIn && <Link href="/sign-in" className="font-semibold underline">Sign in</Link>}
        {waiting > 0 && !signIn && online && (
          <button type="button" onClick={() => void flush()} disabled={busy} className="font-semibold underline disabled:opacity-50">
            {busy ? 'Sending…' : 'Send now'}
          </button>
        )}
        {refused.length > 0 && (
          <Link href={refusedHref} className="font-semibold text-red-700 underline dark:text-red-300">{`${refused.length} not accepted — see why`}</Link>
        )}
      </div>
    </div>
  )
}
