# Shayona — Testing Status

Audit run: **15 Dec 2026**, branch `development` at 4f5ff10, plus other sessions' uncommitted scanner/OCR edits
present in the working tree (not mine, not changed). Environment: local `next dev` (owner's server on :3000) against
the **TEST** database `ep-royal-tooth-b3ub6jie` (old production; real history until 14 Dec, customer contacts masked).
**The LIVE database was not connected to at any point.** No application code or data was changed. All database
access in this audit was read-only (`default_transaction_read_only = on`), except `npm run test:db`, which works in a
throw-away `test_*` schema of the TEST database.

Evidence files (outside git, because screenshots show real party names, some with phone numbers):
`D:/Projects/shayona-audit-2026-12-15/` — `screenshots/` (99 JPEGs), `mobile-b1..b3.json` (all measurements),
`pages-*.json` (HTTP timings per role).

Labels: **PASS** = ran and passed · **FAIL** = ran and found a problem · **NOT RUN** = not tested (reason given).

---

## 1. Automated suites

| Check | Result | Detail |
|---|---|---|
| `npm run typecheck` (tsc) | **PASS** | 0 errors |
| `npm test` (unit) | **PASS** | 311 tests, 39 suites, 0 failures, 6.3 s |
| `npx eslint .` | **FAIL** (cosmetic) | 15 errors, 11 warnings: unused destructured vars in `app/master/vendors-tab.tsx:212`, `lib/billing/bill-stock.ts:145`; `scripts/i18n/missing-hindi.cjs` linted as ESM (CODE-02) |
| `npm run test:db` (integration, TEST DB) | **PASS** | 213 tests in 43 suites, 0 failures, 19.5 min (throw-away `test_*` schema) |
| `next build` | **NOT RUN** | The owner's dev server was running from this folder, and a build in the same `.next` would disturb it. The release process builds in a separate worktree; run it there before the next release. |

## 2. Business-logic verification (independent)

| Check | Result | Method |
|---|---|---|
| Bill totals arithmetic | **PASS** | A separate BigInt implementation of the documented rules (rate rounded up to the rupee, 4.75 % discount, CGST/SGST/IGST half-up to the paisa, round-off) compared with `computeBillTotals` on 20,000 random bills (1–25 lines, mixed line discounts, all 3 tax types, 5 discount rates): **0 mismatches**. |
| Stored bills vs their lines | **PASS** | All 111 active `sale_bills` on TEST recomputed from `bill_lines` with their saved rates: **111/111 exact**. |
| Stock ledger | **PASS** | `stock_balances` = Σ `stock_movements` for every SKU/location/provenance: 0 differences; 0 negative balances. |
| Bill ↔ ledger | **PASS** | Every active party bill has exactly one ledger `bill` entry equal to its grand total; every cancelled bill's entry is reversed; no active bill on a cancelled order; no billed order without an active bill. |
| Bill quantities | **PASS** | `sale_bills.totalQty` = Σ `bill_lines.qty` for every active bill. |
| Allocations | **PASS** | No debit or credit entry is over-allocated (net of reversals). |
| Bill numbers | **PASS** | No duplicate active numbers; Shayona series 9–116 has no gaps. |
| Payments ↔ ledger | **PASS** | Every active payment has its ledger entry. |
| Stale orders | **FAIL** (business rule missing) | 98 orders not billed/cancelled after 7 days; 137 `pending` in total (BIZ-02). |

## 3. Security and access

| Check | Result | Detail |
|---|---|---|
| Auth guard on every server action / API route | **PASS** | Script scanned all exported functions in `'use server'` files and `route.ts` handlers. Every one calls `requirePermission`/`requireAnyRole` directly or through a local wrapper (`biller()`, `requireRole`, `requireAuth`, `requireAdmin`), a shop session check, or the WhatsApp bearer check. Wrappers read and confirmed. |
| Page access per role (8 roles × 16 pages) | **PASS** (matches permission map) | Signed in as each test role and loaded each page. Redirects are client-side (HTTP 200 + `NEXT_REDIRECT`, because `app/loading.tsx` streams), detected in the body. Notes: `/orders/picker` redirects **everyone** (dead route); a picker can open `/inventory` and `/dashboard` (SEC-05). |
| Object-level access (salesman reading another's order) | **FAIL** (code review) | `getSalesmanOrderWithItems` / `getOrderWithItems` have no owner check (SEC-01). Not exploited at runtime. |
| Shop PIN lockout under parallel attempts | **FAIL** (code review) | Non-atomic counter (SEC-02). Not attacked at runtime. |
| Secrets in git | **PASS** | `.env*`, `backups/`, `tools/whatsapp-sender/auth`, logs and sent lists are ignored; none tracked. |
| SQL injection | **PASS** (code review) | Queries use Drizzle builders or `sql` tagged templates (parameterised); no string-built SQL found in app code. |
| Security headers / DB TLS verification | **FAIL** (code review) | None set (SEC-04); `rejectUnauthorized: false` (SEC-03). |

## 4. Performance and database (measured on dev server, warm second request)

Dev-server times are **not** production times (no minification, on-demand compile, laptop CPU). They are useful for
comparing pages.

| Page (role) | Warm ms | HTML size | Note |
|---|---|---|---|
| /home, /dashboard, /scanner, /inventory/* (all roles) | 160–390 | 30–90 KB | fine |
| /orders (salesman) | 880–1,430 | **2,606 KB** (gzip 262 KB, brotli 141 KB) | full catalogue embedded (PERF-02) |
| /orders (biller) | 1,060 | **2,973 KB** | same |
| /orders (dispatcher) | 910 | **2,752 KB** | same; the dispatcher does not use the catalogue |
| /orders/admin (admin) | 510–660 | 348 KB | loads one tab at a time |
| /master (admin / accountant) | 710 / 1,490 | **1,944 / 5,153 KB** | every tab's data at once (PERF-03) |
| /api/catalogue | 2,600 (cold) | 2,006 KB | versioned; meant for the browser cache |
| Salesman /orders left open 70 s | — | 2 × 248 KB refreshes | **PERF-01**: `router.refresh()` every 30 s; DB scan counters confirm the catalogue tables are read on each refresh |

Database (TEST, read-only statistics since its creation):
- Size 38 MB. Largest tables: scan_events 5.2 MB, bill_scans 3.0 MB, article_sizes 2.2 MB.
- Rows read by sequential scans: articles 69.9 M, article_sizes 27.1 M, scan_events 25.8 M, i.e. whole-catalogue reads.
- Missing indexes confirmed by `EXPLAIN`: `order_items."orderId"`, `bill_lines."orderId"` (DB-01).
- 13 non-unique indexes never used (mostly new payment features; keep for now).
- `pg_stat_statements` was not installed during the audit; enabled on TEST afterwards (15 Dec, owner approved). Per-query timings still **NOT RUN** (DB-05).
- First connection to a sleeping TEST compute: 1.5 s.
- Catalogue query payload: articles 245 KB, colours 249 KB, sizes 1,034 KB, retailers 446 KB (as JSON).

## 5. Mobile and responsive (screen by screen)

Method: one headless Edge tab (GPU off, one renderer, memory checked between batches). Each screen was loaded once,
then resized through **320×640, 360×740, 375×812, 390×844, 430×932 (touch), 768×1024 (tablet), 1366×768
(desktop)**. Measured: page-level horizontal overflow, elements past the right edge, touch targets under 32 px, text
under 11 px. Screenshots at 360 / 768 / 1366. Hash tabs (`#stock`, `#bank` …) were opened by URL.

**Result: no page-level horizontal overflow on any screen at any width.** Problems were found by eye and in the
counts below.

| Screen (role) | Load ms (dev) | Page overflow 320–1366 | Small targets @360 | Text <11px @360 | Screenshots (widths) | Findings |
|---|---|---|---|---|---|---|
| anon — /sign-in | 2943 | none | 2 | 1 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| anon — /shop/sign-in | 4937 | none | 1 | 1 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| picker — /home | 1166 | none | 3 | 3 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /home | 1389 | none | 2 | 7 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /dashboard | 1389 | none | 26 | 22 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /inventory | 1602 | none | 13 | 273 | 360/768/1366 | Header buttons overlap subtitle at 360 (UI-04); UI-01 withdrawn (test artefact) |
| admin — /payments | 1365 | none | 12 | 1 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /inventory#stock | 1596 | none | 13 | 405 | 360/768/1366 | Reviewed 360: header overlap (UI-04); date inputs show placeholder dashes |
| admin — /inventory#movements | 621 | none | 9 | 56 | 360/768/1366 | UI-01 withdrawn: was a test artefact (see below) |
| admin — /inventory/cartons | 1260 | none | 7 | 3 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /inventory/photos | 1383 | none | 4 | 1 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /payments#collections | 1513 | none | 12 | 1 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /payments#bank | 596 | none | 10 | 1 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /payments#statement | 676 | none | 10 | 8 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /payments#creditnotes | 892 | none | 10 | 1 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /payments#returns | 810 | none | 10 | 1 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /purchases | 2227 | none | 13 | 78 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /purchases#receive | 839 | none | 10 | 9 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /reports | 1757 | none | 18 | 81 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /reports#pickers | 727 | none | 18 | 20 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /scanner | 1827 | none | 7 | 6 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /master | 2577 | none | 35 | 137 | 360/768/1366 | Tablet 768: Users table squeezed, words split mid-word, Assign Role cut (UI-02) |
| admin — /master#vendors | 1893 | none | 27 | 2826 | 360/768/1366 | Reviewed 360: Active badge wraps “Activ/e” (UI-03); phone numbers inside party names (BIZ-03) |
| admin — /master#articles | 1589 | none | 58 | 471 | 360/768/1366 | Reviewed 360 (fine) and 768 (showed Users content once — same test artefact as UI-01) |
| admin — /master#assortments | 1030 | none | 53 | 872 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /master#bill | 1181 | none | 18 | 22 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /master#settings | 912 | none | 12 | 16 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /master/shop | 2799 | none | 5 | 4 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| admin — /orders/admin | 2045 | none | 10 | 214 | 360/768/1366 | Reviewed 360: layout fine |
| salesman — /orders | 2411 | none | 6 | 11 | 360/768/1366 | Reviewed 360: Bill-as pill crowds “Sai”; nav label wraps (UI-05); “Vendor” wording (UI-06); 30 s refresh measured (PERF-01) |
| salesman — /payments | 2921 | none | 4 | 2 | 360/768/1366 | Metrics only; screenshot not yet reviewed by eye |
| biller — /orders | 3008 | none | 32 | 600 | 360/768/1366 | Reviewed 360 + 1366: long names truncated; phone numbers in names (BIZ-03) |
| dispatcher — /orders | 2705 | none | 120 | 333 | 360/768/1366 | Reviewed 360: layout fine; 100+ targets < 32 px (UI-07) |

Additional runtime checks:
- **UI-01 — WITHDRAWN 15 Dec (test artefact, not a bug).** First recorded as "tab resets to Overview after resizing". Re-tested with reload detection: Puppeteer reloads the page whenever phone emulation (isMobile/hasTouch) changes, and on the dev build the tab from the address is applied ~1.5 s after load; the first checks looked after 0.8 s. With 3 s waits, /inventory#movements, #stock, /master#articles and /payments#bank keep their tab at 390 → 1366 → 390. A real phone does not reload when rotated.
  keeps `#movements`, and stays Overview after resizing back. `/master#articles` and `/payments#bank` kept their tab
  in the repeat run. Master lost its tab once in the batch run.

### Not covered by the mobile pass (NOT RUN)
- Dialogs, dropdowns and forms **after** interaction (new order with sizes, scan → bill, payment entry, credit note,
  upload dialogs). Only the first state of each screen was measured.
- On-screen keyboard behaviour, landscape orientation, real devices (iPhone Safari / Android Chrome), slow 3G.
- Camera scanning (needs a real device and camera).
- Retailer shop pages after sign-in (`/shop`, `/shop/orders`): no test retailer with a PIN on TEST.
- 90 of the 99 screenshots have only been checked by the automated metrics, not by eye.

## 6. Functional / workflow testing

| Area | Status |
|---|---|
| Service-level workflows (orders, billing, numbering, stock in/out, cancel/restore, payments, allocations, credit notes, statements, collections, delivery, picker splits, carton lists, stock photos, WhatsApp outbox) | Covered by the 43 DB integration suites — see §1 |
| End-to-end in the browser (salesman creates order → biller scans + bills → dispatcher → payment) | **NOT RUN**: needs a scripted E2E test with test articles/boxes and cleanup on TEST. Proposed for Stage 10. |
| Concurrency (two billers, two devices) | Bill numbers under concurrency covered by DB test "bills made at the same moment never share a number". Other actions **NOT RUN**. |
| Duplicate submission | Save-bill button disabled while saving (code). Server repeat behaviour = re-bill (BIZ-01). Not run at runtime. |
| Offline outbox / service worker | **NOT RUN** in the browser (needs network throttling scenarios); unit tests for outbox pass. |
| Integrations (Gmail import, SMTP, Safexpress, WhatsApp sender, Blob upload) | **NOT RUN**: they call external services or the office PC; parsing logic covered by unit tests. |
| Hindi translation coverage | **NOT RUN** (script `scripts/i18n/missing-hindi.cjs` exists). |

## 7. Setup needed for the tests not yet run

1. A test retailer with a shop PIN on TEST (for `/shop` pages).
2. A small set of test articles + printed/virtual box QR codes on TEST, and a cleanup script, for a full browser E2E.
3. ~~Approval to enable `pg_stat_statements` on TEST~~ — done 15 Dec; it resets when Neon suspends, so measure within one awake session.
4. A release worktree for `next build` (bundle sizes per route).
5. A real Android phone on the same Wi-Fi for camera, keyboard and landscape checks.

## 8. Regression results

| Date | Stage | Code tested | Typecheck | Unit | DB integration (TEST) | Browser / manual |
|---|---|---|---|---|---|---|
| 15 Dec 2026 | Stage 1 (PERF-01, OPS-01, OPS-03, BIZ-01, OPS-02) | development f094597 | **PASS** | **PASS** 319/319 (+8 new) | **PASS** 218/218 in 44 suites (+5 new), 32 min | Salesman list refresh measured (see roadmap Stage 1 table); admin hub no console errors; release check, gzip backup, restore into scratch schema (63/63 tables), backup .cmd OK + FAILED markers |

| 15 Dec 2026 | Stage 1 release to LIVE | main 7017c03 (= development ca89abd tree) | **PASS** (release worktree) | **PASS** 315/315 (committed tests only) | not re-run (same code as the 218/218 run; later commits docs + backup script) | `next build --webpack` PASS; LIVE migration check "All migrations applied" (exit 0); Vercel Production Ready; /, /sign-in, /shop/sign-in, /orders answer 200. Signed-in pages NOT checked (Google sign-in only on LIVE). Network from this laptop to Vercel slow (OPS-06) — not caused by the release. |
| 15 Dec 2026 | Stage 2 security (SEC-01…04) | development 0b31232, clean worktree | **PASS** | **PASS** 315/315 | **PASS** 223/223 in 45 suites (+5 shop PIN), 21 min | `next build --webpack` PASS; SEC-01 real action calls as salesman/admin/dispatcher; SEC-02 20 parallel wrong PINs → 5 checked; SEC-03 verified TLS to TEST + LIVE; SEC-04 headers present, shop editor frame + 6 screens without policy errors |
| 15 Dec 2026 | Stage 2 release to LIVE | main a49f931 (code = tested 0b31232) | — | — | — | LIVE migration check exit 0; Vercel Production Ready (37 s); new headers present on https://shayona-footwear.vercel.app |
| 15 Dec 2026 | Inventory speed (PERF-05) + migration 0042 (DB-01) | development eadb7ae + 0a29311 | **PASS** | inventory 21/21 | inventory 10/10; order/billing 22/22 with 0042 | Phone simulation (4× CPU) before/after timings; Overview 0 server calls when switching back; 0042 EXPLAIN before/after on TEST; 0042 on LIVE after backup, indexes present, release check exit 0 |
| 15 Dec 2026 | Inventory speed-up release | main f6d721f | **PASS** | **PASS** 318/318 | related suites only (inventory 10, order/billing 22) | build PASS; LIVE migration check exit 0; Vercel Ready |
| 15 Dec 2026 | UX-01 busy bar + Stage 5 (PERF-02, PERF-03 part 1) | development 890a951, clean worktree | **PASS** | **PASS** 326/326 | **PASS** 224/224 in 45 suites | build PASS; busy bar timings on slow network; salesman article search first + repeat visit (0 downloads on repeat); biller, dispatcher, /orders/biller, /orders/salesman, admin hub without errors; Retailers Show more + filter past first 100 |
| 15 Dec 2026 | Release: tap feedback + PERF-02 + PERF-03 part 1 | main ea2496b (= tested 890a951 + docs) | — | — | — | LIVE migration check exit 0; Vercel Production Ready (43 s) |
| 15 Dec 2026 | PERF-03 part 2 (Master streams its big lists) | development 6ff4b29 | **PASS** | **PASS** 339/339 | not needed (no query change) | A/B on the same server (old vs new files swapped for a minute): 5 + 10 runs; browser: admin Users/Articles/Retailers/Delivery, accountant Retailers/Articles, counts, no errors |

Not covered by the Stage 1 regression: LIVE (not touched), a real phone, the scheduled task itself (not installed yet).
