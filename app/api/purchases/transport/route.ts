import { NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { AuthError, requirePermission } from '@/lib/authz'
import { checkTransport, type TransportCheckResult } from '@/lib/purchases/safexpress'

export const runtime = 'nodejs'
export const maxDuration = 60

export type TransportCheckResponse = TransportCheckResult | { error: string }

// POST /api/purchases/transport
// Asks Safexpress where the goods of every open, not-yet-delivered bill are (lib/purchases/safexpress.ts)
// and keeps the answers on the bills. On demand: the Bills tab calls it on "Check transport", and once
// when it opens if nobody has checked for 2 hours. 1 read + 1 write; ~1–3 s.
export async function POST() {
  try {
    await requirePermission('purchases.view')
    const result = await checkTransport(db)
    if (result.asked > 0 && result.failed === result.asked) {
      return NextResponse.json({ error: 'Safexpress tracking did not answer. Try again in a few minutes.' }, { status: 502 })
    }
    return NextResponse.json(result)
  } catch (err) {
    if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.code === 'UNAUTHENTICATED' ? 401 : 403 })
    console.error('[/api/purchases/transport]', err)
    return NextResponse.json({ error: 'Checking transport failed. Try again.' }, { status: 500 })
  }
}
