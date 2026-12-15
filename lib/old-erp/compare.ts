// Reports → Old ERP check: does every production bill exist in the old billing software, with the same
// articles, pairs and rates? Owner, 15 Dec 2026: production is the reference; the old software must be
// made to match it. Client-safe, no I/O — the route reads the PDFs and the bills, this compares.
//
// Matching (same rules as the hand checks of 5–14 Dec): same party (old code = retailers.partyCode, or
// the same name) and bill dates at most 6 days apart; one production bill may be two old bills or the
// other way round. Bills left over are looked for up to 10 days apart, then under any party with the
// same goods. Per matched bill, every article's pairs at each rate are compared; what differs becomes
// a step: ADD / REMOVE / change rate, plus discount, GST and anything the items do not explain.
//
// The sales register's "cost rate" is the line rate after the bill discount and with GST, and the
// bill's round off (or an extra discount) spread over its lines: 217 × 0.9525 × 1.05 = 217.03; a 0%
// discount bill with GST shows 700 as 735. So the production bill's own discount and GST are taken out
// first, then the old bill's remaining spread is measured against production, before rates are compared.

import { ratePaise, type TaxType } from '@/lib/billing/bill-totals'
import { aliasKeys, articleKey } from './articles'
import type { Ledger, OldPeriod, Register } from './parse'

export interface ProdLine { art: string; mrp: number; qty: number; disc: number }
export interface ProdBill {
  id: number
  billNo: string
  billDate: string
  party: string
  partyCode: string
  walkIn: boolean
  taxType: TaxType
  discountPct: number
  /** Paise, as saved on the bill. */
  grossPaise: number; discountPaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; roundOffPaise: number; totalPaise: number
  lines: ProdLine[]
}

export interface OldBill {
  no: string
  date: string
  party: string
  code: string
  lines: Array<{ item: string; qty: number; rate: number }>
  /** From the ledger; null when no ledger was given or the bill is outside its period. */
  totalPaise: number | null
  taxablePaise: number | null
  taxPaise: number | null
  gst: TaxType | null
}

export type StepKind = 'add' | 'remove' | 'rate' | 'discount' | 'gst' | 'check'
export interface Step {
  kind: StepKind
  /** Production article code (or the old name when production does not have it). */
  art: string
  /** How the old bill writes it, when different. */
  oldName: string
  pairs: number
  /** Rate per pair the old bill must have (production). */
  rate: number
  /** Rate per pair the old bill has now. */
  oldRate: number
  text: string
  /** Old − production, in paise, before bill discount and GST. 0 for notes. */
  effectPaise: number
}

export interface BillRef { no: string; date: string; party: string; code: string; pairs: number; totalPaise: number | null }
export type MatchStatus = 'same' | 'roundoff' | 'correct' | 'party-date'
export interface Match {
  prod: BillRef[]
  old: BillRef[]
  status: MatchStatus
  steps: Step[]
  notes: string[]
  /** Old − production total, paise; null without the ledger. */
  diffPaise: number | null
  daysApart: number
  prodItems: string
  oldItems: string
}
export interface EnterBill {
  bill: ProdBill
  pairs: number
  lines: Array<{ art: string; mrp: number; disc: number; rate: number; qty: number }>
  note: string
}
export interface OldOnly { ref: BillRef; items: string }
export interface OldReturn { no: string; date: string; party: string; code: string; pairs: number; amountPaise: number; items: string }

export interface CheckResult {
  period: OldPeriod
  ledgerPeriod: OldPeriod | null
  checked: number
  enter: EnterBill[]
  correct: Match[]
  partyDate: Match[]
  same: Match[]
  oldOnly: OldOnly[]
  returns: OldReturn[]
  warnings: string[]
}

// ── helpers ──────────────────────────────────────────────────────────────────

