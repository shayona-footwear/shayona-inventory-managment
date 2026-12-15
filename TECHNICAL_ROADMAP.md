# Shayona — Technical Roadmap

Audit date: **15 Dec 2026** (development HEAD 4f5ff10). Status: **audit done; owner decisions recorded 15 Dec (§5); Stage 1 approved and in progress; nothing
below is live yet.** Evidence is in [TESTING_STATUS.md](TESTING_STATUS.md); the architecture map is in
[PROJECT_CONTEXT.md](PROJECT_CONTEXT.md).

Evidence labels used below:
- **Measured** — reproduced on the running app or the TEST database, numbers recorded.
- **Code** — confirmed by reading the code; not exercised at runtime.
- **Suspected** — likely from the code or data, not confirmed.

---

## 1. Summary

The core business data is in good shape. Bill arithmetic, bill numbering, the party ledger and the stock ledger are
enforced in the database (row locks, unique indexes, CHECK constraints, append-only ledgers with reversals). On the
real historical data in the TEST database, every consistency check passed. All 111 active bills recompute to the
paisa from their lines.

The biggest risk is **capacity on the Neon Free plan**, not correctness. The salesman Orders screen reloads the whole
page, including the full catalogue, every 30 seconds. Each reload reads about 2 MB from Neon. The Free plan allows
5 GB of transfer a month, and a suspended database takes the whole app down until the 1st of the next month. This
should be fixed first.

After that: no scheduled backups of the LIVE database, an out-of-date release runbook, two moderate security gaps,
two missing indexes, and a set of mobile and tablet layout faults.

## 2. Issue register

Severity: Critical / High / Medium / Low. Complexity: S (≤ ½ day), M (1–2 days), L (3+ days).

### 2.1 Capacity, performance and database

| ID | Module | Issue | Evidence | Sev | Fix | Cx | Test after |
|---|---|---|---|---|---|---|---|
| PERF-01 | Orders (salesman) | `useAutoRefresh(30 s)` calls `router.refresh()`, which re-runs the whole `/orders` server page every 30 s while the screen is visible. That page loads the full catalogue (3,595 articles, 3,596 colours, 17,819 sizes, 905 retailers), the orders, sets and pickers. It also keeps Neon awake while any salesman screen is open, so the DB never reaches its 5-min suspend. | **Measured:** 2 refreshes in 70 s, 248 KB on the wire each (≈30 MB/hour of mobile data per phone). One refresh moved the DB scan counters of articles, colours and retailers. The catalogue queries return ≈2 MB as JSON (the Postgres wire format is somewhat smaller). | **Critical** (Free plan: 5 GB transfer/month; a few phones left on this screen can use it up in days → DB suspended → app down) | Replace the page refresh with a small "orders changed since X" query (one indexed query, no catalogue), or refresh only on focus and after the user's own saves. The catalogue comes from the existing versioned cache (`lib/use-catalogue-cache.ts`). | S–M | Salesman list still updates when the office changes an order; measure bytes per refresh before/after; check Neon usage for a week |
| PERF-02 | Orders (salesman, biller, dispatcher) | Every `/orders` page render embeds the full catalogue in the HTML: 2.5–3.0 MB raw (140–270 KB compressed) per visit. This includes the dispatcher, who does not use it. `revalidatePath` after saves re-renders it again. | **Measured:** salesman 2,606 KB, biller 2,973 KB, dispatcher 2,752 KB of HTML; `/api/catalogue` alone 2,006 KB. | High | Pages pass no catalogue. Clients use the versioned browser copy (already built for the admin hub). The retailer list in the catalogue selects only the 5 columns it uses (446 KB → ~80 KB). | M | Order entry, billing, MIX colour, sets and offline drafts still work; catalogue updates after a Master edit (version bump) |
| PERF-03 | Master | `/master` loads every tab's data on the server at once: users, retailers, articles, sets, missing articles, suppliers, review items, assortments, delivery partners. | **Measured:** 1,944 KB (admin) and **5,153 KB** (accountant) of HTML; 0.7–1.5 s server time warm. | Medium | Load each tab's data when the tab opens (the admin Orders hub already does this). | M | Every Master tab: list, filter, add, edit, upload |
| DB-01 | Orders, Billing | No index on `order_items."orderId"` or `bill_lines."orderId"`. Every order or bill detail does a sequential scan. These tables grow ~15 rows per bill, forever. | **Measured:** `EXPLAIN` shows Seq Scan; bill_lines: 8,548 seq scans, 4.0 M rows read on the TEST DB. | Medium (cheap now, costly later) | Migration: two btree indexes. No data change. | S | `npm run test:db`; EXPLAIN shows Index Scan |
| DB-02 | Orders, Payments, Reports | No index on `orders` by status/date/salesman, or on `sale_bills` by retailer/bill date. Lists filter on these. | **Code** + stats (orders 18,990 seq scans). Tables are tiny today (258 orders). | Low | Add only after measuring real queries (see DB-05). | S | EXPLAIN on the list queries |
| DB-03 | Catalogue | Retailers for the catalogue are read with ~20 columns, including inactive rows, then filtered in JS. | **Code** + measured 446 KB. | Low (part of PERF-02) | Select the 5 needed columns `WHERE status='active'`. | S | Order screen shop search |
| DB-04 | Many | 27 `db.select().from()` (all columns) and 17 raw `SELECT *` against the project rule "select only needed columns". | **Code** | Low | Fix in hot paths when touched (order detail, scan service). | S each | Related tests |
| DB-05 | Database | `pg_stat_statements` is not enabled, so real query times cannot be measured. Neon's consumption API is paid-plan only. | **Measured** (extension missing; API returned plan restriction) | Low | **Done on TEST 15 Dec** (owner approved). Owner checks Neon console → Usage → Network transfer weekly. | S | — |
| PERF-04 | All | Neon cold start: first connection 1.5 s measured from this laptop; pages handle it (retry + error screen). | **Measured** | Info | Keep current design; do not add night polling. | — | — |

