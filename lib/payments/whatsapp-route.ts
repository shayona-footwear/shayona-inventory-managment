// Shared by the office PC's routes (app/api/whatsapp/*): the secret check. Server only.

import { NextResponse } from 'next/server'
import { senderTokenOk } from './whatsapp'

export const noStore = { 'Cache-Control': 'no-store' }

/** null = the office PC may go on. WhatsApp off (no secret on the server) = 404, as if the route did not exist. */
export function senderDenied(req: Request): NextResponse | null {
  if (!process.env.WHATSAPP_SENDER_TOKEN) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!senderTokenOk(req.headers.get('authorization'))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return null
}