const days = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5)
export const dmy = (d: string) => d.split('-').reverse().join('/')
const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')
/** Same party name; the register cuts names at about 36 letters, so a long name may be a prefix. */
export function sameName(a: string, b: string): boolean {
  const x = norm(a), y = norm(b)
  if (!x || !y) return false
  if (x === y) return true
  const [s, l] = x.length < y.length ? [x, y] : [y, x]
  return s.length >= 24 && l.startsWith(s)
}
const rateOf = (l: ProdLine) => ratePaise(l.mrp, l.disc) / 100
const rupees = (paise: number) => `₹${Math.round(paise / 100).toLocaleString('en-IN')}`
const pairsText = (n: number) => `${n} pair${n === 1 ? '' : 's'}`
const GST_NAME: Record<TaxType, string> = { intra_state: 'CGST + SGST', inter_state: 'IGST', untaxed: 'no GST' }

type Agg = Map<string, number>
const addAgg = (a: Agg, k: string, q: number) => a.set(k, (a.get(k) ?? 0) + q)
const sumAgg = (a: Agg) => [...a.values()].reduce((s, v) => s + v, 0)
function prodAgg(ps: ProdBill[]): Agg { const a: Agg = new Map(); for (const p of ps) for (const l of p.lines) addAgg(a, articleKey(l.art), l.qty); return a }
function oldAgg(os: OldBill[], alias?: Map<string, string>): Agg {
  const a: Agg = new Map()
  for (const o of os) for (const l of o.lines) { const k = articleKey(l.item); addAgg(a, alias?.get(k) ?? k, l.qty) }
  return a
}
/** Share of pairs that agree, 0–1. */
function overlap(pa: Agg, oa: Agg): number {
  let s = 0
  for (const [k, v] of pa) s += Math.min(v, oa.get(k) ?? 0)
  return s / Math.max(sumAgg(pa), sumAgg(oa), 1)
}
function aliasFor(ps: ProdBill[], os: OldBill[]) { return aliasKeys(prodAgg(ps).keys(), oldAgg(os).keys()) }
const fit = (ps: ProdBill[], os: OldBill[]) => overlap(prodAgg(ps), oldAgg(os, aliasFor(ps, os)))
const oldGoodsPaise = (o: OldBill) => Math.round(o.lines.reduce((s, l) => s + l.rate * l.qty, 0) * 100)
const ref = (b: ProdBill): BillRef => ({ no: b.billNo, date: b.billDate, party: b.party, code: b.partyCode, pairs: b.lines.reduce((s, l) => s + l.qty, 0), totalPaise: b.totalPaise })
const oldRef = (o: OldBill): BillRef => ({ no: o.no, date: o.date, party: o.party, code: o.code, pairs: o.lines.reduce((s, l) => s + l.qty, 0), totalPaise: o.totalPaise })
const prodItemsText = (ps: ProdBill[]) => ps.flatMap((p) => p.lines).map((l) => `${l.art} ${rateOf(l)}×${l.qty}`).join(', ')
const oldItemsText = (os: OldBill[]) => os.flatMap((o) => o.lines).map((l) => `${l.item} ${Math.round(l.rate)}×${l.qty}`).join(', ')

export function stepText(s: Step): string {
  const name = s.oldName && norm(s.oldName) !== norm(s.art) ? `${s.art} (old: ${s.oldName})` : s.art
  switch (s.kind) {
    case 'add': return `ADD ${name} · ${pairsText(s.pairs)} · rate ${s.rate}`
    case 'remove': return `REMOVE ${name} · ${pairsText(s.pairs)} · rate ${s.oldRate}`
    case 'rate': return `CHANGE ${name} · ${pairsText(s.pairs)} · rate ${s.oldRate} → ${s.rate}`
    default: return s.text
  }
}

// ── old bills: register lines + ledger code, total and GST ───────────────────