### 2.2 Data integrity and business logic

| ID | Module | Issue | Evidence | Sev | Fix | Cx | Test after |
|---|---|---|---|---|---|---|---|
| BIZ-01 | Billing | Calling `billOrder` twice for the same order (network retry, a second device) does not return the first bill. It cancels the bill and bills again, keeping the same number. That leaves a cancelled `sale_bills` row, a reversed ledger pair, and stock released and re-posted. Totals stay correct, but the records get noisy. The button itself is disabled while saving. | **Code** (not run) | Low–Medium | Client sends a request id. The server returns the existing bill when the same request repeats. | S | DB test: same request twice → one active bill, no cancelled row |
| BIZ-02 | Orders | On the TEST data, 137 orders are still `pending` and 98 are older than 7 days. They inflate "To bill" (147) and the procurement shortfall. LIVE started fresh on 14 Dec, so this will recur there. | **Measured** (TEST DB) | Medium | **Closed 15 Dec:** owner says these were test orders. No rule needed now. | — | Procurement summary; biller queue counts |
| BIZ-03 | Master → Retailers | Party names contain phone numbers and areas, e.g. "SHOP NAME(98xxxxxxxx)". This affects search, bills and WhatsApp. | **Measured** (screens) | Low | **Owner decision:** clean-up list (move phone/area to their fields). | M (data) | Bills print the right name; search still finds parties |
| BIZ-04 | Bill totals | Independent check passed: a separate BigInt implementation agreed with `computeBillTotals` on 20,000 random bills. All 111 active TEST bills recompute exactly. | **Measured** | — (no issue) | Keep the test as a regression guard (add it to `npm test`). | S | — |

### 2.3 Security

