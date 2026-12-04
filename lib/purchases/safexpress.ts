// Where a Relaxo bill's goods are: Safexpress tracking by the bill's RV invoice number.
//
// Relaxo sends every bill through Safexpress. Safexpress has no published API for consignees, so
// this asks the same service its public tracking page (safexpress.com → Track) uses. Measured
// 2 Dec 2026: ~0.35 s per invoice, no login or token; the newer service on that page takes 20–47 s
// by invoice and usually times out, so it is not used. The service is undocumented: if Safexpress
// changes it, checking fails with a message and nothing else in the app is affected.
//
// Cost of one check (checkTransport): 1 read of the open bills + 1 write for all answers, plus one
// HTTPS request per bill to Safexpress (6 at a time). Only open bills of the last 30 days that are
// not yet delivered are asked (once more if delivered before its waybill date was kept); a delivered
// bill is otherwise never asked again.

import { sql } from 'drizzle-orm'
import type { Db } from '@/lib/db/types'

const TRACK_URL = 'https://webs.safexpress.com:8443/SafexWaybillTracking/webresources/tracking/all'
const PER_REQUEST_MS = 12_000
const AT_ONCE = 6
/** Bills older than this are not asked any more (goods normally arrive in 5–10 days). */
export const TRACK_DAYS = 30
const MAX_BILLS = 80

export type TransportStatus = 'BOOKED' | 'IN-TRANSIT' | 'ARRIVED AT DESTINATION' | 'OUT FOR DELIVERY' | 'DELIVERED' | 'NOT_FOUND' | string

export interface Shipment {
  found: boolean
  waybill: string | null
  status: TransportStatus
  /** Latest event, e.g. "Consignment Arrived at AHMEDABAD". */
  note: string | null
  /** Time of the latest event (ISO, UTC). */
  at: string | null
  /** Expected delivery date (yyyy-mm-dd). */
  eta: string | null
  /** Day the waybill was generated (yyyy-mm-dd, India), from the "Waybill Generated at …" event. */
  waybillOn: string | null
}

export interface BillTransport {
  waybill: string | null
  status: string | null
  note: string | null
  at: string | null
  eta: string | null
  /** Day the waybill was generated (yyyy-mm-dd). */
  waybillOn: string | null
  checkedAt: string | null
}

const MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' }

/** "30-Nov-2026 03:30:22 pm" (India time) → ISO in UTC. Null when unreadable. */
export function parseSafexTime(s: unknown): string | null {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?$/.exec(String(s ?? '').trim())
  if (!m) return null
  const mon = MONTHS[m[2].toLowerCase()]
  if (!mon) return null
  let h = Number(m[4] ?? 0)
  const ap = m[7]?.toLowerCase()
  if (ap === 'pm' && h < 12) h += 12
  if (ap === 'am' && h === 12) h = 0
  const iso = `${m[3]}-${mon}-${m[1].padStart(2, '0')}T${String(h).padStart(2, '0')}:${m[5] ?? '00'}:${m[6] ?? '00'}+05:30`
  const t = Date.parse(iso)
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

/** ISO time → its day in India (yyyy-mm-dd). */
const istDay = (iso: string) => new Date(Date.parse(iso) + 5.5 * 3600_000).toISOString().slice(0, 10)

/** "2026-12-07 00:00:00.0" → "2026-12-07". */
function parseEta(s: unknown): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(s ?? ''))
  return m ? m[1] : null
}

/**
 * Safexpress's answer → Shipment. "Data Not Found" = not booked yet (found false).
 * Throws when the answer is not one of the two known shapes (the service changed).
 */
export function parseShipment(body: unknown): Shipment {
  const s = (body as { shipment?: Record<string, unknown> } | null)?.shipment
  if (!s || typeof s !== 'object') throw new Error('Unexpected answer from Safexpress.')
  if (s.result !== 'success') {
    if (/not found/i.test(String(s.message ?? ''))) return { found: false, waybill: null, status: 'NOT_FOUND', note: null, at: null, eta: null, waybillOn: null }
    throw new Error(`Safexpress: ${String(s.message || s.error || 'no answer')}`)
  }
  // Events are mostly newest first, but not always (a pickup can be listed after "Waybill Generated"):
  // take the latest by time.
  const events = Array.isArray(s.tracking) ? (s.tracking as Record<string, unknown>[]) : []
  let latest: { at: string | null; text: string } | null = null
  let generated: string | null = null
  for (const e of events) {
    const at = parseSafexTime(e.date)
    const text = String(e.description ?? '').trim()
    if (!latest || (at && (!latest.at || at > latest.at))) latest = { at, text }
    if (at && /^waybill generated/i.test(text) && (!generated || at < generated)) generated = at
  }
  return {
    found: true,
    waybill: s.waybill ? String(s.waybill).trim() : null,
    status: String(s.status ?? '').trim().toUpperCase() || 'BOOKED',
    note: latest?.text || null,
    at: latest?.at ?? null,
    eta: parseEta(s.edd),
    waybillOn: generated ? istDay(generated) : null,
  }
}

