# Stocktake report (10 Dec 2026)

Opened from **Stocktake → More → Reports**. The address stays `/dashboard` because the offline page
cache (`public/sw.js`) keeps it. It replaces the old dashboard ("My scans" / "Overall stock"); stock on
hand per article is on **Inventory**.

## What it shows (one day, IST)

- **Tiles:** pairs counted, boxes, sealed cartons (and their pairs), pairs typed by hand, people
  scanning (others: their busy hours), pairs not in the master, undone scans.
- **Scans by hour, each person:** stacked columns, one colour per person (owner's choice). A
  Pairs / Scans switch: a box is 1 pair, a sealed carton its pairs, by hand the pairs typed; in Scans
  each box, by-hand entry or carton counts 1. Tap a column to see who is in it. "Show as table" gives
  every number.
- **Each person:** pairs, boxes, cartons, by hand, first–last scan, pairs per busy hour (clock hours
  with at least one scan), longest break between two scans, undone.
- **Last 14 days:** the same columns per day; "Open this day" switches the report to it.
- **Excel:** People, By hour (person × hour) and every entry of the day (undone ones marked).

## Rules

- Same counting as the Stocktake screen (`sessionTotals`): active rows only; cartons with
  `match = 'stocktake'`, waiting cartons included (`CARTON_PAIRS`).
- Times are when the scan reached the server (`createdAt`), as the Stocktake "Today". A scan saved
  offline counts in the hour it was sent.
- Hours and days are cut in IST (`AT TIME ZONE 'Asia/Kolkata'`). IST is UTC+5:30, so truncating in
  UTC would split one IST hour in two.
- **Who sees whom:** `stocktake.report.all` (admin, supervisor, accountant) see everyone. Anyone
  else gets only their own rows; the server applies the filter, not the screen.
- Colours: the 8-slot categorical order validated for colour-blind separation on the app's light
  (#FFFFFF) and dark (#141414) cards. People are coloured in name order; with more than 8 people
  in the 14 days, the 7 with the most pairs keep a colour and the rest share "Others".

## Cost

- One GET `/api/stocktake-report?day=` → **one SQL statement** (the day and the 13 days before it,
  range reads on the `createdAt` indexes of `scan_events` and `carton_receipts`). Excel adds one
  statement for the rows, run alongside.
- No polling: it reloads when the screen comes back into view (today only) or on Refresh.
- Nothing is cached; no tables or migrations were added.

## Files

- `lib/inventory/stocktake-report.ts`: queries · `stocktake-report-excel.ts` · `stocktake-report-format.ts`
- `app/api/stocktake-report/route.ts` · `app/dashboard/page.tsx`
- `components/stocktake-report/stocktake-report-page.tsx`, `stacked-bars.tsx`
- `tests/db/stocktake-report.test.ts`
