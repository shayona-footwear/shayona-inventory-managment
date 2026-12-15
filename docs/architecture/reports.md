# Reports (`/reports`)

Status: **Sales tab built on development 27 Nov 2026 (c66493a); Pickers tab + picker "My work" 1 Dec 2026.** Design: the redesign canvas, row "Reports —
one page, four tabs" (Sales, Money in, Purchases, Orders & staff, plus the salesman's phone view).

## Owner decisions (27 Nov 2026)

| Question | Answer |
|---|---|
| Who sees Reports | Admin: every tab. Accountant: Sales, Money in, Purchases. Supervisor: Orders & staff only. |
| Salesman | Later: "My sales" on the phone — only his own orders' bills and his own parties' payments and balances. |
| "This year" | Financial year, 1 April – 31 March. |
| GST | **No GST tab.** GST filing stays with the old ERP. |
| Purchases | Compared at the Relaxo bill rate, before GST. |

Stock insights (top sellers, reorder, cut sizes, old and dead stock) stay in Inventory → Overview, and
who owes what stays in Payments. Reports links to them; it does not copy them.

Permissions: `reports.view` (admin, accountant, supervisor) opens the page, the menu link and the Home
tile; each tab has its own: `reports.sales` (admin, accountant), `reports.pickers` (admin,
accountant, supervisor), `reports.pickers.rate` (admin: change the picker rate). Later tabs get
their own (`reports.money`, `reports.purchases`, `reports.orders`, `reports.own`).

## Pickers tab (owner, 1 Dec 2026)

Pickers are paid per pair (₹0.25 to start). Owner answers: pay on **billed pairs**; one rate for every
pair and picker for now, **editable**; seen by admin, accountant and supervisor; each picker sees
his **own** figures on his phone.

- **Pairs** = `totalQty` on the ACTIVE bill of an order or direct bill; the picker is
  `orders.pickerId` (every bill must name one since 23–27 Nov). Cancelled bills earn nothing; an
  edited bill earns its final pairs; a box returned later on a credit note still counts.
- **Two or more pickers** (owner, 10 Dec 2026; migration 0037 `order_picker_splits`): on the bill
  screen "+ Helper" adds a helper with the pairs he wrote on his boxes. Each helper gets his pairs,
  the main picker (`orders.pickerId`) the rest of `totalQty` (never below 0), so an edited bill still
  adds up. Divisions are shared in the same proportion; sets stay with the main picker. A shared bill
  counts once in the Bills total. Rules: `lib/orders/picker-splits.ts`, `billShares` in
  `lib/reports/pickers.ts`. The old Invoices-tab `billOrder` path still names one picker only.
- **Pay** = pairs × the rate on the bill's date. The rate is a list of steps in `app_settings`
  (`pickers.commission`: `{ steps: [{ from, paise }] }`, default ₹0.25 from 2000-01-01).
  "Change rate" (admin) adds a step from a chosen date and drops later steps; bills before that date
  keep their rate, so pay already worked out never changes. Locked by an advisory lock, audited
  (`setting.changed`). No migration.
- **Sets**: the bill's scanned boxes per article + colour matched to Master → Sets with the pick
  list's rule (`setLabel`: exactly a set, or a whole multiple), or a set with sizes swapped for a
  short size (`setCount`, owner 13 Dec 2026: same pairs as k sets, only the set's sizes, every size
  at least k pairs — e.g. 6x10 with 7 doubled instead of 8). Boxes typed by hand have no size and
  count as pairs only.
- **Cut size**: every other scanned article + colour — its pairs, and the number of such
  article-colour lines (`pickedKinds`). Shown on Orders → Picker as "pairs / lines"; stays with the
  main picker on a shared bill, like sets.
