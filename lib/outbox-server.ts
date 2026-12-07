// Server side of the phone's outbox (lib/outbox.ts): the send actions answer with a result instead of
// throwing, so the phone can tell "try again later" from "refused" without reading error text.

import { AuthError, type SessionUser } from '@/lib/authz'
import { isTransientDbError } from '@/lib/db'

export type SendResult<T> =
  | { ok: true; value: T }
  /** retry: keep it waiting (no session, database asleep); otherwise refused with `message`. */
  | { ok: false; retry: boolean; signIn: boolean; message: string }

export function sendFailure(e: unknown): Extract<SendResult<never>, { ok: false }> {
  if (e instanceof AuthError && e.code === 'UNAUTHENTICATED') return { ok: false, retry: true, signIn: true, message: 'Sign in again to send it.' }
  if (e instanceof AuthError) return { ok: false, retry: false, signIn: false, message: 'Your account is not allowed to do this.' }
  if (isTransientDbError(e)) return { ok: false, retry: true, signIn: false, message: 'The server is busy; it will be sent again.' }
  console.error('[outbox] refused', e)
  return { ok: false, retry: false, signIn: false, message: e instanceof Error && e.message ? e.message : 'Not accepted.' }
}

/** An item is sent only by the person who saved it on the phone. */
export function assertSavedBy(u: SessionUser, payload: unknown) {
  const savedBy = (payload as { savedBy?: unknown } | null)?.savedBy
  if (savedBy !== undefined && savedBy !== u.id) throw new Error('Saved on this phone by someone else: sign in as that person to send it.')
}
