// Salesman day sheets (owner, 6 Dec 2026; migration 0033). Server only.
//
// A salesman's day = the cash he collected (lib/payments/collections.ts) − his expenses + money he
// carries for another firm = what he deposits in the bank. He types expenses and other firms' money
// on the phone (no approval). The deposit's line on the bank statement confirms the day
// (confirmDayDeposits, called from lib/payments/statements.ts): its waiting cash collections are
// counted on the deposit date, oldest bills first. UPI and cheques are confirmed line by line from the
// statement instead. A day may be deposited in parts; what is left shows as still to deposit.

import { sql } from 'drizzle-orm'
import type { Actor, DbOrTx, Tx } from '@/lib/db/types'
import { audit } from '@/lib/audit'
import { collectedDay } from './collections'
import { lockParty, postCounted } from './payments'

export type DayEntryKind = 'expense' | 'other_firm'
const KINDS: readonly DayEntryKind[] = ['expense', 'other_firm']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DAY = /^\d{4}-\d{2}-\d{2}$/
/** Days the office's "not deposited" list looks back. */
const OPEN_DAYS = 60

export interface DaySheet {
  salesmanId: string; salesmanName: string; day: string
  /** All collections of the day except "not handed over". */
  cashPaise: number; upiPaise: number; chequePaise: number
  expensesPaise: number; otherPaise: number
  /** Still to deposit: waiting cash − expenses + other firms' money not yet covered by a deposit. */
  toDepositPaise: number
  /** Deposits confirmed from the bank statement. */
  deposits: Array<{ date: string; bank: string; amountPaise: number }>
}

export interface DayEntry {
  id: number; kind: DayEntryKind; label: string; amountPaise: number; note: string; createdAt: string; deposited: boolean
}

function text(v: unknown, max: number): string { return String(v ?? '').trim().slice(0, max) }

/** A salesman's expense or another firm's money, typed on the phone. 3 statements + audit. */
export async function addDayEntry(tx: Tx, actor: { id: string; name: string }, raw: unknown, now = Date.now()): Promise<{ id: number; day: string; repeated: boolean }> {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const clientId = text(r.clientId, 40)
  if (!UUID.test(clientId)) throw new Error('Bad request: missing entry id. Reload the page.')
  const kind = r.kind as DayEntryKind
  if (!KINDS.includes(kind)) throw new Error('Choose expense or other firm\'s money.')
  const label = text(r.label, 60)
  if (!label) throw new Error(kind === 'expense' ? 'Choose what the expense was.' : 'Type whose money it is.')
  const amountPaise = Number(r.amountPaise)
  if (!Number.isInteger(amountPaise) || amountPaise <= 0 || amountPaise > 1_000_000_000) throw new Error('Type the amount.')
  const day = collectedDay(r.savedAt, now)

  const prev = (await tx.execute<{ id: string; day: string; salesmanId: string; amountPaise: string }>(sql`
    SELECT id, day::text AS day, "salesmanId", "amountPaise" FROM salesman_day_entries WHERE "clientId" = ${clientId}`)).rows[0]
  if (prev) {
    if (prev.salesmanId !== actor.id || Number(prev.amountPaise) !== amountPaise) throw new Error('This form was already used for another entry. Reload the page.')
    return { id: Number(prev.id), day: prev.day, repeated: true }
  }
  const row = (await tx.execute<{ id: string }>(sql`
    INSERT INTO salesman_day_entries ("clientId", "salesmanId", "salesmanName", day, kind, label, "amountPaise", note)
    VALUES (${clientId}, ${actor.id}, ${actor.name}, ${day}::date, ${kind}, ${label}, ${amountPaise}, ${text(r.note, 200)})
    ON CONFLICT ("clientId") DO NOTHING RETURNING id`)).rows[0]
  if (!row) return addDayEntry(tx, actor, raw, now) // the same entry sent twice at once: return the saved one
  await audit(tx, { actor, action: 'salesman_day.entry_added', entityType: 'salesman_day_entry', entityId: Number(row.id), after: { day, kind, label, amountPaise } })
  return { id: Number(row.id), day, repeated: false }
}

