import { NextResponse } from 'next/server'
import { db, withDbRetry } from '@/lib/db'
import { saveStatus } from '@/lib/settings/messages'
import { noStore, senderDenied } from '@/lib/payments/whatsapp-route'

// POST /api/whatsapp/status { state: connected|linking|logged_out|link_expired, phone?, qr?, linkRequestedAt? } → { ok }
// The office PC says what its WhatsApp is doing, only when that changes (a new QR every ~20 s while
// linking). Shown in Master → Settings. 1 write.
export async function POST(req: Request) {
  const no = senderDenied(req)
  if (no) return no
  const body = await req.json().catch(() => null)
  try {
    await withDbRetry(() => saveStatus(db, body))
    return NextResponse.json({ ok: true }, { headers: noStore })
  } catch (e) {
    if (e instanceof Error && e.message === 'Unknown state.') return NextResponse.json({ error: e.message }, { status: 400 })
    console.error('[whatsapp] status', e)
    return NextResponse.json({ error: 'Not saved.' }, { status: 500 })
  }
}
