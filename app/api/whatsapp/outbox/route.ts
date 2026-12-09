import { NextResponse } from 'next/server'
import { db, withDbRetry } from '@/lib/db'
import { reportWhatsApp, senderTokenOk, whatsappOutbox, type SendReport } from '@/lib/payments/whatsapp'

// The office PC's WhatsApp sender (tools/whatsapp-sender; lib/payments/whatsapp.ts). No user
// session: the PC sends `Authorization: Bearer <WHATSAPP_SENDER_TOKEN>`. WhatsApp off (no token
// on the server) = 404, as if the route did not exist.
//   GET  /api/whatsapp/outbox        → { messages: [{ id, to, text }] }   1 query
//   POST /api/whatsapp/outbox        { id, result: 'sent'|'retry'|'failed', error?, sentTo? } → { ok }   1 update
// Called only when the PC was woken, started, or at 9:00 — never on a timer, so Neon can sleep.

const noStore = { 'Cache-Control': 'no-store' }

function denied(req: Request) {
  if (!process.env.WHATSAPP_SENDER_TOKEN) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!senderTokenOk(req.headers.get('authorization'))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return null
}

export async function GET(req: Request) {
  const no = denied(req)
  if (no) return no
  try {
    const messages = await withDbRetry(() => whatsappOutbox(db))
    return NextResponse.json({ messages }, { headers: noStore })
  } catch (e) {
    console.error('[whatsapp] outbox', e)
    return NextResponse.json({ error: 'Could not load.' }, { status: 500 })
  }
}

export async function POST(req: Request) {
  const no = denied(req)
  if (no) return no
  const b = (await req.json().catch(() => null)) as Partial<SendReport> | null
  const id = Number(b?.id)
  if (!b || !Number.isInteger(id) || id <= 0 || !['sent', 'retry', 'failed'].includes(String(b.result))) {
    return NextResponse.json({ error: 'Send { id, result }.' }, { status: 400 })
  }
  try {
    const ok = await withDbRetry(() => reportWhatsApp(db, { id, result: b.result as SendReport['result'], error: b.error, sentTo: b.sentTo }))
    return NextResponse.json({ ok }, { headers: noStore })
  } catch (e) {
    console.error('[whatsapp] report', e)
    return NextResponse.json({ error: 'Not saved.' }, { status: 500 })
  }
}
