/**
 * lib/bill-html.ts — the sale bill (invoice) HTML. Compact layout (owner, 20 Nov 2026).
 *
 *   - A4 / A5; city bill (CGST + SGST) or outside-city bill (IGST + transport details).
 *   - Shop, bank, QR, terms and footer come from the Bill template (Master → Bill template,
 *     lib/bill-template.ts); defaults are the shop's current details.
 *   - Pages like the old ERP bill (owner, 20 Nov 2026): a small script in the bill measures the real
 *     heights for the paper size and fills each page with as many lines as fit. Every page repeats the
 *     shop header, party, bill no. ("Page x of y") and column headings; non-last pages end with
 *     "Continued on page n". The totals block is printed once, on the last page — when it does not fit
 *     under the last lines, those lines stay on their page and the totals go to the next page.
 *     Each page is a fixed-height box: the totals block sits at the bottom of the last page, the
 *     spare space is between the lines and the totals (as on the old ERP bill), on A4 and A5.
 *     Without scripts the browser paginates (headings repeat, rows never split).
 *   - Amounts: the bill's saved amounts (sale_bills, migration 0017: within state CGST + SGST,
 *     outside state IGST, or without GST; discount, round-off, total). Old bills without saved
 *     amounts are worked out the same way (lib/billing/bill-totals.ts), without round-off.
 */

import { DEFAULT_UPI_QR } from './bill-default-qr'
import { openPrintPreview, type PrintPreviewHandle } from './print-preview'
import { DEFAULT_BILL_TEMPLATE, normalizeBillTemplate, templateForBill, type BillTemplate } from './bill-template'
import { amountsFromLines, rupees, type BillAmounts } from './billing/bill-amounts'
import { hasItemDiscounts, lineDiscOf, ratePaise } from './billing/bill-totals'
import { cleanBundles, cleanCartons, packagesLabel } from './billing/bundles'
import { billTitle } from './billing/bill-file-name'

// ─── Public interfaces ────────────────────────────────────────────────────────

export interface InvoiceVendor {
  name:      string
  nameHindi?: string | null
  phone?:    string | null
  area?:     string | null
  address?:  string | null
  /** The party's GSTIN (retailers.gst; owner, 4 Dec 2026). Printed under the party on GST bills. */
  gstin?:    string | null
}

export interface InvoiceOrder {
  orderNumber:    string
  /** Official bill number (migration 0016). Printed instead of the ORD-… order number when set. */
  billNo?:        string | null
  billedAt?:      Date | null
  /** Total bundles (owner, 4 Dec 2026): printed big at the top of every page for the tempo driver. */
  bundles?:       number | null
  /** Cartons (owner, 5 Dec 2026): printed with the bundles as "7B/2K" (7 bundles, 2 cartons). */
  cartons?:       number | null
}

/** One line in the financial invoice — artNumber + MRP + qty */
export interface MrpLine {
  artNumber: string
  mrp:       number   // rupees, e.g. 499.00
  qty:       number
  /** HSN code (printed on the big bill, A4). */
  hsn?:      string | null
  /** This row's own discount % (item-wise, owner 2 Dec 2026); absent = lineDiscPct. */
  disc?:     number | null
}

export type PageSize  = 'A4' | 'A5'
export type BillType  = 'city' | 'outside'   // city = within city (CGST+SGST); outside = IGST

export interface BuildInvoiceOptions {
  vendor:       InvoiceVendor
  order:        InvoiceOrder
  lines:        MrpLine[]
  /** Per-unit column discount %. Default 30. */
  lineDiscPct?: number
  pageSize?:    PageSize   // default: the template's default page size
  /** Old bills only (no saved amounts): city = CGST + SGST, outside = IGST. Default city. */
  billType?:    BillType
  /** The bill's saved amounts (sale_bills). When given, the bill prints exactly these. */
  amounts?:     BillAmounts
  /** Shop / bank / QR / terms. Default: the shop's standard details. */
  template?:    BillTemplate
}

// Fixed rates (see lib/bill-template.ts for why they are not editable yet).
export const BILL_RATES = { discountPct: 4.75, cgstPct: 2.5, sgstPct: 2.5, igstPct: 5 } as const

