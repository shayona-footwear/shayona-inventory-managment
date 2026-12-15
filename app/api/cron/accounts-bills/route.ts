import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { sql } from 'drizzle-orm'
import { db, withDbRetry } from '@/lib/db'
import { runAccountsAuto } from '@/lib/billing/accounts-mail'

// Evening email of the bills to the old ERP's accounts (owner, 15 Dec 2026; lib/billing/accounts-mail.ts).
// Called once a day by Vercel Cron (vercel.json, 15:00 UTC = 8:30 pm IST; on the Hobby plan it runs
// some time in that hour, still within working hours, so the database is not woken at night).
// Vercel sends `Authorization: Bearer <CRON_SECRET>`; without CRON_SECRET on the server the route is off (404).
// Queries: wake 1 + run ~6 in one transaction. Off in Master → Settings = 2 queries, no email.

export const maxDuration = 60
const noStore = { 'Cache-Control': 'no-store' }

function allowed(header: string | null): boolean {
  const want = process.env.CRON_SECRET ?? ''
  const got = (header ?? '').replace(/^Bearer\s+/i, '')
  if (!want || !got) return false
  const a = Buffer.from(got), b = Buffer.from(want)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function GET(req: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: 'Not found' }, { status: 404, headers: noStore })
  if (!allowed(req.headers.get('authorization'))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: noStore })
  try {
    // Wake the database first (a read, safe to retry); the run itself is never retried: it may have emailed.
    await withDbRetry(() => db.execute(sql`SELECT 1`), 1500)
    const r = await runAccountsAuto(db)
    if (r.status === 'failed') console.error('[accounts-bills]', r.error)
    return NextResponse.json(r, { status: r.status === 'failed' ? 500 : 200, headers: noStore })
  } catch (e) {
    console.error('[accounts-bills]', e)
    return NextResponse.json({ error: 'Run failed.' }, { status: 500, headers: noStore })
  }
}
