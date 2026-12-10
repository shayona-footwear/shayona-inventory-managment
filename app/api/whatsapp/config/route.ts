import { NextResponse } from 'next/server'
import { db, withDbRetry } from '@/lib/db'
import { senderGmail } from '@/lib/payments/whatsapp'
import { noStore, senderDenied } from '@/lib/payments/whatsapp-route'

// GET /api/whatsapp/config → { gmail: { user, password, gmailAt } | null }   1 query
// The office PC's Gmail to watch for wake emails = the app's bill-email sender (Master → Settings).
// Asked only at start and when the outbox says the Gmail changed. Secret token only, never cached.
export async function GET(req: Request) {
  const no = senderDenied(req)
  if (no) return no
  try {
    return NextResponse.json({ gmail: await withDbRetry(() => senderGmail(db)) }, { headers: noStore })
  } catch (e) {
    console.error('[whatsapp] config', e)
    return NextResponse.json({ error: 'Could not load.' }, { status: 500 })
  }
}