// ─── Helpers ──────────────────────────────────────────────────────────────────

export function amountInWords(n: number): string {
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen',
    'Eighteen', 'Nineteen']
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']
  function words(num: number): string {
    if (num === 0)       return ''
    if (num < 20)        return ones[num] + ' '
    if (num < 100)       return tens[Math.floor(num / 10)] + (num % 10 ? ' ' + ones[num % 10] : '') + ' '
    if (num < 1000)      return ones[Math.floor(num / 100)] + ' Hundred ' + words(num % 100)
    if (num < 100000)    return words(Math.floor(num / 1000))    + 'Thousand ' + words(num % 1000)
    if (num < 10000000)  return words(Math.floor(num / 100000))  + 'Lakh '     + words(num % 100000)
    return                      words(Math.floor(num / 10000000)) + 'Crore '    + words(num % 10000000)
  }
  const rupees = Math.floor(n)
  const paise  = Math.round((n - rupees) * 100)
  let result = 'Rupees ' + (words(rupees).trim() || 'Zero')
  if (paise > 0) result += ' and ' + words(paise).trim() + ' Paise'
  return result + ' Only'
}

const fmt = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
/** Text from the template or a retailer is never treated as HTML. */
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

/** Bill totals — the same arithmetic as the billing screen. */
export function billTotals(lines: MrpLine[], lineDiscPct: number, billType: BillType) {
  const R = BILL_RATES
  const totalQty  = lines.reduce((s, l) => s + l.qty, 0)
  const subTotal  = lines.reduce((s, l) => s + Math.ceil(l.mrp * (1 - lineDiscPct / 100)) * l.qty, 0)
  const discAmt   = Math.round(subTotal * R.discountPct / 100 * 100) / 100
  const afterDisc = subTotal - discAmt
  const cgstAmt   = billType === 'city' ? Math.round(afterDisc * R.cgstPct / 100 * 100) / 100 : 0
  const sgstAmt   = billType === 'city' ? Math.round(afterDisc * R.sgstPct / 100 * 100) / 100 : 0
  const igstAmt   = billType === 'outside' ? Math.round(afterDisc * R.igstPct / 100 * 100) / 100 : 0
  const netAmt    = Math.round((afterDisc + cgstAmt + sgstAmt + igstAmt) * 100) / 100
  return { totalQty, subTotal, discAmt, cgstAmt, sgstAmt, igstAmt, netAmt }
}

// ─── Styles ───────────────────────────────────────────────────────────────────