export function oldBillsFrom(register: Register, ledger: Ledger | null): { bills: OldBill[]; warnings: string[] } {
  const warnings: string[] = []
  const sales = new Map((ledger?.docs ?? []).filter((d) => d.kind === 'sale').map((d) => [d.no, d]))
  const codeOfName = (name: string) => ledger?.parties.find((p) => sameName(p.name, name))?.code ?? ''
  const bills = register.bills.map((b): OldBill => {
    const d = sales.get(b.no)
    const t = ledger?.tax[b.no]
    const taxPaise = t ? Math.round((t.cgst + t.sgst + t.igst) * 100) : null
    return {
      no: b.no, date: b.date, party: b.party, code: d?.code ?? codeOfName(b.party), lines: b.lines,
      totalPaise: d ? Math.round(d.amount * 100) : null,
      taxablePaise: t ? Math.round(t.taxable * 100) : null,
      taxPaise,
      gst: t ? (t.igst > 0 ? 'inter_state' : t.cgst + t.sgst > 0 ? 'intra_state' : 'untaxed') : null,
    }
  })
  if (ledger) {
    const inRegister = new Set(register.bills.map((b) => b.no))
    const lp = ledger.period
    const missing = [...sales.values()].filter((d) => !inRegister.has(d.no) && (!register.period || (d.date >= register.period.from && d.date <= register.period.to)))
    if (missing.length) warnings.push(`${missing.length} sale bill(s) in the ledger are not in the sales register: ${missing.slice(0, 10).map((d) => d.no).join(', ')}${missing.length > 10 ? ' …' : ''}.`)
    if (lp && register.period && (lp.from > register.period.from || lp.to < register.period.to))
      warnings.push(`The ledger covers ${dmy(lp.from)}–${dmy(lp.to)} and the sales register ${dmy(register.period.from)}–${dmy(register.period.to)}: totals, discount and GST are checked only for bills inside the ledger's dates.`)
  }
  return { bills, warnings }
}

// ── one matched bill: what is different ────────────────────────────────────

function median(v: number[]): number { const s = [...v].sort((a, b) => a - b); const m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 1 }

