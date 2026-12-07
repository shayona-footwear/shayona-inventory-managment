'use client'

// Payments → Returns (owner, 7 Dec 2026): pairs a party sends back. Scan each box; it finds its own
// bill and party (1 query per scan, no choosing first). One return = one party; boxes from several of
// its bills are fine. Save = one goods-return credit note per bill, in one transaction: the pairs go
// back into stock and the party's balance comes down (lib/payments/credit-notes.ts createReturnNotes).
// A retry never saves twice (each bill keeps its clientId until the return is saved or cleared).

import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { useListKeys } from '@/lib/shortcuts/list'
import { formatRs, TAX_TYPE_SHORT } from '@/lib/billing/bill-amounts'
import { computeBillTotals, ratesBp } from '@/lib/billing/bill-totals'
import { playAlreadyScanned, playScanOk, playWrongPair } from '@/lib/scan-sound'
import { findReturnBoxAction, getCreditNotePrint, saveReturnAction } from '@/app/actions/payments'
import type { CreditNoteRow, FoundReturnBox } from '@/lib/payments/credit-notes'
import { dayText, istToday, printCreditNote } from './print'

const inputCls = 'mt-1 h-11 w-full rounded-xl border border-border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring'
const REASONS = ['Damaged', 'Wrong goods sent', 'Not ordered', 'Size problem', 'Not selling']

function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** A scan on screen: shown at once as "Checking…", then filled in (or taken off with a message). */
interface Item { key: string; raw: string; box: FoundReturnBox | null }
interface Group { saleBillId: number; billNo: string; billDate: string; taxType: FoundReturnBox['taxType']; boxes: FoundReturnBox[]; totalPaise: number }
interface Saved { partyName: string; balancePaise: number; notes: Array<{ id: number; noteNo: string; billNo: string; pairs: number; totalPaise: number }> }