function css(isA5: boolean): string {
  const base = isA5 ? 10.5 : 12
  return `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { background: #fff; }
  @media screen { html, body { background: #e9e9e9; } body { padding: 12px 0; } }
  body { font-family: Arial, 'Helvetica Neue', Helvetica, sans-serif; font-size: ${base}px; color: #111; line-height: 1.35;
         -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  /* A5 is printed at the TOP of an A4 sheet (owner, 3 Dec 2026: on A4 paper the A5 page came out in the
     middle). The printable area is exactly A5's (148×210 mm less 6 mm margins); the rest of the sheet is
     margin: 87 mm below, 31 mm each side. */
  @page { size: A4 portrait; margin: ${isA5 ? '6mm 37mm 93mm 37mm' : '9mm'}; }
  .bill { break-after: page; }
  .bill:last-child { break-after: auto; }
  /* On screen the page box has the printed width, so the script measures what will print. */
  @media screen {
    .bill, .page { width: ${isA5 ? '148mm' : '210mm'}; margin: 0 auto 16px; padding: ${isA5 ? '6mm' : '9mm'}; background: #fff; box-shadow: 0 0 0 1px #ccc; }
    .page { height: calc(var(--ph) + ${isA5 ? '12mm' : '18mm'}); }
    .bill.paged { width: auto; padding: 0; background: none; box-shadow: none; margin: 0; }
  }
  .page { display: flex; flex-direction: column; break-after: page; }
  @media print { .page { height: var(--ph); } }
  .page > .end { margin-top: auto; padding-top: 6px; }
  .bill.paged .page:last-child { break-after: auto; }
  .cont { margin-top: auto; padding-top: 5px; text-align: center; font-weight: 800; letter-spacing: .5px; font-size: ${base - 1}px; }
  .pg { color: #444; font-weight: 700; }

  .tag { text-align: center; font-size: ${base - 2}px; font-weight: 700; letter-spacing: 1.5px; color: #333; margin-bottom: 3px; }
  .head { display: flex; justify-content: space-between; gap: 12px; border-bottom: 2px solid #111; padding-bottom: 5px; }
  .shop { font-size: ${base + 8}px; font-weight: 900; letter-spacing: .5px; line-height: 1.1; }
  .shop-sub { font-size: ${base - 1.5}px; color: #444; margin-top: 2px; }
  .doc { text-align: right; white-space: nowrap; }
  .doc-title { font-size: ${base + 1}px; font-weight: 800; letter-spacing: 1px; }
  .doc-badge { display: inline-block; margin-top: 2px; background: #111; color: #fff; font-size: ${base - 3}px; font-weight: 700; padding: 1px 5px; letter-spacing: .5px; }
  .k { color: #666; font-size: ${base - 2}px; text-transform: uppercase; letter-spacing: .6px; }
  .v { font-weight: 700; }

  .party { display: flex; justify-content: space-between; gap: 12px; padding: 5px 0; border-bottom: 1px solid #ccc; }
  .party-name { font-size: ${base + 1.5}px; font-weight: 800; }
  .party-sub { color: #444; font-size: ${base - 1}px; }
  /* Total bundles, big for the tempo driver (owner, 4 Dec 2026). Beside the bill heading / Bill No / Date
     and no taller than them, so the header takes no extra line from the bill. */
  .head-r { display: flex; align-items: stretch; gap: ${isA5 ? 7 : 10}px; }
  .bundles { border: 3px solid #111; border-radius: 4px; padding: 0 ${isA5 ? 7 : 10}px; text-align: center; min-width: ${isA5 ? 58 : 74}px;
             display: flex; flex-direction: column; justify-content: center; }
  .bundles .bl { font-size: ${base - 3}px; font-weight: 900; letter-spacing: 1.5px; line-height: 1; }
  .bundles .bn { font-size: ${isA5 ? 24 : 32}px; font-weight: 900; line-height: 1; font-variant-numeric: tabular-nums; white-space: nowrap; }

  table { width: 100%; border-collapse: collapse; margin-top: 4px; }
  table.lines { table-layout: fixed; } /* same columns on every page, even the totals-only one */
  td.art { overflow-wrap: anywhere; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; }
  th { font-size: ${base - 2}px; text-transform: uppercase; letter-spacing: .5px; color: #333; background: #f1f1f1;
       border-top: 1px solid #bbb; border-bottom: 1px solid #bbb; padding: 3px 5px; }
  td { padding: ${isA5 ? 2 : 3}px 5px; border-bottom: 1px solid #e6e6e6; vertical-align: middle; }
  td.n, th.n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  td.c, th.c { text-align: center; }
  td.art { font-weight: 700; }
  td.qty { font-weight: 800; font-size: ${base + 1}px; text-align: center; }
  tr.group td { border-top: 1px solid #cfcfcf; }
  tfoot td { font-weight: 800; border-top: 1.5px solid #111; border-bottom: none; padding-top: 4px; }

  .end { break-inside: avoid; margin-top: 6px; }
  .grid { display: flex; gap: 10px; align-items: stretch; }
  .left { flex: 1.25; display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .words { border: 1px solid #ccc; padding: 4px 6px; }
  .words .v { font-size: ${base}px; }
  .pay { display: flex; gap: 8px; border: 1px solid #ccc; padding: 4px 6px; align-items: center; }
  .bank { flex: 1; font-size: ${base - 1}px; line-height: 1.45; }
  .bank b { display: inline-block; min-width: ${isA5 ? 44 : 52}px; color: #555; font-weight: 600; }
  .qr { width: ${isA5 ? 58 : 74}px; text-align: center; font-size: ${base - 3}px; color: #555; }
  .qr img { width: 100%; height: ${isA5 ? 58 : 74}px; object-fit: contain; display: block; }
  .sum { flex: 1; border: 1px solid #bbb; }
  .sum div { display: flex; justify-content: space-between; padding: 2px 7px; }
  .sum .disc span:last-child { color: #b42318; }
  .sum .net { background: #fff; color: #111; border: 1.5px solid #111; font-weight: 900; font-size: ${base + 3}px; padding: 4px 7px; margin: 3px 4px 4px; }
  .transport { display: flex; gap: 10px; margin-top: 5px; border: 1px solid #ccc; padding: 3px 6px; }
  .transport div { flex: 1; } .transport .line { border-bottom: 1px solid #bbb; height: ${base + 4}px; }
  .sign { display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; margin-top: 8px; }
  .terms { font-size: ${base - 2.5}px; color: #555; white-space: pre-line; flex: 1; }
  .sig { text-align: center; font-size: ${base - 2}px; color: #444; min-width: ${isA5 ? 90 : 120}px; }
  .sig .line { border-top: 1px solid #555; margin-bottom: 2px; height: ${isA5 ? 18 : 26}px; }
  .foot { text-align: center; font-size: ${base - 2}px; color: #666; letter-spacing: 1px; text-transform: uppercase; margin-top: 6px; border-top: 1px solid #ddd; padding-top: 3px; }
  .party-gst { font-size: ${base - 0.5}px; margin-top: 1px; }

  /* Receiving copy (owner, 4 Dec 2026): torn off along the dashed line; the driver keeps it, signed. */
  /* One strip, the retailer's signature box in the same row, so it costs few bill lines (A5 too). */
  .rc { margin-top: ${isA5 ? 7 : 10}px; }
  .rc-cut { border-top: 1.5px dashed #555; text-align: center; height: 0; margin-bottom: ${isA5 ? 6 : 8}px; }
  .rc-cut span { position: relative; top: -${(base - 2) / 2 + 2}px; background: #fff; padding: 0 6px; font-size: ${base - 2.5}px; color: #444; letter-spacing: 1px; text-transform: uppercase; }
  .rc-row { display: flex; gap: ${isA5 ? 6 : 12}px; border: 1px solid #999; padding: 2px 0 2px 6px; align-items: stretch; line-height: 1.25; }
  .rc-row > div { flex: none; }
  /* Left side: the figures in one line, the party on its own line below, printed across the strip (owner,
     15 Dec 2026): the full name, never cut; a very long name wraps to a further line. */
  .rc-row .rc-main { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: space-between; gap: 2px; padding-right: 6px; }
  .rc-figs { display: flex; gap: ${isA5 ? 6 : 12}px; justify-content: space-between; }
  .rc-party { overflow-wrap: anywhere; }
  .rc-party .v { font-size: ${base}px; }
  .rc-party .party-sub { white-space: nowrap; }
  .rc-title { font-weight: 900; letter-spacing: ${isA5 ? 0.5 : 1}px; font-size: ${base - 1.5}px; }
  .rc-shop { font-size: ${base - 3}px; color: #555; font-weight: 600; }
  .rc-blank { border-bottom: 1px solid #999; min-width: 30px; height: ${base + 2}px; }
  .rc-row .rc-sig { width: ${isA5 ? 100 : 150}px; min-height: ${isA5 ? 44 : 50}px; margin: -2px 0; border-left: 1px solid #999; padding: 2px 4px;
                    display: flex; flex-direction: column; justify-content: flex-end;
                    font-size: ${base - 3.5}px; color: #444; text-align: center; line-height: 1.2; }
`
}

