// The shop's banks (Master → Banks; owner, 24 Nov 2026, migration 0019). Server only. Each bank's
// statement is uploaded in Payments → Bank statement. The daily cash / bank slips of 0019 were taken
// out on 6 Dec 2026 (the bank statement is the bank book; salesmen's cash comes in through their day
// sheets); old slips stay in the database. A bank's short name is stored in "slipPrefix".

import { sql } from 'drizzle-orm'
import type { Actor, DbOrTx, Tx } from '@/lib/db/types'
import { audit } from '@/lib/audit'

export interface BankAccount {
  id: number; name: string; shortName: string; accountNo: string; ifsc: string; branch: string; note: string; active: boolean
}

const SHORT = /^[A-Za-z0-9/-]{1,12}$/

/** The shop's banks: all, or only active ones. 1 query. */
export async function listBanks(db: DbOrTx, o: { activeOnly?: boolean } = {}): Promise<BankAccount[]> {
  const rows = (await db.execute<Record<string, string | number | boolean>>(sql`
    SELECT id, name, "slipPrefix", "accountNo", ifsc, branch, note, active FROM bank_accounts
    WHERE NOT ${o.activeOnly === true} OR active
    ORDER BY active DESC, name`)).rows
  return rows.map((r) => ({
    id: Number(r.id), name: String(r.name), shortName: String(r.slipPrefix), accountNo: String(r.accountNo), ifsc: String(r.ifsc),
    branch: String(r.branch), note: String(r.note), active: Boolean(r.active),
  }))
}

/** Add or edit a bank. 1 transaction, 1 statement + audit. */
export async function saveBank(tx: Tx, actor: Actor, raw: unknown): Promise<BankAccount[]> {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const t = (k: string, max: number) => String(r[k] ?? '').trim().slice(0, max)
  const id = r.id == null || r.id === '' ? null : Number(r.id)
  const name = t('name', 80), shortName = t('shortName', 12).toUpperCase()
  if (!name) throw new Error('Type the bank\'s name.')
  if (!SHORT.test(shortName)) throw new Error('Short name: up to 12 letters or digits (e.g. SBI).')
  const fields = { name, shortName, accountNo: t('accountNo', 30), ifsc: t('ifsc', 20).toUpperCase(), branch: t('branch', 60), note: t('note', 200), active: r.active !== false }
  if (fields.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(fields.ifsc)) throw new Error('IFSC should look like SBIN0001234.')
  let bankId = id
  try {
    if (bankId == null) {
      bankId = Number((await tx.execute<{ id: number }>(sql`
        INSERT INTO bank_accounts (name, "slipPrefix", "accountNo", ifsc, branch, note, active, "updatedByName")
        VALUES (${fields.name}, ${fields.shortName}, ${fields.accountNo}, ${fields.ifsc}, ${fields.branch}, ${fields.note}, ${fields.active}, ${actor.name})
        RETURNING id`)).rows[0].id)
    } else {
      const u = await tx.execute(sql`
        UPDATE bank_accounts SET name = ${fields.name}, "slipPrefix" = ${fields.shortName}, "accountNo" = ${fields.accountNo}, ifsc = ${fields.ifsc},
          branch = ${fields.branch}, note = ${fields.note}, active = ${fields.active}, "updatedAt" = now(), "updatedByName" = ${actor.name}
        WHERE id = ${bankId}`)
      if (!u.rowCount) throw new Error('Bank not found.')
    }
  } catch (e) {
    const m = String((e as { cause?: Error }).cause?.message ?? (e as Error).message)
    if (/bank_accounts_name_unique/.test(m)) throw new Error(`A bank named "${name}" already exists.`)
    if (/bank_accounts_prefix_unique/.test(m)) throw new Error(`The short name "${shortName}" is already used by another bank.`)
    throw e
  }
  await audit(tx, { actor, action: id == null ? 'bank.created' : 'bank.updated', entityType: 'bank_account', entityId: bankId!, after: fields })
  return listBanks(tx)
}