export function differences(ps: ProdBill[], os: OldBill[]): { steps: Step[]; diffPaise: number | null } {
  const alias = aliasFor(ps, os)
  const pLines = ps.flatMap((p) => p.lines.map((l) => ({ ...l, key: articleKey(l.art), rate: rateOf(l) })))
  const oLines = os.flatMap((o) => o.lines.map((l) => { const k = articleKey(l.item); return { ...l, key: alias.get(k) ?? k } }))
  const prodRates = new Map<string, typeof pLines>()
  for (const l of pLines) prodRates.set(l.key, [...(prodRates.get(l.key) ?? []), l])
  const nearest = (key: string, cost: number) => (prodRates.get(key) ?? []).reduce<(typeof pLines)[number] | null>((b, l) => (!b || Math.abs(l.rate - cost) < Math.abs(b.rate - cost) ? l : b), null)
  const steps: Step[] = []
  const p0 = ps[0]
  const prodDisc = [...new Set(pLines.map((l) => l.disc))]
  const g = p0.taxType === 'untaxed' ? 0 : 0.05
  const D = 1 - p0.discountPct / 100
  // Cost rate → rate: take out the bill discount and GST (as on the production bill).
  for (const l of oLines) l.rate = l.rate / (D * (1 + g))

  // The old bill's spread: rate ÷ production rate, typically 1.000–1.001. It is the ratio most lines
  // agree on (within 0.3%) — at least two lines and half of them; otherwise none (a changed line on a
  // short bill must not look like a discount on the whole bill).
  const ratios = oLines.map((l) => { const n = nearest(l.key, l.rate); return n && n.rate > 0 ? l.rate / n.rate : null }).filter((v): v is number => v != null)
  const groups = ratios.map((r) => ratios.filter((x) => Math.abs(x / r - 1) <= 0.003))
  const top = groups.reduce<number[]>((b, g) => (g.length > b.length || (g.length === b.length && Math.abs(median(g) - 1) < Math.abs(median(b) - 1)) ? g : b), [])
  let k = top.length >= Math.max(2, Math.ceil(ratios.length / 2)) ? median(top) : 1
  let itemDisc: number | null = null
  if (Math.abs(k - 1) > 0.01) {
    // Every rate lower or higher: a different item discount (e.g. 40% for 30%), or an extra discount.
    let best = { x: -1, hits: 0 }
    for (let x = 0; x <= 60; x += 0.5) {
      if (prodDisc.length === 1 && x === prodDisc[0]) continue
      const hits = oLines.filter((l) => (prodRates.get(l.key) ?? []).some((p) => Math.abs(l.rate - ratePaise(p.mrp, x) / 100) <= 0.6 + l.rate * 0.002)).length
      if (hits > best.hits) best = { x, hits }
    }
    if (best.hits >= Math.max(1, Math.ceil(oLines.length * 0.8))) { itemDisc = best.x; k = 1 }
  }
  if (itemDisc == null && Math.abs(k - 1) > 0.003) {
    const extra = Math.round(oLines.reduce((s, l) => s + (l.rate - l.rate / k) * l.qty, 0) * 100)
    steps.push({ kind: 'discount', art: '', oldName: '', pairs: 0, rate: 0, oldRate: 0, effectPaise: extra,
      text: `Every rate on the old bill is about ${Math.abs((k - 1) * 100).toFixed(1)}% ${k < 1 ? 'lower' : 'higher'} than production (${rupees(Math.abs(extra))} on the whole bill) — the old bill has an extra ${k < 1 ? 'discount' : 'charge'}. Take it off.` })
  }
  const oldRate = (cost: number) => Math.round(cost / k)

  // Pairs at each rate, per article.
  const keys = new Set([...pLines.map((l) => l.key), ...oLines.map((l) => l.key)])
  for (const key of keys) {
    const P = new Map<number, { qty: number; art: string }>(), O = new Map<number, { qty: number; name: string }>()
    for (const l of pLines) if (l.key === key) { const e = P.get(l.rate) ?? { qty: 0, art: l.art }; e.qty += l.qty; P.set(l.rate, e) }
    for (const l of oLines) if (l.key === key) { const r = oldRate(l.rate); const e = O.get(r) ?? { qty: 0, name: l.item }; e.qty += l.qty; O.set(r, e) }
    for (const [r, e] of P) { const o = O.get(r); if (!o) continue; const c = Math.min(e.qty, o.qty); e.qty -= c; o.qty -= c }
    const prodLeft = [...P].filter(([, e]) => e.qty > 0).sort((a, b) => a[0] - b[0]).map(([r, e]) => ({ r, ...e }))
    const oldLeft = [...O].filter(([, e]) => e.qty > 0).sort((a, b) => a[0] - b[0]).map(([r, e]) => ({ r, ...e }))
    const art = pLines.find((l) => l.key === key)?.art ?? oldLeft[0]?.name ?? key
    const oldName = oLines.find((l) => l.key === key)?.item ?? ''
    // Same article at a different rate first, then pairs one side does not have.
    while (prodLeft.length && oldLeft.length) {
      const p = prodLeft[0], o = oldLeft[0], n = Math.min(p.qty, o.qty)
      steps.push({ kind: 'rate', art: p.art, oldName: o.name, pairs: n, rate: p.r, oldRate: o.r, text: '', effectPaise: (o.r - p.r) * n * 100 })
      p.qty -= n; o.qty -= n
      if (!p.qty) prodLeft.shift()
      if (!o.qty) oldLeft.shift()
    }
    for (const p of prodLeft) steps.push({ kind: 'add', art: p.art, oldName, pairs: p.qty, rate: p.r, oldRate: 0, text: '', effectPaise: -p.r * p.qty * 100 })
    for (const o of oldLeft) steps.push({ kind: 'remove', art: pLines.some((l) => l.key === key) ? art : o.name, oldName: o.name, pairs: o.qty, rate: 0, oldRate: o.r, text: '', effectPaise: o.r * o.qty * 100 })
  }
  if (itemDisc != null && steps.some((s) => s.kind === 'rate'))
    steps.unshift({ kind: 'discount', art: '', oldName: '', pairs: 0, rate: 0, oldRate: 0, effectPaise: 0,
      text: `Item discount: the old bill has ${itemDisc}%, production ${prodDisc.join('% / ')}%. Change the rates below.` })

  // Bill totals, discount and GST: only when the ledger has every old bill.
  if (os.some((o) => o.totalPaise == null)) return { steps: steps.map((s) => ({ ...s, text: stepText(s) })), diffPaise: null }
  const prodTotal = ps.reduce((s, p) => s + p.totalPaise, 0)
  const oldTotal = os.reduce((s, o) => s + (o.totalPaise ?? 0), 0)
  const diff = oldTotal - prodTotal
  const oldGst = [...new Set(os.map((o) => o.gst))]
  const itemsEffect = steps.reduce((s, x) => s + x.effectPaise, 0) * D * (1 + g)
  let explained = false
  if (oldGst.length === 1 && oldGst[0] && oldGst[0] !== p0.taxType) {
    steps.push({ kind: 'gst', art: '', oldName: '', pairs: 0, rate: 0, oldRate: 0, effectPaise: 0,
      text: `GST: the old bill has ${GST_NAME[oldGst[0]]}, production has ${GST_NAME[p0.taxType]}.` })
    explained = true
  }
  // Bill discount: the old taxable against the old goods at production's discount.
  const oldTaxable = os.reduce((s, o) => s + (o.taxablePaise ?? 0), 0)
  const oldGoods = oLines.reduce((s, l) => s + oldRate(l.rate) * l.qty * 100, 0) + steps.filter((s) => s.kind === 'discount').reduce((s, x) => s + x.effectPaise, 0)
  if (oldGoods > 0 && oldTaxable > 0 && Math.abs(oldTaxable - oldGoods * D) > 100 * (os.length + 1)) {
    const raw = (1 - oldTaxable / oldGoods) * 100
    // Taxable is in whole rupees, so a small bill's % is a little off: show the usual % it is near.
    const pct = [0, 2, 2.5, 3, 4, 4.75, 5, 5.25, 6, 7, 7.5, 8, 10].find((c) => Math.abs(raw - c) <= 0.15) ?? Math.round(raw * 100) / 100
    if (Math.abs(pct - p0.discountPct) >= 0.1) {
      steps.push({ kind: 'discount', art: '', oldName: '', pairs: 0, rate: 0, oldRate: 0, effectPaise: 0,
        text: `Bill discount: the old bill has ${pct}%, production ${p0.discountPct}%.` })
      explained = true
    }
  }
  const left = diff - itemsEffect
  if (!explained && Math.abs(left) > 100 * (os.length + ps.length) + 50)
    steps.push({ kind: 'check', art: '', oldName: '', pairs: 0, rate: 0, oldRate: 0, effectPaise: 0,
      text: `${rupees(Math.abs(left))} of the difference is not explained by the items: compare the totals, discount, GST and round off with the production bill.` })
  return { steps: steps.map((s) => ({ ...s, text: stepText(s) })), diffPaise: diff }
}