// ─── One bill ─────────────────────────────────────────────────────────────────

function billBody(o: BuildInvoiceOptions, shopT: BillTemplate): string {
  const isA5 = (o.pageSize ?? shopT.defaultPageSize) === 'A5'
  const lineDiscPct = o.lineDiscPct ?? 30
  const A = o.amounts ?? amountsFromLines(o.lines, lineDiscPct, (o.billType ?? 'city') === 'outside' ? 'inter_state' : 'intra_state')
  const t = templateForBill(shopT, A) // Sai bills print the Sai name
  const billType: BillType = A.taxType === 'inter_state' ? 'outside' : 'city'
  const untaxed = A.taxType === 'untaxed'
  const net = rupees(A.grandTotalPaise)
  const pctTxt = (p: number) => String(Number(p.toFixed(2)))

  const refDate = o.order.billedAt ? new Date(o.order.billedAt) : new Date()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const billNo  = o.order.billNo || o.order.orderNumber || `${String(refDate.getFullYear()).slice(2)}${p2(refDate.getMonth() + 1)}${p2(refDate.getDate())}${p2(refDate.getHours())}${p2(refDate.getMinutes())}${p2(refDate.getSeconds())}`
  const dateStr = `${p2(refDate.getDate())}/${p2(refDate.getMonth() + 1)}/${refDate.getFullYear()}`
  const bundles = cleanBundles(o.order.bundles)
  const cartons = cleanCartons(o.order.cartons)
  // Bundles only: "BUNDLES 7" as before. With cartons: "PACKAGES 7B/2K" (or "2K" for cartons only).
  const packages = cartons ? packagesLabel(bundles, cartons) : bundles ? String(bundles) : ''
  const packagesTitle = cartons ? 'PACKAGES' : 'BUNDLES'

  const v = o.vendor
  const shopLine = [t.address, t.gstin && `GSTIN ${t.gstin}`, t.phone && `Ph ${t.phone}`, t.email].filter(Boolean).map(esc).join(' · ')

  // Lines grouped by article; the article name on every row, also the rows of the same article at
  // another MRP (owner, 14 Dec 2026).
  const groups = new Map<string, MrpLine[]>()
  for (const l of o.lines) groups.set(l.artNumber, [...(groups.get(l.artNumber) ?? []), l])
  let n = 0
  // Rows at different discounts (item-wise, owner 2 Dec 2026): a Disc % column shows each row's.
  const itemDisc = hasItemDiscounts(o.lines, lineDiscPct)
  const rows = [...groups].map(([art, ls]) => ls.map((l, i) => {
    n++
    const d = lineDiscOf(l, lineDiscPct)
    const rate = ratePaise(l.mrp, d) / 100 // exactly the rate the totals use
    return `<tr data-art="${esc(art)}"${i === 0 && n > 1 ? ' class="group"' : ''}>
      <td class="c">${n}</td><td class="art">${esc(art)}</td>${isA5 ? '' : `<td class="hsn">${esc(l.hsn ?? '')}</td>`}
      <td class="n">${l.mrp > 0 ? fmt(l.mrp) : '—'}</td>${itemDisc ? `<td class="c">${pctTxt(d)}%</td>` : ''}<td class="qty">${l.qty}</td>
      <td class="n">${fmt(rate)}</td><td class="n">${fmt(rate * l.qty)}</td></tr>`
  }).join('')).join('')

  const taxRows = untaxed ? '' : billType === 'city'
    ? `<div><span>CGST ${pctTxt(A.cgstPct)}%</span><span>${fmt(rupees(A.cgstPaise))}</span></div><div><span>SGST ${pctTxt(A.sgstPct)}%</span><span>${fmt(rupees(A.sgstPaise))}</span></div>`
    : `<div><span>IGST ${pctTxt(A.igstPct)}%</span><span>${fmt(rupees(A.igstPaise))}</span></div>`
  const discRow = A.discountPaise > 0 ? `<div class="disc"><span>Discount ${pctTxt(A.discountPct)}%</span><span>− ${fmt(rupees(A.discountPaise))}</span></div>` : ''
  const roundRow = A.roundOffPaise !== 0 ? `<div><span>Round off</span><span>${A.roundOffPaise > 0 ? '+' : '−'} ${fmt(rupees(Math.abs(A.roundOffPaise)))}</span></div>` : ''
  const qrSrc = t.qrImage || DEFAULT_UPI_QR
  const pay = (t.showBank || t.showQr) ? `<div class="pay">
      ${t.showBank ? `<div class="bank"><div class="k">Bank details</div>
        ${t.bankName ? `<div><b>Bank</b>${esc(t.bankName)}</div>` : ''}${t.accountNo ? `<div><b>A/C No.</b>${esc(t.accountNo)}</div>` : ''}
        ${t.ifsc ? `<div><b>IFSC</b>${esc(t.ifsc)}</div>` : ''}${t.branch ? `<div><b>Branch</b>${esc(t.branch)}</div>` : ''}
        ${t.upiId ? `<div><b>UPI</b>${esc(t.upiId)}</div>` : ''}</div>` : ''}
      ${t.showQr ? `<div class="qr"><img src="${qrSrc}" alt="UPI QR" />Scan to pay</div>` : ''}
    </div>` : ''

  // The party's GSTIN: GST bills only (a bill without GST does not carry GST numbers, like the shop's).
  const partyGstin = untaxed ? '' : (v.gstin ?? '').trim().toUpperCase()
  const partyName = `${A.walkIn ? '' : 'M/s. '}${esc(v.name)}`
  // Receiving copy (owner, 4 Dec 2026, as on the old ERP bill): torn off at the dashed line, signed by the
  // retailer, kept by the tempo driver. Not on walk-in bills (goods taken at the counter).
  const receivingCopy = t.showReceivingCopy && !A.walkIn ? `<div class="rc">
      <div class="rc-cut"><span>✂ Tear here · Receiving copy</span></div>
      <div class="rc-row">
        <div class="rc-main">
          <div class="rc-figs">
            <div><div class="rc-title">RECEIVING COPY</div><div class="rc-shop">${esc(t.shopName)}</div></div>
            <div><div class="k">Bill No</div><div class="v">${esc(billNo)}</div></div>
            <div><div class="k">Date</div><div class="v">${dateStr}</div></div>
            <div><div class="k">Pairs</div><div class="v">${A.totalQty}</div></div>
            <div><div class="k">${cartons ? 'Packages' : 'Bundles'}</div>${packages ? `<div class="v">${packages}</div>` : '<div class="rc-blank"></div>'}</div>
            <div style="text-align:right"><div class="k">Amount</div><div class="v">₹${fmt(net)}</div></div>
          </div>
          <div class="rc-party"><span class="k">Party </span><span class="v">${partyName}</span>${v.area ? `<span class="party-sub"> · ${esc(v.area)}</span>` : ''}</div>
        </div>
        <div class="rc-sig">Goods received in good condition<br/>Name, signature &amp; stamp</div>
      </div>
    </div>` : ''

  return `<section class="bill" data-ph="${isA5 ? PAGE_H_MM.A5 : PAGE_H_MM.A4}">
  <div class="bill-top">
  ${t.tagline ? `<div class="tag">${esc(t.tagline)}</div>` : ''}
  <div class="head">
    <div><div class="shop">${esc(t.shopName)}</div><div class="shop-sub">${shopLine}</div></div>
    <div class="head-r"><div class="doc"><div class="doc-title">${untaxed ? esc(t.untaxedHeading) : 'TAX INVOICE'}</div>
      ${A.taxType === 'inter_state' ? '<div class="doc-badge">OUTSIDE CITY</div>' : ''}
      <div><span class="k">Bill No </span><span class="v">${esc(billNo)}</span><span class="pg"></span></div>
      <div><span class="k">Date </span><span class="v">${dateStr}</span></div></div>${packages ? `
      <div class="bundles"><div class="bl">${packagesTitle}</div><div class="bn">${packages}</div></div>` : ''}</div>
  </div>
  <div class="party">
    <div><div class="k">Bill to</div>
      <div class="party-name">${A.walkIn ? '' : 'M/s. '}${esc(v.name)}${t.showHindiName && v.nameHindi ? ` (${esc(v.nameHindi)})` : ''}</div>
      <div class="party-sub">${[v.phone, v.area, v.address].filter(Boolean).map(esc).join(' · ') || '&nbsp;'}</div>${partyGstin ? `
      <div class="party-gst"><span class="k">GSTIN </span><span class="v">${esc(partyGstin)}</span></div>` : ''}</div>
    <div style="text-align:right"><div class="k">Bill No</div><div class="party-name">${esc(billNo)}</div></div>
  </div>
  </div>
  <table class="lines">
    <thead><tr><th class="c" style="width:${isA5 ? 22 : 30}px">#</th><th style="text-align:left">Article</th>${isA5 ? '' : '<th style="text-align:left;width:62px">HSN</th>'}
      <th class="n" style="width:${isA5 ? 62 : 80}px">MRP ₹</th>${itemDisc ? `<th class="c" style="width:${isA5 ? 38 : 50}px">Disc</th>` : ''}<th class="c" style="width:${isA5 ? 34 : 44}px">Qty</th><th class="n" style="width:${isA5 ? 66 : 84}px">Rate ₹</th><th class="n" style="width:${isA5 ? 74 : 96}px">Amount ₹</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td></td><td>Total</td>${isA5 ? '' : '<td></td>'}<td></td>${itemDisc ? '<td></td>' : ''}<td class="c">${A.totalQty}</td><td class="n">${itemDisc ? '' : `Disc ${lineDiscPct}%`}</td><td class="n">${fmt(rupees(A.grossPaise))}</td></tr></tfoot>
  </table>
  <div class="end">
    <div class="grid">
      <div class="left">
        <div class="words"><div class="k">Amount in words</div><div class="v">${amountInWords(net)}</div></div>
        ${pay}
      </div>
      <div class="sum">
        <div><span>Sub total</span><span>${fmt(rupees(A.grossPaise))}</span></div>
        ${discRow}
        ${taxRows}
        ${roundRow}
        <div class="net"><span>Net payable</span><span>₹${fmt(net)}</span></div>
      </div>
    </div>
    ${A.taxType === 'inter_state' ? `<div class="transport">${['Transport', 'Vehicle No.', 'Destination state', 'E-way bill no.'].map(x => `<div><div class="k">${x}</div><div class="line"></div></div>`).join('')}</div>` : ''}
    <div class="sign">
      <div class="terms">${esc(t.terms)}</div>
      <div class="sig"><div class="line"></div>Receiver's signature</div>
      <div class="sig"><div class="line"></div>For ${esc(t.shopName)}</div>
    </div>
    ${t.footer ? `<div class="foot">${esc(t.footer)}</div>` : ''}
    ${receivingCopy}
  </div>
</section>`
}

