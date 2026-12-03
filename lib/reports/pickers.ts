// Reports → Pickers: what each picker picked and earned (owner, 1 Dec 2026). Server only.
// docs/architecture/reports.md.
//
// Pay = billed pairs × the rate on the bill's date (lib/reports/picker-rate.ts). Billed pairs =
// totalQty saved on the ACTIVE bill of an order or direct bill that names the picker: cancelled
// bills earn nothing, an edited bill earns its final pairs, a box returned later on a credit note
// still counts (it was picked and billed). Bills with no picker named are shown on their own row.
// Sets: the bill's scanned boxes per article + colour matched to Master → Sets with the pick list's
// rule (setLabel: exactly a set or a whole multiple of it). Boxes typed by hand have no size, so
// they never make a set.
// ONE query per screen load; the totals are worked out here from that one answer.

import { sql } from 'drizzle-orm'
import type { Actor, DbOrTx, Tx } from '@/lib/db/types'
import { audit } from '@/lib/audit'
import { setLabel, type PrintSet } from '@/lib/orders/pick-list-print'
import type { DateRange } from './periods'
import { cleanRates, parseRupees, rateOn, rateText, SETTING_PICKER_RATE, withRate, type RateStep } from './picker-rate'

export const NO_PICKER = 'none'

export interface PickerBill {
  billId: number; billNo: string; billDate: string; orderNumber: string; party: string; picker: string; direct: boolean
  pairs: number; sets: number; ratePaise: number; payPaise: number
}
export interface PickerRow {
  /** User id, or NO_PICKER for bills that name nobody. */
  pickerId: string; name: string
  bills: number; pairs: number; sets: number; payPaise: number
  /** Pairs by division ('' = no division in the master). */
  divisions: Record<string, number>
}
export interface PickerReport {
  rows: PickerRow[]
  totals: { bills: number; pairs: number; sets: number; payPaise: number }
  divisions: string[]
  rates: RateStep[]
  /** Only when one picker was asked for. */
  bills?: PickerBill[]
}

interface Raw {
  bills: Array<{ id: number; orderNumber: string; billNo: string; billDate: string; qty: number; source: string; party: string; pickerId: string | null }>
  divs: Array<{ bill: number; division: string; qty: number }>
  sizes: Array<{ bill: number; code: string; colour: string; size: string; n: number }>
  sets: PrintSet[]
  names: Record<string, string>
  rate: unknown
}