| ID | Module | Issue | Evidence | Sev | Fix | Cx | Test after |
|---|---|---|---|---|---|---|---|
| SEC-01 | Orders | A salesman can read any order by id. `getSalesmanOrderWithItems` and `getOrderWithItems` check the role but not that `salesmanId` is the caller. The owner's rule (22 Nov) is that a salesman sees only his own orders, and the lists follow it. | **Code** | Medium | Add `salesmanId = me` for salesman-only users (admin/accountant/biller unchanged). | S | Salesman opens own order ✓, another's ✗; biller/admin unaffected |
| SEC-02 | Retailer shop | The wrong-PIN counter is read, then written (`fails = x.shopFailedPins + 1`). Parallel guesses all read the same count, so the 5-try lockout can be bypassed by sending many guesses at once. A 4-digit PIN has 10,000 values. | **Code** (not attacked) | Medium | One atomic `UPDATE … SET "shopFailedPins" = "shopFailedPins" + 1 … RETURNING`, and lock when the returned value reaches the limit. | S | Unit/DB test with 20 parallel wrong PINs → locked |
| SEC-03 | Database connection | **Closed 15 Dec — not a real gap (see Stage 2).** Production connects with `ssl: { rejectUnauthorized: false }`: encrypted, but the server certificate is not verified. | **Code** | Low | Use certificate verification (Neon has public CAs). Test on a Preview deploy first. | S | Preview deploy loads pages |
| SEC-04 | All pages | No security headers (Content-Security-Policy / frame-ancestors, Referrer-Policy, X-Content-Type-Options). Staff pages could be framed by another site (click-jacking). | **Code** (next.config.mjs) | Low | Add headers in next.config; start CSP in report-only mode. | S | All pages, Google sign-in, Blob images, PDF preview |
| SEC-05 | Permissions | A picker-only user can still open `/inventory` and `/dashboard` (the app says a picker sees only Home). Salesmen see every party's balance (owner decision 22–23 Nov). | **Measured** (role matrix) | Low | **Closed 15 Dec:** owner confirmed both stay as they are. | — | — |
| SEC-06 | TEST database | Customer phones/e-mails were masked, but `audit_events` JSON was not. It may still hold real numbers. | From the 14 Dec masking notes | Low | Mask the audit JSON on TEST (TEST-only data script, needs approval). | S | Count of real-looking numbers = 0 |
| — | Verified OK | Every exported server action and API route has an auth guard. Page role redirects match the permission map. WhatsApp sender uses a timing-safe bearer token. Shop PINs are scrypt-hashed with signed httpOnly cookies. `.env*`, backups and the WhatsApp login are git-ignored. No SQL built from strings (Drizzle `sql` templates). | **Measured/Code** | — | — | — | — |

### 2.4 Workflow and UI faults (from the mobile pass)

| ID | Screen | Issue | Evidence | Sev | Fix | Cx |
|---|---|---|---|---|---|---|
| UI-01 | Inventory (also seen once on Master) | **WITHDRAWN 15 Dec — test artefact, not a bug** (Puppeteer reloads the page when phone emulation changes; the check ran before the dev build applied the tab; with proper waits all tabs persist). Original note: Resizing or rotating across the phone/desktop layout resets the tab (Movements → Overview) while the address still says `#movements`. It stays wrong after going back. | **Measured** (reproduced) | Medium | Tab state follows the hash in both layouts (`use-hash-tab`). | S |
| UI-02 | Master → Users at tablet width (768) | **FIXED 15 Dec (d84482d, not live yet).** The table is squeezed by the sidebar. Words break mid-word ("Hars h", "Salesma n") and the Assign Role column is cut off. | **Measured** (screenshot) | Medium | Card layout below ~1024 px, or collapse the sidebar on tablets. | S–M |
| UI-03 | Master → Retailers (360) | **FIXED 15 Dec (d84482d, not live yet).** The "Active" badge wraps into "Activ / e" next to long party names. | **Measured** | Low | `whitespace-nowrap shrink-0` on badges. | S |
| UI-04 | Inventory header (360) | **FIXED 15 Dec (d84482d, not live yet).** The Photos/Stocktake buttons overlap the subtitle. | **Measured** | Low | Header wraps below the title on narrow screens. | S |
| UI-05 | Salesman New order (360) | **FIXED 15 Dec (d84482d, not live yet).** The selected "Shayona Shoe Palace" pill crowds into "Sai"; the 5-item bottom bar wraps "Orders & Billing" onto two lines. | **Measured** | Low | Shorter labels ("Shayona" / "Sai" / "Cash"), one-line nav labels. | S |
| UI-06 | Everywhere | Same thing, four names: Vendor (salesman form), Retailer (Master), Party (Payments), Shopkeeper (orders). | **Measured** | Low | Owner chose **Party** (15 Dec); use it on every staff screen. | S |
| UI-07 | Dispatcher, Master, Biller | Many touch targets are 28–32 px (guideline 44 px): 100+ on Dispatcher, 50+ on Master → Articles. Text under 11 px is common in Master tables (2,800 elements on Retailers) and the biller list. | **Measured** (automated counts) | Low–Medium | Shared size tokens: min 40–44 px targets on touch screens, min 12 px text. | M |