/** A wrong expense / other firm's money taken off (never deleted), only while not deposited. 2 statements + audit. */
export async function removeDayEntry(tx: Tx, actor: Actor, id: number, o: { office: boolean }): Promise<void> {
  const e = (await tx.execute<{ salesmanId: string; depositId: string | null; removedAt: string | null }>(sql`
    SELECT "salesmanId", "depositId", "removedAt" FROM salesman_day_entries WHERE id = ${id} FOR UPDATE`)).rows[0]
  if (!e || (!o.office && e.salesmanId !== actor.id)) throw new Error('Entry not found.')
  if (e.removedAt) return
  if (e.depositId) throw new Error('This entry is already part of a bank deposit; it cannot be removed.')
  await tx.execute(sql`UPDATE salesman_day_entries SET "removedAt" = now(), "removedByName" = ${actor.name} WHERE id = ${id}`)
  await audit(tx, { actor, action: 'salesman_day.entry_removed', entityType: 'salesman_day_entry', entityId: id })
}

/**
 * Day sheets: one day (everyone's, or one salesman's), or `open` — every day of the last 60 with
 * something still to deposit. 1 query, at most 300 sheets.
 */
export async function listDaySheets(db: DbOrTx, o: { day?: string; open?: boolean; salesmanId?: string }): Promise<DaySheet[]> {
  if (!o.open && !DAY.test(o.day ?? '')) throw new Error('Choose the date.')
  const pDay = o.open ? sql`p."receivedOn" >= current_date - ${OPEN_DAYS}::int` : sql`p."receivedOn" = ${o.day}::date`
  const eDay = o.open ? sql`e.day >= current_date - ${OPEN_DAYS}::int` : sql`e.day = ${o.day}::date`
  const dDay = o.open ? sql`d.day >= current_date - ${OPEN_DAYS}::int` : sql`d.day = ${o.day}::date`
  const who = (col: ReturnType<typeof sql>) => (o.salesmanId ? sql`${col} = ${o.salesmanId}` : sql`true`)
  const rows = (await db.execute<Record<string, unknown>>(sql`
    WITH c AS (
      SELECT p."collectedBy" AS sid, p."receivedOn" AS day,
        coalesce(sum(p."amountPaise") FILTER (WHERE p.mode = 'cash'), 0) AS cash,
        coalesce(sum(p."amountPaise") FILTER (WHERE p.mode = 'upi'), 0) AS upi,
        coalesce(sum(p."amountPaise") FILTER (WHERE p.mode = 'cheque'), 0) AS cheque,
        coalesce(sum(p."amountPaise") FILTER (WHERE p.mode = 'cash' AND p.status = 'pending'), 0) AS "cashWaiting"
      FROM payments p
      WHERE p.source = 'salesman' AND p.status <> 'returned' AND p."collectedBy" IS NOT NULL AND ${pDay} AND ${who(sql`p."collectedBy"`)}
      GROUP BY 1, 2
    ), e AS (
      SELECT e."salesmanId" AS sid, e.day,
        coalesce(sum(e."amountPaise") FILTER (WHERE e.kind = 'expense'), 0) AS exp,
        coalesce(sum(e."amountPaise") FILTER (WHERE e.kind = 'other_firm'), 0) AS other,
        coalesce(sum(e."amountPaise") FILTER (WHERE e.kind = 'expense' AND e."depositId" IS NULL), 0) AS "expOpen",
        coalesce(sum(e."amountPaise") FILTER (WHERE e.kind = 'other_firm' AND e."depositId" IS NULL), 0) AS "otherOpen"
      FROM salesman_day_entries e
      WHERE e."removedAt" IS NULL AND ${eDay} AND ${who(sql`e."salesmanId"`)}
      GROUP BY 1, 2
    ), d AS (
      SELECT d."salesmanId" AS sid, d.day,
        json_agg(json_build_object('date', l."txnDate", 'bank', b.name, 'amountPaise', d."depositPaise") ORDER BY d.id) AS list
      FROM salesman_deposits d
      JOIN bank_statement_lines l ON l.id = d."statementLineId" JOIN bank_accounts b ON b.id = l."bankAccountId"
      WHERE ${dDay} AND ${who(sql`d."salesmanId"`)}
      GROUP BY 1, 2
    ), k AS (SELECT sid, day FROM c UNION SELECT sid, day FROM e UNION SELECT sid, day FROM d)
    SELECT k.sid, k.day::text AS day, coalesce(u.name, '') AS name,
      coalesce(c.cash, 0) AS cash, coalesce(c.upi, 0) AS upi, coalesce(c.cheque, 0) AS cheque,
      coalesce(e.exp, 0) AS exp, coalesce(e.other, 0) AS other,
      coalesce(c."cashWaiting", 0) - coalesce(e."expOpen", 0) + coalesce(e."otherOpen", 0) AS due,
      coalesce(d.list, '[]') AS deposits
    FROM k
    LEFT JOIN c ON c.sid = k.sid AND c.day = k.day
    LEFT JOIN e ON e.sid = k.sid AND e.day = k.day
    LEFT JOIN d ON d.sid = k.sid AND d.day = k.day
    LEFT JOIN "user" u ON u.id = k.sid
    WHERE NOT ${o.open === true} OR coalesce(c."cashWaiting", 0) > 0 OR coalesce(e."expOpen", 0) > 0 OR coalesce(e."otherOpen", 0) > 0
    ORDER BY k.day DESC, name
    LIMIT 300`)).rows
  return rows.map((r) => ({
    salesmanId: String(r.sid), salesmanName: String(r.name), day: String(r.day),
    cashPaise: Number(r.cash), upiPaise: Number(r.upi), chequePaise: Number(r.cheque),
    expensesPaise: Number(r.exp), otherPaise: Number(r.other), toDepositPaise: Number(r.due),
    deposits: (r.deposits as Array<{ date: string; bank: string; amountPaise: number }>).map((x) => ({ date: String(x.date).slice(0, 10), bank: x.bank, amountPaise: Number(x.amountPaise) })),
  }))
}