// ─── Pages ────────────────────────────────────────────────────────────────────

/** Printable height per page (paper − @page margins − 3 mm safety), in mm. */
const PAGE_H_MM = { A4: 297 - 18 - 3, A5: 210 - 12 - 3 } as const

/**
 * Runs inside the bill window before printing. Measures the header, each line, the totals block and
 * the "continued" line, then rebuilds every bill as fixed pages. Plain ES5 so any browser runs it.
 */
const PAGINATE_JS = `(function(){
var MM=96/25.4;
function h(el){var r=el.getBoundingClientRect(),s=getComputedStyle(el);return r.height+parseFloat(s.marginTop)+parseFloat(s.marginBottom);}
var bills=document.querySelectorAll('section.bill[data-ph]');
for(var b=0;b<bills.length;b++){(function(bill){
  var H=parseFloat(bill.getAttribute('data-ph'))*MM;
  var top=bill.querySelector('.bill-top'),table=bill.querySelector('table.lines'),end=bill.querySelector('.end');
  if(!top||!table||!end||!table.tHead||!table.tBodies[0])return;
  var rows=[].slice.call(table.tBodies[0].rows),foot=table.tFoot;
  var probe=document.createElement('div');probe.className='cont';probe.textContent='Continued';bill.appendChild(probe);
  var contH=h(probe);bill.removeChild(probe);
  var topH=h(top),headH=table.tHead.getBoundingClientRect().height+parseFloat(getComputedStyle(table).marginTop);
  var footH=foot?foot.getBoundingClientRect().height:0,endH=h(end);
  var pages=[],cur=[],used=topH+headH,lim=H-contH;
  for(var i=0;i<rows.length;i++){var rh=rows[i].getBoundingClientRect().height;
    if(cur.length&&used+rh>lim){pages.push(cur);cur=[];used=topH+headH;}
    cur.push(rows[i]);used+=rh;}
  if(cur.length&&used+footH+endH>H){pages.push(cur);cur=[];}
  pages.push(cur);
  var n=pages.length,thead=table.tHead,ph=bill.getAttribute('data-ph')+'mm';
  while(bill.firstChild)bill.removeChild(bill.firstChild);
  for(var p=0;p<n;p++){
    var pg=document.createElement('div');pg.className='page';pg.style.setProperty('--ph',ph);
    var t=top.cloneNode(true),slot=t.querySelector('.pg');if(slot&&n>1)slot.textContent=' · Page '+(p+1)+' of '+n;pg.appendChild(t);
    var tb=document.createElement('table');tb.className='lines';tb.appendChild(thead.cloneNode(true));
    var body=document.createElement('tbody');
    for(var j=0;j<pages[p].length;j++){var r=pages[p][j];
      if(j===0){r.className='';var a=r.querySelector('td.art');if(a&&!a.textContent)a.textContent=r.getAttribute('data-art')||'';}
      body.appendChild(r);}
    tb.appendChild(body);
    var last=p===n-1;if(last&&foot)tb.appendChild(foot);
    pg.appendChild(tb);
    if(last)pg.appendChild(end);else{var c=document.createElement('div');c.className='cont';c.textContent='Continued on page '+(p+2)+' \u2192';pg.appendChild(c);}
    bill.appendChild(pg);}
  bill.className+=' paged';
})(bills[b]);}
})();`