### 2.5 Features: keep / improve / merge / remove / future

Nothing is removed without approval. All candidates are listed for a decision.

| Feature | Verdict | Reason / impact |
|---|---|---|
| Orders, Billing, Dispatch, Payments, Inventory, Stocktake, Purchases, Master, Retailer shop, Reports | **KEEP** | Core chain; integrity verified. |
| Salesman auto-refresh (30 s) | **IMPROVE** | PERF-01. |
| Master page (all tabs loaded at once) | **IMPROVE** | PERF-03. |
| `/orders/picker` route + `orders/picker` dashboard | **DONE 15 Dec (7fe29e2)** | The screen itself was already removed on 7 Dec; what remains is a 5-line redirect to /orders, KEPT so old bookmarks do not end on "page not found". Removed instead: 9 dead revalidatePath('/orders/picker') calls. |
| Two offline mechanisms: scan queue (`lib/offline-queue.ts` + `sync-engine.ts`) and outbox (`lib/outbox*.ts`) | **MERGE** (later) | Same job (save on the phone, send later), two codebases to keep correct. |
| Two translation mechanisms (`lib/translations.ts` and `lib/i18n`) | **FUTURE** (re-assessed 15 Dec) | Different jobs: a small keyed list (menus, Home) and the whole-screen DOM translator (hi.json). Merging gains little and risks Hindi text regressions. |
| `lib/qr-parser.ts` compatibility adapter over `lib/qr/parser.ts` | **KEEP** (re-assessed 15 Dec) | Not a duplicate: it converts the parser's result into the shape 6 screens use. Merging = rewriting the billing/scanner scan paths (the most critical code) for no visible gain; 3 of the 6 files are being edited by another session. |
| Legacy tables `legacy_scans` and `article_duplicate_archive` (+ `npm run db:import-legacy-scans`) | **DONE 15 Dec: migration 0043 on TEST and LIVE (LIVE backup 2026-12-15T17-10-43-642Z); code LIVE main a446ea0** | **Measured on TEST:** both have 0 rows; no app code reads them (only `lib/db/schema.ts` defines `legacy_scans`). Drop needs a migration on TEST then LIVE, with a backup. Small storage gain; the benefit is a clearer schema. |
| Voice order, Delivery confirmation (0036 applied nowhere), Collections labs, Split bills (planned), Shop UPI payments (waiting for bank samples), Photo-label OCR (uncommitted) | **FUTURE** | Unfinished work on side branches or uncommitted. Track here so it is not lost or half-shipped. |
| Missing: scheduled backups, error monitoring, schema-version check after release, end-to-end workflow tests | **ADD** | See §2.6. |

### 2.6 Production readiness and code quality