/** A salesman's expenses and other firms' money of a day, oldest first. 1 query. */
export async function listDayEntries(db: DbOrTx, salesmanId: string, day: string): Promise<DayEntry[]> {
  if (!DAY.test(day)) throw new Error('Choose the date.')
  const rows = (await db.execute<Record<string, unknown>>(sql`
    SELECT id, kind, label, "amountPaise", note, "createdAt", "depositId" FROM salesman_day_entries
    WHERE "salesmanId" = ${salesmanId} AND day = ${day}::date AND "removedAt" IS NULL ORDER BY id`)).rows
  return rows.map((r) => ({
    id: Number(r.id), kind: r.kind as DayEntryKind, label: String(r.label), amountPaise: Number(r.amountPaise), note: String(r.note ?? ''),
    createdAt: new Date(r.createdAt as string).toISOString(), deposited: r.depositId != null,
  }))
}

/**
 * A bank statement line confirmed as salesmen's deposits (its whole amount, one or more day sheets).
 * Per sheet: its waiting cash collections are counted on the line's date (oldest bills first) and
 * linked to the line; its open expenses and other firms' money are marked deposited. The sheets
 * must add up to the line exactly. ~4 statements per sheet + ~4 per cash collection + audit.
 */
export async function confirmDayDeposits(
  tx: Tx, actor: Actor, line: { id: number; txnDate: string; creditPaise: number }, sheets: Array<{ salesmanId: string; day: string }>,
): Promise<{ counted: number }> {
  if (!sheets.length) throw new Error('Choose the salesman\'s day.')
  const keys = new Set<string>()
  const plans: Array<{ salesmanId: string; day: string; cash: Array<{ id: number; retailerId: string; receiptNo: string; amountPaise: number }>; entryIds: number[]; cashPaise: number; expensesPaise: number; otherPaise: number }> = []
  for (const s of sheets) {
    const salesmanId = text(s?.salesmanId, 64), day = text(s?.day, 10)
    if (!salesmanId || !DAY.test(day)) throw new Error('A salesman\'s day was not found. Reload.')
    if (keys.has(`${salesmanId}|${day}`)) throw new Error('The same salesman\'s day is chosen twice.')
    keys.add(`${salesmanId}|${day}`)
    if (day > line.txnDate) throw new Error(`The deposit of ${line.txnDate} cannot hold money collected on ${day}.`)
    const cash = (await tx.execute<{ id: string; retailerId: string; receiptNo: string; amountPaise: string }>(sql`
      SELECT id, "retailerId", "receiptNo", "amountPaise" FROM payments
      WHERE source = 'salesman' AND "collectedBy" = ${salesmanId} AND "receivedOn" = ${day}::date AND mode = 'cash' AND status = 'pending'
      ORDER BY id FOR UPDATE`)).rows.map((p) => ({ id: Number(p.id), retailerId: p.retailerId, receiptNo: p.receiptNo, amountPaise: Number(p.amountPaise) }))
    const entries = (await tx.execute<{ id: string; kind: DayEntryKind; amountPaise: string }>(sql`
      SELECT id, kind, "amountPaise" FROM salesman_day_entries
      WHERE "salesmanId" = ${salesmanId} AND day = ${day}::date AND "removedAt" IS NULL AND "depositId" IS NULL
      ORDER BY id FOR UPDATE`)).rows
    if (!cash.length && !entries.length) throw new Error(`Nothing is left to deposit for that salesman on ${day}.`)
    const sum = (k: DayEntryKind) => entries.filter((e) => e.kind === k).reduce((t, e) => t + Number(e.amountPaise), 0)
    plans.push({ salesmanId, day, cash, entryIds: entries.map((e) => Number(e.id)), cashPaise: cash.reduce((t, p) => t + p.amountPaise, 0), expensesPaise: sum('expense'), otherPaise: sum('other_firm') })
  }
  const total = plans.reduce((t, p) => t + p.cashPaise - p.expensesPaise + p.otherPaise, 0)
  if (total !== line.creditPaise) throw new Error(`The chosen salesmen's days come to ₹${(total / 100).toFixed(2)}, not ₹${(line.creditPaise / 100).toFixed(2)}.`)

  let counted = 0
  for (const p of plans) {
    const dep = (await tx.execute<{ id: string }>(sql`
      INSERT INTO salesman_deposits ("statementLineId", "salesmanId", day, "cashPaise", "expensesPaise", "otherPaise", "depositPaise", "createdBy", "createdByName")
      VALUES (${line.id}, ${p.salesmanId}, ${p.day}::date, ${p.cashPaise}, ${p.expensesPaise}, ${p.otherPaise}, ${p.cashPaise - p.expensesPaise + p.otherPaise}, ${actor.id}, ${actor.name})
      RETURNING id`)).rows[0]
    if (p.entryIds.length) {
      await tx.execute(sql`UPDATE salesman_day_entries SET "depositId" = ${Number(dep.id)}
        WHERE id IN (SELECT (x)::bigint FROM json_array_elements_text(${JSON.stringify(p.entryIds)}::json) x)`)
    }
    for (const c of p.cash) {
      await lockParty(tx, c.retailerId)
      await tx.execute(sql`UPDATE payments SET status = 'active', "countedOn" = ${line.txnDate}::date, "countedBy" = ${actor.id}, "countedByName" = ${actor.name} WHERE id = ${c.id}`)
      await postCounted(tx, actor, { id: c.id, retailerId: c.retailerId, receiptNo: c.receiptNo, amountPaise: c.amountPaise, countedOn: line.txnDate }, [], [])
      counted++
    }
    if (p.cash.length) {
      await tx.execute(sql`UPDATE payments SET "statementLineId" = ${line.id}
        WHERE id IN (SELECT (x)::bigint FROM json_array_elements_text(${JSON.stringify(p.cash.map((c) => c.id))}::json) x)`)
    }
    await audit(tx, {
      actor, action: 'salesman_day.deposited', entityType: 'salesman_deposit', entityId: Number(dep.id),
      after: { statementLineId: line.id, salesmanId: p.salesmanId, day: p.day, cashPaise: p.cashPaise, expensesPaise: p.expensesPaise, otherPaise: p.otherPaise, cashCollections: p.cash.length },
    })
  }
  return { counted }
}