export function buildInvoiceHtml(o: BuildInvoiceOptions): string {
  const t = normalizeBillTemplate(o.template ?? DEFAULT_BILL_TEMPLATE)
  const isA5 = (o.pageSize ?? t.defaultPageSize) === 'A5'
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(billsTitle([o]))}</title>
<style>${css(isA5)}</style></head><body>${billBody(o, t)}<script>${PAGINATE_JS}</script></body></html>`
}

// ─── Print helper ─────────────────────────────────────────────────────────────

export interface PrintConfig {
  pageSize: PageSize
  billType: BillType
}

/** Retailer name in Hindi script (Google Input Tools). Null when it fails. */
export async function transliterateToHindi(name: string): Promise<string | null> {
  try {
    const url = `https://inputtools.google.com/request?text=${encodeURIComponent(name)}&itc=hi-t-i0-und&num=1`
    const res  = await fetch(url)
    if (!res.ok) return null
    const data = await res.json() as [string, Array<[string, string[]]>]
    if (data[0] !== 'SUCCESS') return null
    return data[1]?.[0]?.[1]?.[0] ?? null
  } catch {
    return null
  }
}

/**
 * The print page's title: the party name and bill no., "Om Shoes - Bill S117" (owner, 15 Dec 2026).
 * Chrome's "Save as PDF" names the file from it (components/print-preview-host.tsx, bill-preview-dialog.tsx).
 */