| ID | Issue | Evidence | Sev | Fix | Cx |
|---|---|---|---|---|---|
| OPS-01 | `docs/runbooks/production-release.md` still names `ep-royal-tooth` (now the TEST DB) as production and `ep-damp-scene` (expired) as development. Anyone following it touches the wrong database. | **Code** | High | Rewrite for LIVE = ep-fancy-feather, TEST = ep-royal-tooth; add the post-release migration check. | S |
| OPS-02 | LIVE backups are manual JSONL copies on this laptop (`backups/`, 341 MB, git-ignored), plus an occasional SSD copy. Nothing is scheduled or kept off-site, and restores are not tested regularly. Neon Free keeps only a short history window. | **Measured** (folder) | **High** | Daily backup at a fixed working hour (when the DB is awake anyway) to **Google Drive** (owner, 15 Dec); monthly restore test into a TEST schema. | M |
| OPS-03 | A release can go out without its migration. On 15 Dec, 0041 was missing on LIVE until applied by hand. | Memory note, 15 Dec | Medium | A health check that compares the code's expected migration with `schema_migrations`; a release checklist step `npm run db:status -- --env-file .env.neon`. | S |
| OPS-04 | No error monitoring: only Vercel function logs (short retention). Client errors are not collected. | **Code** | Medium | **Owner, 15 Dec:** a free external service (no extra DB load). | S–M |
| OPS-05 | Several Claude sessions share one working tree and branch. This has already caused lost and reverted commits (24 Nov, 4 Dec, 14 Dec). | Memory notes | Medium (process) | One git worktree per session/feature branch, merged into development. | S |
| OPS-06 | From the owner's laptop connection on 15 Dec, every request to Vercel's standard address range (76.76.21.21, 216.198.79.x, 64.29.17.x) took 15–60 s, **including a static file and the deployment from before the release**, while Google, vercel.com and nextjs.org on their own addresses answered in 0.3–0.6 s. Forcing nextjs.org through 76.76.21.21 made it 58 s. So it is the internet route, not the app; a custom domain would use the same addresses and not help. | **Measured** (curl timings) | High if staff phones see it | Owner checks the site on a phone with mobile data and on the office Wi-Fi. If only one provider is slow: report it to that provider / use the other. If it lasts: ask Vercel support with the timings. No code change. | — |
| CODE-01 | Very large components: salesman-dashboard 3,167 lines, biller-dashboard 2,826, billing-scanner-page 1,951. They are hard to change safely, and every change risks the busiest screens. | **Measured** (wc) | Medium | Split by view (list / new order / detail; queue / scan / receipts) only when a stage touches them. No big-bang rewrite. | L (incremental) |
| CODE-02 | `eslint .` fails with 15 errors (unused destructured variables in 2 files; a CommonJS script linted as ESM), so lint cannot be used as a gate. | **Measured** | Low | Fix the 2 files; lint `scripts/**/*.cjs` as CommonJS. | S |
| CODE-03 | Test files are hand-listed in `package.json`, so a new test file is easily left out. | **Code** | Low | Use a glob (`tests/**/*.test.ts`, `tests/db/*.test.ts`). | S |
| CODE-04 | Type safety is good: `tsc` clean, 10 `any`, 0 `@ts-ignore`, 31 eslint-disable lines. | **Measured** | — | — | — |

## 3. Implementation stages (recommended order)

The order differs from the default in one place. **PERF-01 is first**, together with integrity, because it can take
the live app down (Neon Free suspension). It is a small, low-risk change.

| Stage | Contents | Why here | Needs from owner |
|---|---|---|---|
| **1. Keep the live app up + protect data** | PERF-01, OPS-02 (scheduled backup), OPS-01 (runbook), OPS-03 (migration check), BIZ-01 | Availability and recoverability come before everything else. | Approve start (backup storage: Google Drive, decided) |
| **2. Security** | SEC-01, SEC-02, SEC-04, SEC-03 | Small, isolated fixes. | Approve; decide SEC-05 |
| **3. Broken workflows** | BIZ-03 data clean-up list (UI-01 withdrawn, BIZ-02 closed) | Workflow-level faults found in the audit. | Party-name clean-up |
| **4. Database** | DB-01 (2 indexes, migration), DB-03, DB-05 on TEST | Needs a migration on TEST and then LIVE. | Approve migration |
| **5. Performance** | PERF-02 (catalogue out of page HTML), PERF-03 (Master per tab) | Builds on Stage 1; measure before/after. | Approve |
| **6. Feature clean-up** | Remove `/orders/picker`; merge translations and the QR adapter; inspect legacy tables | Only after approval, item by item. | Approve each removal |
| **7. Mobile fixes** | UI-02 … UI-05, UI-07 | After the logic is stable. | — |
| **8. UI standardisation** | One word for "party"; touch-target and text-size tokens; shared header/badge/table patterns | Uses the findings of Stage 7. | Pick terminology |
| **9. Code quality** | CODE-01 (incremental splits), CODE-02, CODE-03, merge offline mechanisms | Lower risk once tests and monitoring exist. | — |
| **10. Production readiness + regression** | OPS-04 monitoring, OPS-05 worktrees, scripted end-to-end workflow test on TEST, full regression | Final gate. | Choose monitoring option |