// ── the whole check ──────────────────────────────────────────────────────────

const PRIMARY_DAYS = 6
const LATE_DAYS = 10

export function checkOldErp(prodAll: ProdBill[], old: OldBill[], period: OldPeriod, opts: { ledgerPeriod?: OldPeriod | null; ledgerReturns?: Ledger['docs']; warnings?: string[] } = {}): CheckResult {
  const warnings = [...(opts.warnings ?? [])]
  const inPeriod = (d: string) => d >= period.from && d <= period.to
  const prod = [...prodAll].sort((a, b) => a.billDate.localeCompare(b.billDate) || a.billNo.localeCompare(b.billNo, undefined, { numeric: true }))
  const sameParty = (p: ProdBill, o: OldBill) => !p.walkIn && ((!!p.partyCode && p.partyCode === o.code) || sameName(p.party, o.party))
  const samePartyProd = (a: ProdBill, b: ProdBill) => !a.walkIn && !b.walkIn && (a.partyCode ? a.partyCode === b.partyCode : sameName(a.party, b.party))

  // 1. Same party, ≤ 6 days: 1↔1, one production bill = two old bills, two production bills = one old.
  type Option = { ps: ProdBill[]; os: OldBill[]; score: number }
  const opts1: Option[] = []
  const consider = (ps: ProdBill[], os: OldBill[]) => {
    const ov = fit(ps, os)
    if (ov < 0.3) return
    const gap = Math.max(...os.flatMap((o) => ps.map((p) => Math.abs(days(o.date, p.billDate)))))
    if (gap > PRIMARY_DAYS) return
    if (os.length === 2 && os.some((o) => fit(ps, [o]) >= ov)) return
    if (ps.length === 2 && ps.some((p) => fit([p], os) >= ov)) return
    if ((os.length === 2 || ps.length === 2) && ov < 0.8) return
    const pt = ps.reduce((s, p) => s + p.grossPaise, 0), ot = os.reduce((s, o) => s + oldGoodsPaise(o), 0)
    opts1.push({ ps, os, score: ov * 100 - (os.length + ps.length - 2) * 3 - Math.min(Math.abs(ot - pt) / Math.max(pt, 1), 1) * 5 - gap * 0.2 })
  }
  for (const p of prod) {
    const C = old.filter((o) => sameParty(p, o) && Math.abs(days(o.date, p.billDate)) <= PRIMARY_DAYS)
    C.forEach((o) => consider([p], [o]))
    for (let i = 0; i < C.length; i++) for (let j = i + 1; j < C.length; j++) consider([p], [C[i], C[j]])
  }
  for (let i = 0; i < prod.length; i++) for (let j = i + 1; j < prod.length; j++) {
    const a = prod[i], b = prod[j]
    if (!samePartyProd(a, b) || Math.abs(days(a.billDate, b.billDate)) > PRIMARY_DAYS) continue
    old.filter((o) => sameParty(a, o)).forEach((o) => consider([a, b], [o]))
  }
  opts1.sort((a, b) => b.score - a.score)
  const usedP = new Set<number>(), usedO = new Set<string>()
  const found: Array<{ ps: ProdBill[]; os: OldBill[]; notes: string[] }> = []
  const take = (ps: ProdBill[], os: OldBill[], notes: string[]) => { found.push({ ps, os, notes }); ps.forEach((p) => usedP.add(p.id)); os.forEach((o) => usedO.add(o.no)) }
  for (const x of opts1) if (!x.ps.some((p) => usedP.has(p.id)) && !x.os.some((o) => usedO.has(o.no))) take(x.ps, x.os, [])

  // 2. Same party, 7–10 days apart; then any party (or a walk-in) with the same goods and amount.
  const late: Array<{ p: ProdBill; o: OldBill; ov: number; party: boolean }> = []
  for (const p of prod) {
    if (usedP.has(p.id)) continue
    for (const o of old) {
      if (usedO.has(o.no)) continue
      const gap = Math.abs(days(o.date, p.billDate))
      if (gap > LATE_DAYS) continue
      const ov = fit([p], [o])
      if (sameParty(p, o)) { if (gap > PRIMARY_DAYS && ov >= 0.6) late.push({ p, o, ov, party: true }) }
      else if (ov >= 0.9 && Math.abs(oldGoodsPaise(o) - p.grossPaise) <= Math.max(300, p.grossPaise * 0.02)) late.push({ p, o, ov, party: false })
    }
  }
  late.sort((a, b) => b.ov - a.ov || Number(b.party) - Number(a.party))
  for (const x of late) {
    if (usedP.has(x.p.id) || usedO.has(x.o.no)) continue
    const gap = days(x.o.date, x.p.billDate)
    const notes: string[] = []
    if (!x.party) notes.push(x.p.walkIn ? `Walk-in bill: the old bill is under “${x.o.party}”.` : `The old bill is under another party: “${x.o.party}”${x.o.code ? ` (${x.o.code})` : ''}; production has “${x.p.party}”${x.p.partyCode ? ` (${x.p.partyCode})` : ''}. Decide which party is right.`)
    if (Math.abs(gap) > PRIMARY_DAYS) notes.push(`Dates: old ${dmy(x.o.date)}, production ${dmy(x.p.billDate)} (${Math.abs(gap)} days apart).`)
    take([x.p], [x.o], notes)
  }

  // 3. Results.
  const correct: Match[] = [], partyDate: Match[] = [], same: Match[] = []
  for (const f of found) {
    if (!f.ps.some((p) => inPeriod(p.billDate)) && !f.os.some((o) => inPeriod(o.date))) continue
    const { steps, diffPaise } = differences(f.ps, f.os)
    const roundTol = 100 * (f.os.length + f.ps.length)
    const status: MatchStatus = steps.length ? 'correct' : f.notes.length ? 'party-date' : diffPaise == null || diffPaise === 0 ? 'same' : Math.abs(diffPaise) <= roundTol ? 'roundoff' : 'correct'
    const m: Match = {
      prod: f.ps.map(ref), old: f.os.map(oldRef), status, steps, notes: f.notes, diffPaise,
      daysApart: Math.max(...f.os.flatMap((o) => f.ps.map((p) => Math.abs(days(o.date, p.billDate))))),
      prodItems: prodItemsText(f.ps), oldItems: oldItemsText(f.os),
    }
    ;(status === 'correct' ? correct : status === 'party-date' ? partyDate : same).push(m)
  }
  const enter: EnterBill[] = prod.filter((p) => !usedP.has(p.id) && inPeriod(p.billDate)).map((p) => {
    const rows = new Map<string, EnterBill['lines'][number]>()
    for (const l of p.lines) {
      const key = `${l.art}|${l.mrp}|${l.disc}`
      const r = rows.get(key) ?? { art: l.art, mrp: l.mrp, disc: l.disc, rate: rateOf(l), qty: 0 }
      r.qty += l.qty
      rows.set(key, r)
    }
    const near = days(p.billDate, period.from) < PRIMARY_DAYS
    return { bill: p, pairs: p.lines.reduce((s, l) => s + l.qty, 0), lines: [...rows.values()],
      note: near ? `Dated near the start of the old file (${dmy(period.from)}): the old bill may be dated before it. Check before entering.` : '' }
  })
  // Old bills from before the first production bill are not "missing" from production.
  const firstProd = prod.find((p) => p.billDate >= period.from)?.billDate ?? period.to
  const oldOnly = old.filter((o) => !usedO.has(o.no) && inPeriod(o.date) && o.date >= firstProd).sort((a, b) => Number(a.no) - Number(b.no))
    .map((o) => ({ ref: oldRef(o), items: oldItemsText([o]) }))
  const returns = (opts.ledgerReturns ?? []).filter((d) => d.kind === 'return').map((d) => ({
    no: d.no, date: d.date, party: d.party, code: d.code, pairs: d.items.reduce((s, i) => s + i.qty, 0), amountPaise: Math.round(d.amount * 100),
    items: d.items.map((i) => `${i.item}×${i.qty}`).join(', '),
  }))
  if (firstProd > period.from) warnings.push(`Old bills dated before the first production bill (${dmy(firstProd)}) are not listed.`)
  const after = prodAll.filter((p) => p.billDate > period.to).length
  if (after) warnings.push(`${after} production bill(s) dated after ${dmy(period.to)} are not checked (the old file ends there).`)
  const byDate = (a: Match, b: Match) => a.prod[0].date.localeCompare(b.prod[0].date) || a.prod[0].no.localeCompare(b.prod[0].no, undefined, { numeric: true })
  return {
    period, ledgerPeriod: opts.ledgerPeriod ?? null,
    checked: prod.filter((p) => inPeriod(p.billDate)).length,
    enter, correct: correct.sort(byDate), partyDate: partyDate.sort(byDate), same: same.sort(byDate), oldOnly, returns, warnings,
  }
}