/** One query: the period's active bills with their picker, division pairs, scanned sizes, sets, rate. */
async function load(db: DbOrTx, r: DateRange, pickerId: string): Promise<Raw> {
  const who = pickerId === NO_PICKER ? '' : pickerId
  const j = (await db.execute<{ j: Raw }>(sql`
    WITH b AS (
      SELECT s.id, s."orderId", s."billNo", s."billDate"::text AS "billDate", s."totalQty" AS qty, s.source, o."orderNumber", o."pickerId",
        coalesce(r."partyName", nullif(s."customerName", ''), 'Walk-in') AS party
      FROM sale_bills s JOIN orders o ON o.id = s."orderId" LEFT JOIN retailers r ON r.id = s."retailerId"
      WHERE s.status = 'active' AND s."billDate" BETWEEN ${r.from}::date AND ${r.to}::date
        AND (${pickerId} = '' OR (${pickerId} = ${NO_PICKER} AND o."pickerId" IS NULL) OR o."pickerId" = ${who})
    ), ln AS (
      SELECT b.id AS bill, upper(btrim(l."artNumber")) AS code, sum(l.qty)::int AS qty
      FROM b JOIN bill_lines l ON l."orderId" = b."orderId" WHERE l.qty > 0 GROUP BY 1, 2
    ), dv AS (
      SELECT x.code, coalesce((
        SELECT coalesce(nullif(a.division, ''), initcap(c.brand)) FROM articles a LEFT JOIN catalog_articles c ON c.id = a."catalogArticleId"
        WHERE upper(btrim(a."artCode")) = x.code
        ORDER BY (coalesce(nullif(a.division, ''), c.brand) IS NULL), a.active DESC, a.id LIMIT 1), '') AS division
      FROM (SELECT DISTINCT code FROM ln) x
    ), sz AS (
      SELECT b.id AS bill, upper(btrim(x."articleCode")) AS code, coalesce(x."colourCode", '') AS colour, btrim(x."sizeLabel") AS size, count(*)::int AS n
      FROM b JOIN bill_scans x ON x."orderId" = b."orderId"
      WHERE x.status IN ('active', 'returned') AND coalesce(btrim(x."sizeLabel"), '') <> '' GROUP BY 1, 2, 3, 4
    )
    SELECT json_build_object(
      'bills', (SELECT coalesce(json_agg(json_build_object('id', id, 'orderNumber', "orderNumber", 'billNo', "billNo", 'billDate', "billDate",
                  'qty', qty, 'source', source, 'party', party, 'pickerId', "pickerId") ORDER BY "billDate", id), '[]') FROM b),
      'divs', (SELECT coalesce(json_agg(json_build_object('bill', ln.bill, 'division', dv.division, 'qty', ln.qty)), '[]') FROM ln JOIN dv ON dv.code = ln.code),
      'sizes', (SELECT coalesce(json_agg(sz), '[]') FROM sz),
      'sets', (SELECT coalesce(json_agg(json_build_object('name', name, 'quantities', quantities) ORDER BY name), '[]') FROM order_sets),
      'names', (SELECT coalesce(json_object_agg(u.id, coalesce(nullif(u.name, ''), u.email)), '{}') FROM "user" u
                WHERE u.id IN (SELECT "pickerId" FROM b WHERE "pickerId" IS NOT NULL)),
      'rate', (SELECT value FROM app_settings WHERE key = ${SETTING_PICKER_RATE})
    ) AS j`)).rows[0]?.j
  return j ?? { bills: [], divs: [], sizes: [], sets: [], names: {}, rate: null }
}

/** Sets in one bill: each article + colour whose scanned sizes are exactly a set (or k of it) counts k. */
export function setsInBill(sizes: Array<{ code: string; colour: string; size: string; n: number }>, sets: readonly PrintSet[]): number {
  const groups = new Map<string, Map<string, number>>()
  for (const s of sizes) {
    const k = `${s.code}|${s.colour}`
    const g = groups.get(k) ?? new Map<string, number>()
    g.set(s.size, (g.get(s.size) ?? 0) + Number(s.n))
    groups.set(k, g)
  }
  let total = 0
  for (const g of groups.values()) {
    const label = setLabel(g, sets) // "<set name> - <k>"
    const m = label ? / - (\d+)$/.exec(label) : null
    if (m) total += Number(m[1])
  }
  return total
}

/**
 * Pickers' work for a period. pickerId '' = everyone (rows only; allBills adds every bill, for the
 * Excel file); a user id or NO_PICKER = that row plus its bills. 1 query.
 */