Each stage: Git checkpoint on `development` → change → `npm run typecheck`, `npm test`, `npm run test:db` (TEST) →
targeted browser check → docs updated → owner review. No push, merge, deploy or LIVE migration without explicit
approval.

### Stage 1 (15 Dec 2026) — LIVE since 15 Dec (main 7017c03, Vercel Ready in 45 s; no migration)

Checkpoint before the stage: `99f7a3e`.

| Item | Commit | What changed | Verified |
|---|---|---|---|
| PERF-01 | `71bde27` | Salesman list refreshes only its orders (`getSalesmanOrders`) when shown, on return to the screen and every 60 s while visible; stops after 10 min without a tap. Admin hub keeps its one-tab loader on the same timing. | Browser on TEST: New order view 0 refreshes in 70 s (was 2 × 248 KB + catalogue); list view 1 × 0.4 KB per minute; admin hub 1/min, no console errors. 5 unit tests. |
| OPS-01 | `a1206a4` | `docs/runbooks/production-release.md` rewritten for LIVE = ep-fancy-feather / TEST = ep-royal-tooth; the 18 Nov runbook kept as `2026-11-18-first-release.md` with a "do not follow" banner. | Every command checked against the scripts' real options. |
| OPS-03 | `b903bea` | `migrate.ts status --fail-if-pending` (exit 2) and `npm run db:check-live`; required step 4 of the runbook. | Run on TEST: "All migrations applied.", exit 0. |
| BIZ-01 | `23f50a2` | Biller screen sends the status it saw; a repeated request returns the existing bill; a different bill on an order someone else just billed is refused. No migration. | 3 unit + 5 DB tests; existing billing DB suites 27/27. |
| OPS-02 | `f094597` | `backup.ts --gzip --keep-days`, restore reads `.gz`, `scripts/db/daily-backup.cmd` for Task Scheduler (Google Drive folder, 30 days, OK/FAILED marker files). | TEST: 17 MB → 1.6 MB; restore of the gzip copy into a scratch schema 63/63 tables, consistency checks pass; success and failure markers. Read-only LIVE login `backup_reader` created 15 Dec after a LIVE backup (writes refused twice over; its backup = full-login backup, 63 tables / 43,640 rows; 1.0 MB). **Not yet scheduled:** owner sets up the office PC with docs/runbooks/daily-backup-setup.md. |

Still to do for OPS-02 (owner): set up the office PC with [docs/runbooks/daily-backup-setup.md](docs/runbooks/daily-backup-setup.md)
(Node.js, Git, Google Drive for desktop, copy `.env.backup` by pen drive, schedule 13:30), then check Drive for
LAST-BACKUP-OK.txt. First monthly restore test: mid-January 2027.

### Stage 2 — Security (15 Dec 2026) — LIVE since 15 Dec (main a49f931, no migration)

Owner rule for every change from here (15 Dec 2026): **fine with changes as long as they do not slow the app.**

| Item | Commit | What changed | Speed impact | Verified |
|---|---|---|---|---|
| SEC-01 | `e0c4804` | A salesman (without an all-orders role) gets "Order not found" for another salesman's order in `getSalesmanOrderWithItems` / `getOrderWithItems`. | none — one more condition in the same query | Dev on TEST, real action calls: salesman refused another's order and gets his own (temporary order, removed); admin + dispatcher unchanged. |
| SEC-02 | `f23256e` | Shop PIN: an attempt is reserved atomically before the PIN is checked; the last try locks for 15 min; a stuck count self-heals (`lib/shop/pin-attempts.ts`). | +1 small UPDATE on a successful sign-in (~5 ms, rare) | DB test: 20 wrong PINs at once → exactly 5 checked, then locked; 5 tests; existing shop tests pass. |
| SEC-03 | `f6dafac` | **Was not a real gap**: measured that `sslmode=require` in the URL already made pg verify Neon's certificate. The misleading `rejectUnauthorized: false` now says `true`. | none | TEST and LIVE connect verified with and without sslmode in the URL. |
| SEC-04 | `0b31232` | X-Frame-Options SAMEORIGIN, frame-ancestors 'self', nosniff, Referrer-Policy, Permissions-Policy (camera/mic/location for this site). Full CSP not set (needs a report-only trial). | none | Headers present; shop editor frame loads; no policy errors on 6 screens. |

