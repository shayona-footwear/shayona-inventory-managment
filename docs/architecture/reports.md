# Reports (`/reports`)

Status: **Sales tab built on development, 27 Nov 2026.** Design: the redesign canvas, row "Reports —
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

Permissions: `reports.sales` (admin, accountant). The other tabs get their own permission when built
(`reports.money`, `reports.purchases`, `reports.orders`, `reports.own`). The menu link and Home tile
use `reports.sales` until then.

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
`lib/reports/sales-labels.ts`, `app/api/reports/route.ts`, `app/reports/page.tsx`,
`components/reports/reports-page.tsx`. Tests: `tests/reports/periods.test.ts`,
`tests/db/reports-sales.test.ts` (`TEST_DB_ENV_FILE=.env.local`).
