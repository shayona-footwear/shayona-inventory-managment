'use client'

// The phone's outbox (owner, 6 Dec 2026): a salesman's collections, expenses / other firms' money
// (day sheets) and orders are saved on the phone
// first, then sent; with no signal they wait and go when the phone is online again
// (components/outbox-sync.tsx). Each item has its own clientId, so a resend after a lost answer saves
// once. One list per signed-in user: an item is only ever sent by the person who saved it.
// localStorage, like order drafts (lib/orders/drafts.ts) and the Visits queue: small, survives
// closing the app; clearing the browser's data removes it (the badge keeps "waiting" visible).

export type OutboxKind = 'collection' | 'order' | 'day_entry'
const KINDS: readonly OutboxKind[] = ['collection', 'order', 'day_entry']

export interface OutboxItem {
  clientId: string
  kind: OutboxKind
  savedAt: number
  /** For the screen while it waits: party name. */
  label: string
  /** For the screen: "₹5,000 cash" / "24 pairs". */
  summary: string
  /** What the server action gets (clientId included). */
  payload: Record<string, unknown>
  /** Never sent: what the screen needs to open it again (an order's draft, lib/orders/drafts.ts). */
  restore?: unknown
  /** waiting: will be sent; refused: the server said no (reason in `error`), kept until dismissed. */
  status: 'waiting' | 'refused'
  error?: string
}

const KEY = (userId: string) => `shayona.outbox.v1:${userId}`
const EVENT = 'shayona-outbox'
const MAX_ITEMS = 300

function isItem(v: unknown): v is OutboxItem {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return typeof o.clientId === 'string' && KINDS.includes(o.kind as OutboxKind) && typeof o.savedAt === 'number'
    && typeof o.label === 'string' && typeof o.summary === 'string' && !!o.payload && typeof o.payload === 'object'
    && (o.status === 'waiting' || o.status === 'refused')
}

/** Oldest first. Anything damaged is skipped. */
export function readOutbox(userId: string): OutboxItem[] {
  if (!userId) return []
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(KEY(userId)) ?? '[]')
    return Array.isArray(v) ? v.filter(isItem).sort((a, b) => a.savedAt - b.savedAt) : []
  } catch {
    return []
  }
}

/** False when the phone would not store it (storage full or blocked). */
function write(userId: string, list: OutboxItem[]): boolean {
  try {
    if (list.length) window.localStorage.setItem(KEY(userId), JSON.stringify(list.slice(-MAX_ITEMS)))
    else window.localStorage.removeItem(KEY(userId))
    window.dispatchEvent(new Event(EVENT))
    return true
  } catch {
    return false
  }
}

/** Add or replace an item. False when the phone would not store it. */
export function putItem(userId: string, item: OutboxItem): boolean {
  return write(userId, [...readOutbox(userId).filter((x) => x.clientId !== item.clientId), item])
}

export function removeItem(userId: string, clientId: string) {
  write(userId, readOutbox(userId).filter((x) => x.clientId !== clientId))
}

export function markRefused(userId: string, clientId: string, error: string) {
  write(userId, readOutbox(userId).map((x) => (x.clientId === clientId ? { ...x, status: 'refused' as const, error } : x)))
}

/** Calls `fn` whenever this user's outbox changes (this tab or another). */
export function onOutboxChange(fn: () => void): () => void {
  const onStorage = (e: StorageEvent) => { if (!e.key || e.key.startsWith('shayona.outbox.')) fn() }
  window.addEventListener(EVENT, fn)
  window.addEventListener('storage', onStorage)
  return () => { window.removeEventListener(EVENT, fn); window.removeEventListener('storage', onStorage) }
}

/** A failure that a later resend can fix (no signal, server asleep), not a refusal. */
export function isNetworkError(e: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  const m = e instanceof Error ? `${e.name} ${e.message}` : String(e)
  return /fetch|network|load failed|timeout|timed out|connection|offline|503|502|504/i.test(m)
}

export function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}