### Stage 3 — Broken workflows (15 Dec 2026)

| Item | Result |
|---|---|
| UI-01 tab reset | **Withdrawn — not a bug.** Re-tested with reload detection: a test-tool artefact (page reload on emulation change + slow dev hydration). Nothing to change. |
| BIZ-03 phone numbers in party names | Review list made from LIVE with the read-only login (nothing changed): 282 of 905 names contain a number; in 262 it is already the party's phone field (nothing lost by removing it); 20 have a non-mobile number to check; 26 would clash with another party's name after the change (keep area/town). Rule: remove only phone numbers, keep area text in brackets. File (customer phones, outside git): `D:/Projects/shayona-audit-2026-12-15/party-name-cleanup-2026-12-15.xlsx`. **Waiting for the owner's decisions** (OK / change / skip per row); then one LIVE transaction after a backup, with an audit record and a catalogue version bump. |



### Owner report 15 Dec: "Inventory took 7 s" (PERF-05) — LIVE since 15 Dec (main f6d721f)

Site itself fast on the owner's phone (so OPS-06 is this laptop's connection only). Measured: database time on LIVE
(read-only login) 0.2–0.6 s for the page + 0.6–0.75 s for the Overview figures; the phone then waited for a second
request (Overview, 346 KB) after the page arrived, and switching tabs and back re-fetched everything. Fix: Overview
figures start on the server with the page and stream in the same response; the Overview stays mounted once shown.
Dev, phone with 4× slower CPU: Overview visible 2.1 s (was 3.7 s) first time, 1.4 s (was 2.7 s) after; Stock →
Overview 0.8–0.9 s with 0 server calls (was 3.8 s). The rest of a slow FIRST open of the day is Neon waking up
(0.25 CU) + Vercel starting the function — infrastructure, not code. Freshness: page figures used only if Overview opens
within 2 min; Refresh button unchanged.

### Stage 4 — Database (15 Dec 2026)

| Item | Result |
|---|---|
| DB-01 | Migration **0042** (`0a29311`): indexes `order_items("orderId")`, `bill_lines("orderId")`. TEST: one order's lines Seq Scan 47 pages 5.5 ms → Index Scan 2 pages 0.04 ms. Applied on TEST and, after backup `2026-12-15T11-57-36-033Z`, on **LIVE** (349 ms). Order/billing DB suites pass. The code needs no change, so LIVE has the index already. |
| DB-02 | Deferred on evidence: orders (258 on TEST, 20 on LIVE) and sale_bills are still tiny; re-measure with pg_stat_statements when LIVE passes ~5,000 orders. |
| DB-05 | pg_stat_statements on TEST (done earlier). |
| DB-03 | Moves to Stage 5 with PERF-02 (same code). |


### Owner report 15 Dec: "a tap gives no sign it is loading" (UX-01) — LIVE since 15 Dec (main ea2496b)

Cause: Next shows a page's loading screen only once the server answers (1–3 s on a cold start), and the Home tiles
navigate with router.push (never prefetched). Fix: an app-wide busy bar (components/busy-bar.tsx) that appears
within ~0.15 s of a tap while a page change or server action started by that tap is waiting (background refreshes
excluded), and the tapped Home tile shows a spinner + "Opening…" at once. No server/DB cost. Measured on a slow
connection: tile 0.06 s, bar 0.15 s, page 1.6 s (nothing was shown before).

### Stage 5 — Performance (15 Dec 2026) — all LIVE (main ea2496b; part 2 main 4b12607)