- **Divisions**: pairs per division from `bill_lines`, same article lookup as Sales.
- **No picker named**: bills from before a picker had to be named, shown on their own row, no pay.
- **My work** (picker's Orders screen): this week and this month — bills, pairs, pay — for the
  signed-in picker only (`view=my-work`, picker role only). Loaded once when the screen opens.

| Action | Queries |
|---|---|
| Open the Pickers tab / change period | 1 (`view=pickers`) |
| Open a picker's bills | 1 (`view=pickers&picker=<id>`) |
| Download Excel (every picker + every bill) | 1 (`view=pickers-xlsx`) |
| Change rate | 1 transaction (lock, read, upsert, audit), then the tab reloads (1) |
| Picker's "My work" card | 1 on open, no polling |

The query reads the period's active bills, their lines, their scanned boxes (grouped by size) and
the sets list; totals and pay are worked out on the server from that one answer, and only the
per-picker rows (plus one picker's bills when opened) are sent to the browser.

## Sales tab — how it counts

- **Amount** = `sale_bills.grandTotalPaise`, the grand total frozen when the bill was made (after
  discount, with GST, rounded). Nothing is re-priced. Active bills only.
- **Date** = `billDate` (India business date). An edited bill keeps its number and date.
- **Cancelled** = a cancelled `sale_bills` row whose bill number has no active bill. Edits, "billed
  again" and "sent back for editing" re-issue the same number, so they are not counted as
  cancellations.
- **Division / article split**: each bill's total is shared over its `bill_lines` by MRP × pairs.
  Line discount and bill discount are the same percentage on every line, so the share is exact; the
  last line of a bill takes the rounding, so lines add up to the bill to the paisa. Division = the
  article master's division (else the catalogue brand); none → "Other". Lines are matched to the
  master by code, ignoring case and spaces.
- **Who took the order**: walk-in (no party) → retailer shop order (`orders.source = 'retailer'`) →
  the order's salesman → a direct bill with no order ("Direct bills") → "No salesman".
- **Credit notes**: active notes dated in the period, shown on their own ("After credit notes").
  Not shown when a division is chosen (notes have no division). With a salesman chosen, only notes
  against his bills count.
- **Owes now** on a retailer row = `party_balances`; "over 90 days" and "oldest unpaid" come from
  `party_open_items`, the same as Payments → Outstanding.
- **Compared with**: today → the same weekday last week (shop shut on Sundays); this week → the same
  days last week; this month → the same days of last month (31 Mar → end of Feb); last month → the
  month before; this year → the same dates last year; picked dates → the same number of days just
  before. `lib/reports/periods.ts`.
- **Visit day and region** (owner, 3 Dec 2026): region = the party's **Area** in Master → Retailers;
  day = its visit **Day**. Both are typed per party (form or Excel upload) and compared ignoring case
  and spaces. Shown as cards "By visit day" / "By region" (sales, parties, bills, change vs before;
  tap a row to filter), as filters at the top (Visit day, Region, each with "Not set"), and as
  columns in the retailer table and the Excel file (sheets "By visit day", "By region"). Walk-in
  bills have no party, so they show as "Walk-in (no party)" and drop out when a day or region is
  chosen. The party's CURRENT day and area are used for its past bills too (no history is kept).
- **Bought before, nothing now** = bought in the comparison period, nothing in this one (first 50
  listed; the count is exact).

## Performance (AGENTS.md)

| Action | Queries | Notes |
|---|---|---|
| Open Reports | 2 in parallel (Sales report for this month and its comparison; salesman list) | server render |
| Change period / filter | 1 (`GET /api/reports?view=sales`) | old figures stay, dimmed; a newer change cancels the older request; picked dates wait 400 ms |
| Show all retailers | 1 (`view=sales-retailers`, at most 2,000 rows), search is on the phone | loaded once per period |
| Download Excel | 2 in parallel (report + all retailers) | `view=sales-xlsx`, exceljs |
| Print / PDF | 0 | browser print of the report area only |

One query reads both periods: active `sale_bills` in the two date ranges, their `bill_lines`, one
article lookup per distinct code, and the 10 top retailers' balances. Totals are worked out in SQL;
the answer is a few KB. Measured 27 Nov 2026 (tiny data): ~120 ms per report from a laptop in India
to the development database once connected (~0.6 s for the first one, 1.8 KB answer); ~80 ms inside
the integration test. Neon wake-up after 5 idle minutes adds ~1–3 s to the first request.

Nothing is cached: bills change during the day. `sale_bills` has no index on `billDate`; at a few
hundred bills a month a scan is cheap. If the table grows to tens of thousands of rows, measure, then
propose `CREATE INDEX ON sale_bills ("billDate") WHERE status = 'active'` (needs approval).

## Old ERP check tab (owner, 15 Dec 2026)

Accounts and GST filing stay in the old billing software, so every production bill must also be
there with the same articles, pairs and rates (production is the reference). Admin and accountant
(`reports.sales`) upload two PDFs exported from the old software for the same dates:

- **Sales register** — "Sales:- Bill Party+Deliverywise @Cost Rate Detail" (REPO3.TXT). Needed: the
  only report with every line's rate. Its "cost rate" is the line rate after the bill discount and with
  GST, plus the bill's round off spread over the lines (217 → 217.03; a 0% discount bill with GST shows
  700 as 735). The check takes the production bill's discount and GST out, then the spread most lines
  agree on, before comparing rates.
- **Ledger** — "LEDGER ACCOUNT" (REPO2.TXT). Optional: party code of each bill, bill total, taxable and
  GST (accounts 011011 / 01S002 / 78C001 / 78S001 / 78I001), returns (SLR).

Matching: same party (`retailers.partyCode` = ledger code, or the same name; the register cuts names
at ~36 letters) and dates ≤ 6 days apart, 1↔1, 1↔2 or 2↔1; then same party 7–10 days apart; then any
party or walk-in with the same goods and amount. Article names are reduced to family + number
(`pug190` = PUG190G, `PU BELLY 38 370` = PUB038L, `sm1072` = SX1072G). Per matched bill every article's
pairs at each rate are compared and turned into steps: ADD / REMOVE / CHANGE rate, a different item
discount on every line (named once), an extra discount, GST type, bill discount, and "not explained"
when the items do not account for the total. Results: Enter (not in old), Correct, Party or date
differs, Same (₹1 round off: the old software rounds taxable, CGST and SGST each to the rupee), old
bills with no production bill (from the first production bill on), old returns.

`POST /api/old-erp-check` (a route, not a server action: actions are capped at 1 MB; Vercel allows
4.5 MB). PDFs are read on the server with unpdf (lines rebuilt from text positions), **1 query** loads
active bills ±10 days around the register's dates with their lines, nothing is saved or cached. The
answer carries the Excel (base64, ~40 KB) so the PDFs are read once; the printable "enter and correct"
list is built in the browser (`lib/old-erp/print-html.ts`). Measured 15 Dec 2026 on the test DB with
the real 20 Nov–15 Dec files (73 + 327 pages): register 0.3 s, ledger 1.2 s, query 0.7 s, whole
request 7.5 s on `next dev`; answer 167 KB. Checked against the hand comparison of 14 Dec: same 7 to
enter, and the register pins down the 4 bills the ledger alone could not (61, 83, 85, 108).

## Files

`lib/reports/periods.ts` (pure), `lib/reports/sales.ts` (queries), `lib/reports/sales-excel.ts`,
`lib/reports/sales-labels.ts`, `lib/reports/pickers.ts`, `lib/reports/picker-rate.ts` (pure),
`lib/reports/pickers-excel.ts`, `app/api/reports/route.ts`, `app/actions/reports.ts`,
`app/reports/page.tsx`, `components/reports/{reports-page,pickers-tab,shared}.tsx`,
`components/orders/my-work-card.tsx`. Old ERP check: `lib/old-erp/{pdf-lines,parse,articles,compare,query,excel,print-html}.ts`,
`app/api/old-erp-check/route.ts`, `components/reports/old-erp-tab.tsx`, test `tests/reports/old-erp.test.ts`.
Tests: `tests/reports/periods.test.ts`,
`tests/db/reports-sales.test.ts`, `tests/db/reports-pickers.test.ts` (`TEST_DB_ENV_FILE=.env.local`).
