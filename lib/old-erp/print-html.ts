// Reports → Old ERP check: the printable "enter and correct" list for whoever types into the old
// software (opened in a new window; Print → Save as PDF). Client-safe.

import { dmy, type CheckResult, type EnterBill, type Match, type StepKind } from './compare'

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const money = (paise: number) => (paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const whole = (paise: number) => Math.round(paise / 100).toLocaleString('en-IN')
const GST = { intra_state: 'CGST + SGST', inter_state: 'IGST', untaxed: 'No GST' } as const
const LABEL: Record<StepKind, string> = { add: 'ADD', remove: 'REMOVE', rate: 'CHANGE', discount: 'CHANGE', gst: 'CHANGE', check: 'CHECK' }
const sum = (m: Match, side: 'prod' | 'old') => (m[side].some((b) => b.totalPaise == null) ? null : m[side].reduce((s, b) => s + (b.totalPaise ?? 0), 0))

function enterHtml(e: EnterBill, i: number): string {
  const b = e.bill
  const foot: Array<[string, number]> = [['Sub total', b.grossPaise]]
  if (b.discountPaise) foot.push([`Less discount ${b.discountPct}%`, -b.discountPaise])
  if (b.cgstPaise) foot.push(['CGST', b.cgstPaise])
  if (b.sgstPaise) foot.push(['SGST', b.sgstPaise])
  if (b.igstPaise) foot.push(['IGST', b.igstPaise])
  if (b.roundOffPaise) foot.push(['Round off', b.roundOffPaise])
  return `<section><div class="head"><div><div class="party">${i + 1}. ${esc(b.party)}</div>
<div>${b.walkIn ? 'Walk-in customer (no party code)' : `Party code <b>${esc(b.partyCode || '—')}</b>`} · ${GST[b.taxType]}</div></div>
<div class="r"><div><b>Bill ${esc(b.billNo)}</b> &nbsp; ${dmy(b.billDate)}</div><div>Old software bill no: ________</div></div></div>
${e.note ? `<p class="note">${esc(e.note)}</p>` : ''}
<table><thead><tr><th>Article</th><th class="n">MRP</th><th class="n">Disc %</th><th class="n">Rate</th><th class="n">Pairs</th><th class="n">Amount</th></tr></thead><tbody>
${e.lines.map((l) => `<tr><td>${esc(l.art)}</td><td class="n">${l.mrp.toFixed(2)}</td><td class="n">${l.disc}</td><td class="n">${l.rate}</td><td class="n">${l.qty}</td><td class="n">${money(l.rate * l.qty * 100)}</td></tr>`).join('')}
${foot.map(([k, v], j) => `<tr class="f${j ? '' : ' first'}"><td colspan="4" class="n">${k}</td><td class="n">${j ? '' : e.pairs}</td><td class="n">${money(v)}</td></tr>`).join('')}
<tr class="t"><td colspan="5" class="n">Bill total</td><td class="n">₹ ${whole(b.totalPaise)}</td></tr></tbody></table></section>`
}

function correctHtml(m: Match, i: number): string {
  const pt = sum(m, 'prod'), ot = sum(m, 'old')
  return `<section><div class="head"><div><div class="party">${i + 1}. ${esc(m.prod[0].party)}</div>
<div>Production bill <b>${m.prod.map((b) => esc(b.no)).join(' + ')}</b> · ${m.prod.map((b) => dmy(b.date)).join(' + ')}${pt != null ? ` · ₹ ${whole(pt)}` : ''}</div></div>
<div class="r"><div>Old software bill <b>${m.old.map((b) => esc(b.no)).join(' + ')}</b> · ${m.old.map((b) => dmy(b.date)).join(' + ')}</div>
${ot != null && pt != null ? `<div>Old now ₹ ${whole(ot)} → should be ₹ ${whole(pt)} (±1)</div>` : ''}</div></div>
<table class="steps"><tbody>${m.steps.map((s) => `<tr><td class="k ${LABEL[s.kind]}">${LABEL[s.kind]}</td><td>${esc(s.text.replace(/^(ADD|REMOVE|CHANGE) /, ''))}</td></tr>`).join('')}
${m.notes.map((n) => `<tr><td class="k NOTE">NOTE</td><td>${esc(n)}</td></tr>`).join('')}</tbody></table></section>`
}

export function oldErpPrintHtml(r: CheckResult): string {
  const enterTotal = r.enter.reduce((s, e) => s + e.bill.totalPaise, 0)
  const enterPairs = r.enter.reduce((s, e) => s + e.pairs, 0)
  const sameCount = r.same.length
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Old software: enter and correct (${dmy(r.period.from)}–${dmy(r.period.to)})</title><style>
@page{size:A4;margin:12mm}
body{font:11px/1.4 Arial,sans-serif;color:#000;margin:0}
h1{font-size:18px;margin:0 0 2px} h2{font-size:15px;margin:14px 0 6px;border-bottom:2px solid #000;padding-bottom:2px} p{margin:2px 0 8px}
table{width:100%;border-collapse:collapse}
th,td{border:1px solid #999;padding:3px 6px;text-align:left;vertical-align:top}
th{background:#eee} .n{text-align:right;white-space:nowrap}
section{break-inside:avoid;margin-top:14px}
.pg{break-before:page}
.head{display:flex;justify-content:space-between;gap:12px;margin-bottom:4px}
.party{font-size:13px;font-weight:bold} .r{text-align:right}
tr.f td{border-top:0;border-bottom:0} tr.first td{border-top:2px solid #000}
tr.t td{font-weight:bold;font-size:12px;border-top:2px solid #000}
.steps td.k{width:62px;font-weight:bold;white-space:nowrap}
.ADD{background:#d8f0d8}.REMOVE{background:#f6d6d6}.CHANGE{background:#fff0c2}.CHECK{background:#d8e6f8}.NOTE{background:#eee}
.note{background:#fff6d6;padding:4px 6px}
@media screen{body{max-width:900px;margin:16px auto;padding:0 12px}}
</style></head><body>
<h1>Old software: make it match production</h1>
<p>Bills ${dmy(r.period.from)} – ${dmy(r.period.to)}. Production is the reference: every production bill should be in the old software with the same articles, pairs and rates.
Rate = MRP less item discount, rounded up to the rupee.</p>
${r.warnings.map((w) => `<p class="note">${esc(w)}</p>`).join('')}
<h2>1. Enter these ${r.enter.length} bills (${enterPairs} pairs · ₹ ${whole(enterTotal)})</h2>
${r.enter.length ? `<table><thead><tr><th>Date</th><th>Bill</th><th>Party</th><th>Code</th><th class="n">Pairs</th><th class="n">₹</th><th>GST</th><th>Old bill no</th></tr></thead><tbody>
${r.enter.map((e) => `<tr><td>${dmy(e.bill.billDate)}</td><td><b>${esc(e.bill.billNo)}</b></td><td>${esc(e.bill.party)}${e.bill.walkIn ? ' <i>(walk-in)</i>' : ''}</td><td>${esc(e.bill.partyCode || '—')}</td><td class="n">${e.pairs}</td><td class="n">${whole(e.bill.totalPaise)}</td><td>${GST[e.bill.taxType]}</td><td style="width:70px"></td></tr>`).join('')}</tbody></table>` : '<p>None.</p>'}
<h2>2. Correct these ${r.correct.length} old bills (tick when done)</h2>
${r.correct.length ? `<table><thead><tr><th>☐</th><th>Production</th><th>Old bill</th><th>Party</th><th class="n">Old ₹ now</th><th class="n">Should be ₹</th></tr></thead><tbody>
${r.correct.map((m) => { const pt = sum(m, 'prod'), ot = sum(m, 'old'); return `<tr><td>☐</td><td><b>${m.prod.map((b) => esc(b.no)).join(' + ')}</b></td><td>${m.old.map((b) => esc(b.no)).join(' + ')}</td><td>${esc(m.prod[0].party)}</td><td class="n">${ot == null ? '' : whole(ot)}</td><td class="n">${pt == null ? '' : whole(pt)}</td></tr>` }).join('')}</tbody></table>` : '<p>None.</p>'}
<p>${sameCount} other bills are already the same in both (a ₹1 difference is only round off: the old software rounds the amount, CGST and SGST each to the rupee). Nothing to do for those.</p>
<h2>3. Party name or date differs (amounts are right)</h2>
${r.partyDate.length ? `<table><tbody>${r.partyDate.map((m) => `<tr><td><b>${m.prod.map((b) => esc(b.no)).join(' + ')}</b></td><td>${m.old.map((b) => esc(b.no)).join(' + ')}</td><td>${esc(m.notes.join(' '))}</td></tr>`).join('')}</tbody></table>` : '<p>None.</p>'}
${r.enter.length ? `<div class="pg"></div><h2>1. Bills to enter</h2>${r.enter.map(enterHtml).join('')}` : ''}
${r.correct.length ? `<div class="pg"></div><h2>2. Corrections</h2>${r.correct.map(correctHtml).join('')}` : ''}
</body></html>`
}
