import { NextResponse } from 'next/server'
import { AuthError, getSessionUser } from '@/lib/authz'
import { hasPermission } from '@/lib/permissions'
import { db, withDbRetry } from '@/lib/db'
import { pdfLines } from '@/lib/old-erp/pdf-lines'
import { fileKind, parseLedger, parseRegister, type Ledger, type Register } from '@/lib/old-erp/parse'
import { checkOldErp, oldBillsFrom, type CheckResult } from '@/lib/old-erp/compare'
import { billsForOldErpCheck } from '@/lib/old-erp/query'
import { buildOldErpWorkbook } from '@/lib/old-erp/excel'

// POST /api/old-erp-check (Reports → Old ERP check; owner, 15 Dec 2026). Form field "files": the old
// software's sales register PDF (needed) and its ledger PDF (optional: totals, discount, GST, returns).
// Reads both, loads the production bills of those dates (1 query) and compares. Nothing is saved.
// A route, not a server action: actions are capped at 1 MB and a month's ledger is larger.

export const maxDuration = 60

/** Vercel accepts request bodies up to 4.5 MB. */
const MAX_BYTES = 4_400_000

export interface OldErpCheckResponse { result: CheckResult; xlsx: string; fileName: string }

const bad = (error: string) => NextResponse.json({ error }, { status: 400 })
const shift = (d: string, n: number) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10)

export async function POST(req: Request) {
  try {
    const u = await getSessionUser()
    if (!u) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!hasPermission(u.roles, 'reports.sales')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    const form = await req.formData().catch(() => null)
    const files = (form?.getAll('files') ?? []).filter((f): f is File => f instanceof File && f.size > 0)
    if (!files.length) return bad('Choose the sales register PDF (and the ledger PDF) exported from the old software.')
    if (files.length > 2) return bad('Choose at most two files: the sales register and the ledger.')
    if (files.reduce((s, f) => s + f.size, 0) > MAX_BYTES) return bad('The files are too large together (limit 4.4 MB). Export a shorter period.')

    let register: Register | null = null, ledger: Ledger | null = null
    for (const f of files) {
      const bytes = new Uint8Array(await f.arrayBuffer())
      if (String.fromCharCode(...bytes.slice(0, 5)) !== '%PDF-') return bad(`${f.name} is not a PDF.`)
      let lines: string[]
      try { lines = await pdfLines(bytes) } catch (e) {
        return bad(e instanceof Error && /pages \(limit/.test(e.message) ? e.message : `${f.name} could not be read. Export it again from the old software.`)
      }
      const kind = fileKind(lines)
      if (kind === 'register') { if (register) return bad('Both files are sales registers. Choose one register and the ledger.'); register = parseRegister(lines) }
      else if (kind === 'ledger') { if (ledger) return bad('Both files are ledgers. Choose one ledger and the sales register.'); ledger = parseLedger(lines) }
      else return bad(`${f.name} is not the old software's sales register ("Sales:- Bill Party+Deliverywise") or ledger ("LEDGER ACCOUNT").`)
    }
    if (!register) return bad('The sales register PDF is needed: it has the rate of every item ("Sales:- Bill Party+Deliverywise @Cost Rate Detail"). The ledger alone cannot show which item differs.')
    if (!register.period || !register.bills.length) return bad('No bills were found in the sales register. Export it again from the old software.')

    const { bills: old, warnings } = oldBillsFrom(register, ledger)
    if (!ledger) warnings.push('No ledger was given: bill totals, discount, GST and returns are not checked — only articles, pairs and rates.')
    const p = register.period
    // Production bills a few days either side, so a bill dated just outside the file still finds its pair.
    const prod = await withDbRetry(() => billsForOldErpCheck(db, shift(p.from, -10), shift(p.to, 10)))
    const result = checkOldErp(prod, old, p, { ledgerPeriod: ledger?.period ?? null, ledgerReturns: ledger?.docs ?? [], warnings })
    const buf = await buildOldErpWorkbook(result).xlsx.writeBuffer() as ArrayBuffer
    const body: OldErpCheckResponse = { result, xlsx: Buffer.from(buf).toString('base64'), fileName: `old ERP check ${p.from} to ${p.to}.xlsx` }
    return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    if (err instanceof AuthError) return NextResponse.json({ error: err.message }, { status: err.code === 'UNAUTHENTICATED' ? 401 : 403 })
    if (err instanceof Error && /More than \d+ bills/.test(err.message)) return bad(err.message)
    console.error('[/api/old-erp-check]', err)
    return NextResponse.json({ error: 'Could not check. Try again.' }, { status: 500 })
  }
}
