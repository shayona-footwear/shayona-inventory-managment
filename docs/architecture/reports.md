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
  list's rule (`setLabel`: exactly a set, or a whole multiple). Boxes typed by hand have no size and
  count as pairs only.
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

## Files

`lib/reports/periods.ts` (pure), `lib/reports/sales.ts` (queries), `lib/reports/sales-excel.ts`,
`lib/reports/sales-labels.ts`, `lib/reports/pickers.ts`, `lib/reports/picker-rate.ts` (pure),
`lib/reports/pickers-excel.ts`, `app/api/reports/route.ts`, `app/actions/reports.ts`,
`app/reports/page.tsx`, `components/reports/{reports-page,pickers-tab,shared}.tsx`,
`components/orders/my-work-card.tsx`. Tests: `tests/reports/periods.test.ts`,
`tests/db/reports-sales.test.ts`, `tests/db/reports-pickers.test.ts` (`TEST_DB_ENV_FILE=.env.local`).
