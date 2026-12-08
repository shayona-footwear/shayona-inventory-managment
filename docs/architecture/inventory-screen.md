# Inventory screen (`/inventory`)

Status: built on development, 18 Nov 2026. Home → Inventory. Visible to all staff
(`inventory.view.all`); stock corrections for admin and supervisor (`inventory.adjust`).

## What it shows

- **Header figures:** pairs in stock, value at MRP, articles (code + colour) and sizes in stock,
  movements today (India time). Warnings: sizes below zero; scanned pairs still waiting for their
  article (Missing Articles), which are not counted in stock.
- **Stock tab:** one row per article + colour with pairs per size, total pairs and value. Search
  (name, code, colour), division filter, "show articles with no stock". 50 per page.
- **Movements tab:** every ledger line, newest first — scans, undone scans / corrections, hand
  corrections — with who, when, MRP of the box and the reason. Filters: type, staff, date range,
  search. 50 per page (keyset). Each row names its type in plain words (8 Dec 2026: "Carton
  received" was unclear → "Sealed carton · purchase" = unopened carton received on a supplier bill,
  pairs from its assortment; "Sealed carton · stocktake"; "Box scanned"; "Hand count" …) and shows
  **MFG**: box month from the scan (or the billed box's label), carton label date for cartons
  (`madeOf` in stock-queries.ts; same query, no extra round trip), plus the supplier invoice no. (RV…) of a carton.
- **Article dialog** (tap a row): pairs per size, value, latest 30 movements. Admin / supervisor
  can tap a size to add or remove pairs with a reason, and undo a correction with a reason.

## Rules

- Stock comes only from the ledger (`stock_movements`) and its trigger-maintained balances.
  Nothing is cached.
- **Value at MRP** = pairs on hand × the average MRP of that size's scanned boxes (net of undone
  scans). Sizes never scanned with an MRP are shown as "without MRP" instead of guessed.
- **Corrections** post `adjustment` movements: additions as `unscanned`; removals take
  `unscanned`, then `scanned`, then `carton`, so no provenance goes negative. A correction can
  never take a size below zero. Each request carries a client UUID, so a retry never posts
  twice. Every correction and undo has a reason and an `audit_events` row. Corrections are not
  optimistic: the screen waits for the server.
- **Undo** reverses one correction movement once (unique `reversalOfId`), and is refused if it
  would leave a provenance below zero. Scans are undone in the scanner, not here.
- Concurrency: an advisory lock per SKU serialises corrections and undos of that size.
- Division shown = the variant's division, else the catalogue brand (Sparx rows carry no
  division yet).

## Performance (AGENTS.md; measured on development, 651 articles, Neon cold start excluded)

| Action | Queries | Measured / expected |
|---|---|---|
| Open the screen | 3 in parallel (figures, first stock page, staff names) | ~0.4 s database |
| Search / filter stock (debounced 300 ms) | 1 | ~0.1 s in stock; ~0.4–0.7 s with "no stock" articles |
| Show more | 1 | same |
| Movements tab, filter, older | 1 each | ~0.1 s |
| Open an article | 2 in parallel | ~0.2 s |
| Correction / undo | 1 transaction (lock, read, 1–3 inserts, audit) + 2 reads for the refreshed article + 1 for the figures | <0.5 s |

The header figures aggregate the whole ledger once per screen load; at today's volume this is
cheap. If the ledger grows to hundreds of thousands of lines, measure first, then consider
keeping the MRP value in a summary table.

## Files

`lib/inventory/stock-queries.ts`, `lib/inventory/adjust.ts`, `app/actions/inventory.ts`,
`app/inventory/page.tsx`, `components/inventory/inventory-page.tsx`, Home tile in
`components/home-menu-page.tsx`. Tests: `tests/db/inventory-screen.test.ts`.

## Overview tab (20 Nov 2026)

Inventory opens on **Overview** (`lib/inventory/insights.ts`, `components/inventory/overview-tab.tsx`).
Cards (tap one for its list; tap a row for the article dialog):

| Section | Rule (owner's choice) |
|---|---|
| Top selling | Pairs billed in 7 / 30 / 90 days (undone bills subtracted), sold per size. Plus sizes and colours: share of 30-day sales vs share of stock; highlighted when sales share is 10+ points above stock share. |
| Reorder sizes | Per size: 30-day sales rate; listed when stock covers < 30 days; suggested pairs cover 60 days. |
| Cut size | Article colour in stock where a size has ≤ half the pairs of its fullest size (0 counts). Filters: any size ≤ half / sizes missing / half or more sizes short. |
| Old stock | Age from the made month of pairs still in stock (`lib/inventory/dated-stock.ts`): box label month, or the carton label date for sealed cartons (8 Dec 2026): < 6, 6–12, 12+ months (old). Hand-counted pairs = age unknown. |
| Non-moving / Dead | In stock, no sale for 60+ / 180+ days, counted from the later of the last sale and the first stock-in. |

Cut size, Old stock and Non-moving / Dead are grouped **article → colour → size range** (owner,
7 Dec 2026; `lib/inventory/insight-groups.ts`, on the phone, no extra query): one card per article
name, the same colour under two codes is one colour, each code is a size range with a box per size
(pairs; Old stock also "N old" per size). Old stock groups are ordered by old pairs, largest first.

**Made month** (owner, 8 Dec 2026; `lib/inventory/dated-stock.ts`, shared by Old stock and Stock):
boxes scanned in (not on a live bill) by their box label month; sealed cartons (Purchases receipt or
stocktake, not undone) by the carton label date read in SQL from the stored label (the 8 digits after
the MRP; a manual carton uses its box's MMYY) — checked against the label parser in
tests/db/inventory-screen.test.ts. Each lot is capped by its own stock (box stock / carton stock),
dropping the newest first, so a box scanned out of a carton counts once, by its own month.

**Stock → Made from / up to** (owner, 8 Dec 2026, moved here from the Old stock card): only article
colours with pairs made in those months (either end open), most made first; chips show made / in
stock per size; the count line shows the pairs made. Same single query (extra CTEs only while a month
is picked).

A **Division / Article** picker sits above the cards (owner, 8 Dec 2026). Article = family name
(e.g. SM-1078: all its colours and codes); Division = the article's division, else its catalogue brand.
The filter is applied in `buildInsights` BEFORE totals and the top-N cuts, so cards, lists and the size
/ colour mix count only the pick. Each pick = 1 call (same 2 queries);
clearing it shows the overall figures already loaded (no call); Refresh reloads. Pick lists
(`options`) come from the same unfiltered rows. Test: `tests/inventory/insight-filter.test.ts`.

Rules live in `INSIGHT_RULES`. Database: 2 queries in parallel per Overview open (~80 ms from a
laptop in India to the development database, Nov 2026); period and filters switch on the phone.
Both read the whole ledger; measure before adding a summary table if it grows large.
Test: `tests/db/inventory-insights.test.ts`.