| Item | Commit | Result |
|---|---|---|
| PERF-02 + DB-03 | `ed01279` | /orders, /orders/salesman, /orders/biller send only the catalogue version; screens use the phone's saved copy (re-downloaded only after a Master edit; old copy used meanwhile). Dispatcher gets no catalogue; full retailer rows only for billers. Salesman page 2,606 → 67 KB (~1.4 → 0.2–0.4 s), biller 2,973 → 591 KB, dispatcher 2,752 → 213 KB; a salesman visit no longer reads the catalogue tables. Trade-off: a phone's very first visit waits ~2–3 s for article search (one-time download). Found while testing: text typed before a page becomes interactive can be lost — normal for server-drawn pages, not caused by this change (smaller pages shorten that moment). |
| PERF-03 part 1 | `890a951` | Master → Retailers draws 100 parties at a time (was all 905, twice): accountant /master 5,153 → 2,218 KB. |
| PERF-03 part 2 | `6ff4b29` (LIVE, main 4b12607 — released alone; another session's unreleased bill-number commit c7acda6 left out) | Articles (~1.1 MB) and retailers (~0.35 MB) start with the page but stream in behind it; Master shows at once. Same server, same moment, 10 runs: Master shown 2.03 → 0.43 s; articles data 1.97 → 1.52 s (another 5-run sample 1.33 → 1.49 s: within noise, no slowdown). Same database work. Only page.tsx + master-dashboard.tsx changed (the other session's tab edits untouched). |

## 4. Per-change cost statement for Stage 1 (as required by AGENTS.md)

**PERF-01: salesman list refresh**
- Today: about 8 DB queries and ≈2 MB read from Neon every 30 s per open salesman screen; 248 KB sent to the phone.
- Proposed: 1 indexed query returning only changed order rows (typically < 2 KB), or none until the screen regains
  focus or the user saves.
- Expected response: < 150 ms warm.
- Compute: removes the 30-second wake-ups; the DB can suspend when phones are idle.
- Consistency risk: the list may be up to one refresh interval stale. The order detail and every save still read
  fresh data from the server, so no business data is cached.

**OPS-02: scheduled backup**
- One read of every table once a day (~1–2 MB at today's size), run at a working hour when the DB is already awake.
  No writes to LIVE.

**DB-01: indexes**
- Two `CREATE INDEX` statements (needs approval). Each order/bill insert does slightly more write work. Detail reads
  go from O(table) to O(rows of that order).

## 5. Owner decisions

Answered 15 Dec 2026:

| # | Question | Decision | Effect |
|---|---|---|---|
| 1 | Where should daily backups go? | **Google Drive** (business account) | OPS-02 writes the daily backup to Google Drive. |
| 2 | Stale unbilled orders | The 137 old pending orders on TEST were **test orders** | BIZ-02 closed; no close rule for now. Revisit only if real orders pile up on LIVE. |
| 3 | Picker sees Inventory + Stocktake report? Salesmen see every party's balance? | **Yes and yes** | SEC-05 closed; access stays as it is. |
| 5 | Remove the dead `/orders/picker` screen? | **Yes** | Approved for Stage 6. |
| 6 | Error monitoring | **Free external service** (no extra DB load) | OPS-04: pick a free-tier service in Stage 10; errors are sent from the browser/server, never written to Neon. |
| 7 | Enable `pg_stat_statements` on TEST | **Yes**, done 15 Dec 2026 (version 1.12) | DB-05 done on TEST. Note: Neon resets these statistics whenever the compute suspends, so each measurement must be taken in one awake session. |

| 4 | One word for the shops we sell to | **Party** | UI-06: staff screens say Party everywhere (Stage 8). |
| — | How backups reach Google Drive | **Office PC**: scheduled task saves into a Google Drive for desktop folder | OPS-02 built that way. |
| — | Backup computer, time, login | **A different office PC, 13:30 daily, read-only LIVE login** | `backup_reader` created on LIVE 15 Dec; `daily-backup.cmd` uses `.env.backup` by default. |
| — | Start Stage 1 | **Approved** 15 Dec (development branch, TEST DB only; nothing live without a separate OK) | Stage 1 in progress. |