export async function pickerReport(db: DbOrTx, r: DateRange, pickerId = '', opts: { allBills?: boolean } = {}): Promise<PickerReport> {
  const pid = String(pickerId ?? '').trim().slice(0, 120)
  const withBills = pid !== '' || opts.allBills === true
  const raw = await load(db, r, pid === '' || pid === NO_PICKER || /^[\w-]+$/.test(pid) ? pid : '__none__')
  const rates = cleanRates(raw.rate)
  const divsByBill = new Map<number, Array<{ division: string; qty: number }>>()
  for (const d of raw.divs) { const l = divsByBill.get(Number(d.bill)) ?? []; l.push({ division: String(d.division ?? ''), qty: Number(d.qty) }); divsByBill.set(Number(d.bill), l) }
  const sizesByBill = new Map<number, Raw['sizes']>()
  for (const s of raw.sizes) { const l = sizesByBill.get(Number(s.bill)) ?? []; l.push(s); sizesByBill.set(Number(s.bill), l) }

  const rows = new Map<string, PickerRow>()
  const bills: PickerBill[] = []
  const allDivs = new Set<string>()
  for (const b of raw.bills) {
    const id = Number(b.id), key = b.pickerId ?? NO_PICKER, pairs = Number(b.qty)
    const ratePaise = b.pickerId ? rateOn(rates, b.billDate) : 0
    const sets = setsInBill(sizesByBill.get(id) ?? [], raw.sets)
    const row = rows.get(key) ?? { pickerId: key, name: b.pickerId ? (raw.names[b.pickerId] ?? 'Picker (removed)') : 'No picker named', bills: 0, pairs: 0, sets: 0, payPaise: 0, divisions: {} }
    row.bills += 1; row.pairs += pairs; row.sets += sets; row.payPaise += pairs * ratePaise
    for (const d of divsByBill.get(id) ?? []) { row.divisions[d.division] = (row.divisions[d.division] ?? 0) + d.qty; allDivs.add(d.division) }
    rows.set(key, row)
    if (withBills) bills.push({ billId: id, billNo: b.billNo, billDate: b.billDate, orderNumber: b.orderNumber, party: b.party, picker: row.name, direct: b.source === 'direct', pairs, sets, ratePaise, payPaise: pairs * ratePaise })
  }
  const list = [...rows.values()].sort((a, b) => (a.pickerId === NO_PICKER ? 1 : b.pickerId === NO_PICKER ? -1 : b.pairs - a.pairs || a.name.localeCompare(b.name)))
  const order = ['Sparx', 'Flite PU', 'Flite EVA', 'Bahamas']
  const divisions = [...allDivs].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b)))
  const totals = list.reduce((t, x) => ({ bills: t.bills + x.bills, pairs: t.pairs + x.pairs, sets: t.sets + x.sets, payPaise: t.payPaise + x.payPaise }), { bills: 0, pairs: 0, sets: 0, payPaise: 0 })
  return { rows: list, totals, divisions, rates, ...(withBills ? { bills: bills.reverse() } : {}) }
}

/**
 * New picker rate from a date on (admin). One transaction: lock the setting, read, add the step,
 * save, audit. Bills before `from` keep their old rate. Returns the steps now in force.
 */
export async function setPickerRate(tx: Tx, actor: Actor, typedRupees: string, from: string): Promise<RateStep[]> {
  const paise = parseRupees(typedRupees)
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${SETTING_PICKER_RATE}))`)
  const before = (await tx.execute<{ value: unknown }>(sql`SELECT value FROM app_settings WHERE key = ${SETTING_PICKER_RATE}`)).rows[0]?.value ?? null
  const steps = withRate(cleanRates(before), from, paise)
  await tx.execute(sql`
    INSERT INTO app_settings (key, value, "updatedBy", "updatedByName", "updatedAt")
    VALUES (${SETTING_PICKER_RATE}, ${JSON.stringify({ steps })}::jsonb, ${actor.id}, ${actor.name}, now())
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, "updatedBy" = excluded."updatedBy", "updatedByName" = excluded."updatedByName", "updatedAt" = now()`)
  await audit(tx, { actor, action: 'setting.changed', entityType: 'app_setting', entityId: SETTING_PICKER_RATE, before, after: { steps }, reason: `Picker rate ${rateText(paise)} a pair from ${from}` })
  return steps
}

export interface MyWork { week: { bills: number; pairs: number; payPaise: number }; month: { bills: number; pairs: number; payPaise: number }; ratePaise: number; weekFrom: string; monthFrom: string }

/** A picker's own figures for the phone: this week and this month. 1 query. */
export async function myWork(db: DbOrTx, userId: string, today: string, weekFrom: string, monthFrom: string): Promise<MyWork> {
  const from = weekFrom < monthFrom ? weekFrom : monthFrom
  const rep = await pickerReport(db, { from, to: today }, userId)
  const sum = (since: string) => (rep.bills ?? []).filter((b) => b.billDate >= since)
    .reduce((t, b) => ({ bills: t.bills + 1, pairs: t.pairs + b.pairs, payPaise: t.payPaise + b.payPaise }), { bills: 0, pairs: 0, payPaise: 0 })
  return { week: sum(weekFrom), month: sum(monthFrom), ratePaise: rateOn(rep.rates, today), weekFrom, monthFrom }
}