/** Ask Safexpress about one invoice. Throws on network errors, timeouts and unknown answers. */
export async function trackInvoice(invoiceNo: string): Promise<Shipment> {
  const res = await fetch(TRACK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ docNo: invoiceNo, docType: 'INV' }),
    signal: AbortSignal.timeout(PER_REQUEST_MS),
    cache: 'no-store',
  })
  if (!res.ok) throw new Error(`Safexpress answered ${res.status}.`)
  return parseShipment(await res.json())
}

export interface TransportCheckResult {
  /** Bills asked about. */
  asked: number
  /** Bills Safexpress did not answer for (kept as they were). */
  failed: number
  /** New tracking of every bill that got an answer. */
  bills: { id: number; transport: BillTransport }[]
}

/**
 * Ask Safexpress about every open bill of the last TRACK_DAYS days that is not delivered yet and keep
 * the answers on the bills. 1 read + 1 write. `track` is replaceable for tests.
 */
export async function checkTransport(db: Db, track: (invoiceNo: string) => Promise<Shipment> = trackInvoice): Promise<TransportCheckResult> {
  const r = await db.execute<{ id: number; invoiceNo: string }>(sql`
    SELECT id, "invoiceNo" FROM purchase_bills
    WHERE status IN ('expected', 'partial') AND "invoiceNo" ~ '^RV[0-9]{6,}$'
      AND (coalesce("transportStatus", '') <> 'DELIVERED' OR ("transportWaybill" IS NOT NULL AND "transportWaybillOn" IS NULL))
      AND "billDate"::date >= (now() AT TIME ZONE 'Asia/Kolkata')::date - ${TRACK_DAYS}::int
    ORDER BY "billDate" DESC, id DESC
    LIMIT ${MAX_BILLS}`)
  const todo = r.rows.map((x) => ({ id: Number(x.id), invoiceNo: String(x.invoiceNo) }))
  const answers: { id: number; s: Shipment }[] = []
  let failed = 0
  let next = 0
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, todo.length) }, async () => {
    while (next < todo.length) {
      const b = todo[next++]
      try { answers.push({ id: b.id, s: await track(b.invoiceNo) }) } catch { failed++ }
    }
  }))
  if (!answers.length) return { asked: todo.length, failed, bills: [] }

  // One statement for all answers. A bill not booked yet keeps a waybill it already had.
  const rows = answers.map(({ id, s }) => ({ id, waybill: s.waybill, status: s.status, note: s.note, at: s.at, eta: s.eta, waybillOn: s.waybillOn }))
  const u = await db.execute<Record<string, unknown>>(sql`
    UPDATE purchase_bills b SET
      "transportWaybill" = coalesce(x.waybill, b."transportWaybill"),
      "transportStatus" = x.status, "transportNote" = x.note, "transportAt" = x.at, "transportEta" = x.eta,
      "transportWaybillOn" = coalesce(x."waybillOn", b."transportWaybillOn"), "transportCheckedAt" = now()
    FROM json_to_recordset(${JSON.stringify(rows)}::json) AS x(id int, waybill text, status text, note text, at timestamptz, eta date, "waybillOn" date)
    WHERE b.id = x.id
    RETURNING b.id, b."transportWaybill", b."transportStatus", b."transportNote", b."transportAt", b."transportEta"::text, b."transportWaybillOn"::text, b."transportCheckedAt"`)
  return { asked: todo.length, failed, bills: u.rows.map((x) => ({ id: Number(x.id), transport: transportOf(x) })) }
}

/** Row columns → BillTransport (null when the bill was never asked about). */
export function transportOf(x: Record<string, unknown>): BillTransport {
  const iso = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString())
  return {
    waybill: (x.transportWaybill as string) ?? null,
    status: (x.transportStatus as string) ?? null,
    note: (x.transportNote as string) ?? null,
    at: iso(x.transportAt),
    eta: (x.transportEta as string) ?? null,
    waybillOn: (x.transportWaybillOn as string) ?? null,
    checkedAt: iso(x.transportCheckedAt),
  }
}