export function ReturnsTab({ onChanged }: { onChanged: () => void }) {
  const [items, setItemsState] = useState<Item[]>([])
  // The list is also kept in a ref, changed at once, so scan answers that arrive together see each other.
  const itemsRef = useRef<Item[]>([])
  const setItems = (next: Item[] | ((p: Item[]) => Item[])) => {
    itemsRef.current = typeof next === 'function' ? next(itemsRef.current) : next
    setItemsState(itemsRef.current)
  }
  const [scan, setScan] = useState('')
  const [date, setDate] = useState(istToday())
  const [reason, setReason] = useState('')
  const [err, setErr] = useState('')
  const [saved, setSaved] = useState<Saved | null>(null)
  const [busy, start] = useTransition()
  const [reload, setReload] = useState(0)
  /** Each bill's note id for this return, so a retry after a lost answer saves once. */
  const clientIds = useRef(new Map<number, string>())
  const scanRef = useRef<HTMLInputElement>(null)
  const seq = useRef(0)

  const boxes = items.flatMap((i) => (i.box ? [i.box] : []))
  const checking = items.length - boxes.length
  const party = boxes[0] ? { id: boxes[0].retailerId, name: boxes[0].partyName } : null

  const groups = useMemo<Group[]>(() => {
    const m = new Map<number, FoundReturnBox[]>()
    for (const b of boxes) { const g = m.get(b.saleBillId); if (g) g.push(b); else m.set(b.saleBillId, [b]) }
    return [...m.values()].map((bs) => {
      const b0 = bs[0]
      // Same sum as the server: rows by article + MRP + the % each was sold at, at the bill's rates.
      const rows = new Map<string, { mrp: number; qty: number; disc: number }>()
      for (const b of bs) { const k = `${b.articleCode}__${b.mrp}__${b.disc}`; const c = rows.get(k); if (c) c.qty++; else rows.set(k, { mrp: b.mrp, qty: 1, disc: b.disc }) }
      const t = computeBillTotals([...rows.values()], b0.lineDiscPct, b0.taxType, ratesBp(b0.rates))
      return { saleBillId: b0.saleBillId, billNo: b0.billNo, billDate: b0.billDate, taxType: b0.taxType, boxes: bs, totalPaise: t.grandTotalPaise }
    })
  }, [items])
  const totalPaise = groups.reduce((s, g) => s + g.totalPaise, 0)

  function addScan() {
    const raw = scan.trim()
    if (!raw) return
    setScan(''); setErr(''); setSaved(null)
    if (itemsRef.current.some((i) => i.raw === raw)) { playAlreadyScanned(); setErr('This box is already scanned on this return.'); return }
    const key = `s${++seq.current}`
    setItems((p) => [...p, { key, raw, box: null }])
    const drop = () => setItems((p) => p.filter((i) => i.key !== key))
    findReturnBoxAction(raw)
      .then((box) => {
        const cur = itemsRef.current
        if (!cur.some((i) => i.key === key)) return // cleared meanwhile
        if (cur.some((i) => i.box?.dedupeKey === box.dedupeKey)) { drop(); playAlreadyScanned(); setErr('This box is already scanned on this return.'); return }
        const first = cur.find((i) => i.box)?.box
        if (first && first.retailerId !== box.retailerId) {
          drop(); playWrongPair()
          setErr(`This box was sold to ${box.partyName} (bill ${box.billNo}), not ${first.partyName}. Save this return first, then scan ${box.partyName}'s boxes.`)
          return
        }
        setItems((p) => p.map((i) => (i.key === key ? { ...i, box } : i)))
        playScanOk()
      })
      .catch((e) => { drop(); playWrongPair(); setErr(e instanceof Error ? e.message : 'Box not accepted.') })
    scanRef.current?.focus()
  }

  function clear() { setItems([]); setErr(''); clientIds.current = new Map(); scanRef.current?.focus() }

  const problem = !boxes.length ? 'Scan the boxes that came back.' : checking ? 'Checking the last box…' : !reason.trim() ? 'Type the reason.' : ''
  function save() {
    if (problem || !party) { setErr(problem); return }
    setErr('')
    const bills = groups.map((g) => {
      let id = clientIds.current.get(g.saleBillId)
      if (!id) { id = uuid(); clientIds.current.set(g.saleBillId, id) }
      return { clientId: id, saleBillId: g.saleBillId, boxes: g.boxes.map((b) => b.raw) }
    })
    start(async () => {
      try {
        const r = await saveReturnAction({ retailerId: party.id, noteDate: date, reason, bills })
        setSaved({
          partyName: party.name, balancePaise: r.party.balancePaise,
          notes: r.notes.map((n, i) => ({ id: n.creditNoteId, noteNo: n.noteNo, billNo: groups[i].billNo, pairs: n.totals.totalQty, totalPaise: n.totals.totalPaise })),
        })
        setItems([]); setReason(''); clientIds.current = new Map()
        setReload((n) => n + 1); onChanged()
      } catch (e) { setErr(e instanceof Error ? e.message : 'Not saved. Try again — it will not be saved twice.') }
    })
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Pairs a party sends back. Scan each box: it finds its own bill and party. Saving makes a credit note for each bill, puts the pairs back into stock and lowers what the party owes.</p>

      {saved && (
        <div role="status" className="space-y-2 rounded-2xl border border-emerald-300 bg-emerald-50 p-4 dark:border-emerald-800 dark:bg-emerald-950/30">
          <p className="text-sm text-emerald-900 dark:text-emerald-200">
            {'Return saved for '}<b data-no-translate>{saved.partyName}</b>{`. Balance now ${formatRs(saved.balancePaise)}.`}
          </p>
          <ul className="space-y-1">
            {saved.notes.map((n) => (
              <li key={n.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono font-semibold">{n.noteNo}</span>
                <span className="text-muted-foreground">{`bill ${n.billNo} · ${pairsText(n.pairs)} · ${formatRs(n.totalPaise)}`}</span>
                <button type="button" onClick={() => void printNote(n.id)} className="ml-auto rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-semibold hover:bg-muted">Print</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <section className="space-y-3 rounded-2xl border border-border bg-card p-4">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
          <label className="block text-xs font-medium text-muted-foreground">Scan each box that came back
            <input ref={scanRef} value={scan} onChange={(e) => setScan(e.target.value)} autoFocus autoComplete="off" spellCheck={false}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addScan() } }}
              placeholder="Scan a box, or type its code + Enter" className={`${inputCls} font-mono`} />
          </label>
          <label className="block text-xs font-medium text-muted-foreground">Date
            <input type="date" value={date} max={istToday()} onChange={(e) => setDate(e.target.value)} className={inputCls} />
          </label>
        </div>
        {err && <p role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300">{err}</p>}

        {items.length > 0 && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <p className="flex-1 text-sm">{'Party: '}<b data-no-translate>{party?.name ?? '…'}</b>
                <span className="text-muted-foreground">{` · ${pairsText(boxes.length)}${checking ? ` · checking ${checking}…` : ''}`}</span></p>
              <button type="button" onClick={clear} className="h-9 rounded-lg border border-border px-3 text-xs font-semibold hover:bg-muted">Clear all</button>
            </div>
            {groups.map((g) => (
              <div key={g.saleBillId} className="overflow-hidden rounded-xl border border-border">
                <div className="flex flex-wrap items-center gap-2 bg-muted/30 px-3 py-2 text-xs">
                  <span className="font-mono font-semibold">{`Bill ${g.billNo}`}</span>
                  <span className="text-muted-foreground">{`${dayText(g.billDate)} · ${TAX_TYPE_SHORT[g.taxType]}`}</span>
                  <span className="ml-auto font-semibold tabular-nums">{`${pairsText(g.boxes.length)} · ${formatRs(g.totalPaise)}`}</span>
                </div>
                <ul className="divide-y divide-border text-sm">
                  {g.boxes.map((b) => (
                    <li key={b.dedupeKey} className="flex items-center gap-2 px-3 py-1.5">
                      <span className="flex-1 truncate font-mono text-xs" data-no-translate>{b.articleCode}{b.colourCode ? ` · ${b.colourCode}` : ''}{b.sizeLabel ? ` · size ${b.sizeLabel}` : ''}</span>
                      <span className="text-xs tabular-nums">{`MRP ₹${b.mrp.toFixed(2)}`}</span>
                      <button type="button" onClick={() => setItems((p) => p.filter((i) => i.box?.dedupeKey !== b.dedupeKey))} className="text-xs font-semibold text-red-600 hover:underline">Remove</button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {checking > 0 && <p className="text-xs text-muted-foreground">{`Checking ${checking} box${checking > 1 ? 'es' : ''}…`}</p>}
            <label className="block text-xs font-medium text-muted-foreground">Reason
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} list="ret-reasons" className={inputCls} placeholder="e.g. Damaged" />
              <datalist id="ret-reasons">{REASONS.map((r) => <option key={r} value={r} />)}</datalist>
            </label>
            <div>
              <button type="button" data-primary onClick={save} disabled={busy || !!problem} className="h-12 w-full rounded-xl bg-primary text-sm font-bold text-primary-foreground disabled:opacity-50">
                {busy ? 'Saving…' : `Take back ${pairsText(boxes.length)} · credit ${formatRs(totalPaise)}`}
              </button>
              {problem && <p className="mt-1 text-center text-[11px] text-muted-foreground">{problem}</p>}
              {groups.length > 1 && <p className="mt-1 text-center text-[11px] text-muted-foreground">{`${groups.length} bills: one credit note for each.`}</p>}
            </div>
          </>
        )}
      </section>

      <RecentReturns reload={reload} />
    </div>
  )
}

const pairsText = (n: number) => `${n} pair${n === 1 ? '' : 's'}`

async function printNote(id: number) { const p = await getCreditNotePrint(id); if (p) await printCreditNote(p) }

/** Goods-return credit notes, newest first. 1 query (GET /api/payments?view=creditnotes&kind=return). */
function RecentReturns({ reload }: { reload: number }) {
  const [rows, setRows] = useState<CreditNoteRow[] | null>(null)
  const [q, setQ] = useState('')
  const [err, setErr] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  useListKeys(listRef, { label: 'Returns' })
  useEffect(() => {
    const t = setTimeout(() => {
      fetch(`/api/payments?view=creditnotes&kind=return&q=${encodeURIComponent(q)}`, { cache: 'no-store' })
        .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Could not load.'); setRows(j); setErr('') })
        .catch((e) => setErr(e instanceof Error ? e.message : 'Could not load.'))
    }, rows ? 300 : 0)
    return () => clearTimeout(t)
  }, [q, reload])

  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold">Returns so far</h2>
      <label className="sr-only" htmlFor="ret-q">Search returns</label>
      <input id="ret-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search party, note or bill no.…" className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm" />
      {err && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{err}</p>}
      <div ref={listRef} className="overflow-x-auto rounded-xl border border-border bg-card">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="border-b border-border bg-muted/30 text-[11px] uppercase tracking-wide text-muted-foreground">
            <tr><th className="px-3 py-2 text-left font-semibold">Note</th><th className="px-2 py-2 text-left font-semibold">Date</th><th className="px-2 py-2 text-left font-semibold">Party</th>
              <th className="px-2 py-2 text-left font-semibold">Bill</th><th className="px-2 py-2 text-right font-semibold">Pairs</th><th className="px-2 py-2 text-left font-semibold">Reason</th>
              <th className="px-2 py-2 text-right font-semibold">Credit</th><th /></tr>
          </thead>
          <tbody className="divide-y divide-border">
            {!rows && !err && <tr><td colSpan={8} className="px-3 py-6 text-center text-muted-foreground">Loading…</td></tr>}
            {rows && rows.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-muted-foreground">No returns yet.</td></tr>}
            {rows?.map((r) => (
              <tr key={r.id} data-list-row>
                <td className="px-3 py-2 font-mono text-xs font-semibold">{r.noteNo}</td>
                <td className="px-2 py-2 text-xs whitespace-nowrap">{dayText(r.noteDate)}</td>
                <td className="px-2 py-2 font-medium" data-no-translate>{r.partyName}</td>
                <td className="px-2 py-2 font-mono text-xs">{r.billNo ?? '—'}</td>
                <td className="px-2 py-2 text-right tabular-nums">{r.totalQty}</td>
                <td className="px-2 py-2 text-xs">{r.reason}</td>
                <td className="px-2 py-2 text-right font-semibold tabular-nums whitespace-nowrap">{formatRs(r.totalPaise)}</td>
                <td className="px-3 py-2 text-right">
                  <button type="button" data-row-open onClick={() => void printNote(r.id)} className="rounded-lg border border-border px-2.5 py-1 text-xs font-semibold hover:bg-muted">Print</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