export const billsTitle = (bills: Array<{ vendor: { name: string }; order: { orderNumber: string; billNo?: string | null } }>) =>
  billTitle(bills.map(b => ({ no: b.order.billNo || b.order.orderNumber, party: b.vendor.name })))

/**
 * Show one or more bills in the print preview (lib/print-preview.ts) and print from there (3 Dec
 * 2026; before: a pop-up window that printed itself). Pass `preview` when the caller opened it
 * before waiting for something (the bill lines); otherwise it is opened here.
 */
export async function printInvoices(bills: Array<BuildInvoiceOptions>, config?: PrintConfig, template?: BillTemplate, preview: PrintPreviewHandle | null = null) {
  if (bills.length === 0) { preview?.close(); return }
  const target = preview ?? openPrintPreview(billsTitle(bills))
  const t = normalizeBillTemplate(template ?? DEFAULT_BILL_TEMPLATE)
  const hindi = new Map<string, string | null>()
  if (t.showHindiName) {
    const names = [...new Set(bills.map(b => b.vendor.name))]
    const res = await Promise.all(names.map(n => transliterateToHindi(n)))
    names.forEach((n, i) => hindi.set(n, res[i]))
  }
  const pageSize = config?.pageSize ?? bills[0].pageSize ?? t.defaultPageSize
  const body = bills.map(b => billBody({
    ...b, template: t, pageSize, billType: config?.billType ?? b.billType ?? 'city',
    vendor: { ...b.vendor, nameHindi: b.vendor.nameHindi ?? hindi.get(b.vendor.name) ?? null },
  }, t)).join('\n')
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(billsTitle(bills))}</title>
<style>${css(pageSize === 'A5')}</style></head><body>${body}<script>${PAGINATE_JS}</script></body></html>`
  // The page script lays the bill out into pages as it loads; the preview enables Print after that.
  target.show(html)
}
