# Purchases: expected stock, carton receiving, verification

Status: built on development, 18–19 Nov 2026 (migrations 0007, 0008). Home → Purchases.
Owner decisions: bill PDFs by upload now, Yahoo mail later; a matched carton adds its contents to
stock at once (as 'carton' stock); bills not received 5 days after the bill date are overdue.

## Bills → expected stock

- **Upload** (admin, accountant): one or more Relaxo bill PDFs (`POST /api/purchases/upload`).
  The PDF is read in memory and not stored; the bill and its lines are saved
  (`purchase_bills`, `purchase_bill_lines`). Same reference or same file again → skipped.
- **Reader** (`lib/purchases/relaxo-bill.ts`): the Relaxo "PERFORMA INVOICE" layout. Each line:
  article code, colour code, size range (e.g. `PUG186G-DTDT0810` = 8–10), pack letter (`A`),
  cartons, pairs per carton, pairs, MRP, rate, amount. Wrapped lines (long descriptions) are
  joined. The bill is refused unless Σ cartons and Σ pairs equal the bill's Total row and every
  line has cartons × pairs/ctn = pairs. Checked on the four sample bills (Aug–Sep 2026): all match.
- **Expected on** = bill date + 5 days. Overdue = not fully received after that.
- **Division** is not printed on the bill: suggested from the article codes by majority, with the
  owner's rule (19 Nov 2026, "mostly"): S… → Sparx, P… → Flite PU, F… → Flite EVA, anything else
  (BH, CU Cushion, HL Hi-Lite …) → Bahamas (`lib/qr-config.ts`). Changeable on the bill.
- **Carton assortment per line** (rule of 22 Nov 2026, `lib/purchases/assortment-match.ts`): of the
  active assortments with the bill's division, the line's pairs per carton and size range (code
  0810 → `810`), the most specific is **proposed**: its "only for" names the article code > names
  its family (`PUB*`) > any article; then the article's own segment (from the article master) >
  "Any". A different segment never fits. When the best ones differ, nothing is proposed (the bill
  and the receiver choose). Every carton is still confirmed at receiving (below).

## Bills by mail (Check mail)

Relaxo mails every bill from `sys_admin@relaxofootwear.com` to the shop's Yahoo mailbox, one PDF per
mail, subject "Performa Invoice No <ref>". **Check mail** (admin, accountant) reads mails from that
sender in INBOX and the "Relaxo" folder (IMAP, read-only: nothing is moved or marked) and imports the
PDFs exactly like an upload (`lib/purchases/mail.ts`, `POST /api/purchases/check-mail`).

- Which mails: since one day before the newest mail already looked at (or the oldest mail that
  failed), the last 7 days on the first check, or from a date chosen on the screen. Up to 15 mails per
  press (time limit); the screen says when more are left.
- Each mail is recorded in `bill_mail_messages` (migration 0008) and never imported twice; failed
  mails are retried. A bill already uploaded by hand is recognised (same reference) and skipped.
- Attachments are fetched whole in one request: chunked downloads from Yahoo sometimes arrived cut
  short (48 KB of a 519 KB PDF) and were unreadable.
- Mailbox (env, never committed, set once in Vercel): `BILL_MAIL_IMAP_HOST`, `BILL_MAIL_USER`,
  `BILL_MAIL_PASSWORD` (a Yahoo **app password**), `BILL_MAIL_FROM`.
- **On / off + start date: an admin sets it on Purchases → Bills** (app setting `billMail.startDate`,
  table `app_settings`, migration 0009; audited; no redeploy). Off → Check mail hidden and refused;
  mails before the start date are never imported. Live site: switched on by the owner after the
  warehouse stocktake (owner, 19 Nov 2026). Development: 2026-08-01. Guide for the owner:
  `docs/guides/bill-mail.md`. On demand only — no polling.
- Checked 19 Nov 2026 on development: 7 bill mails of the last week → 7 bills (Sparx and Bahamas),
  matching the PDFs in Downloads byte for byte.

## Receiving cartons (warehouse, supervisor, admin)

Purchases → Receive: camera, USB/Bluetooth scanner or typed code. Each outer carton label
(article, colour, size range, pack letter, MRP, serial) is matched to the **oldest open bill line**
with the same article, colour, range and pack letter that still expects cartons (a chosen bill
first). One active receipt per carton label.

- **Confirm the assortment of every carton (owner, 22 Nov 2026).** A matched multi-size carton is
  first shown with its proposed pairs per size (nothing saved yet). The receiver presses **Confirm
  and receive**, or picks another assortment that fits, or — when none fits or none is right — types
  the pairs per size (must add up to the invoice's pairs per carton). A typed one is saved to
  Master → Assortments (only for this article when others with these pairs exist) and proposed for
  the next carton. Typed pairs equal to an assortment already there (same division, pairs, code, segment
  or "Any") use that one instead of a copy. There is no skip (owner: crucial for inventory): cartons
  scanned meanwhile wait in turn, and waiting cartons come back after a tab switch or reload.
  Single-size cartons, unexpected and duplicate ones are recorded at once as before.
- Matched + confirmed + every size is in the article master → contents enter stock at once: +pairs
  per size, provenance **carton**, movement `receipt`. A **single-size carton** needs no assortment
  (bill code `00`+size, e.g. `SF0192G-GFSL0007` = 24 pairs of size 7; the label reads `0007` too).
- Article or size not in the master → the carton is **checked against the bill only**; its stock
  comes from scanning the boxes inside with the warehouse scanner. It is never added later (its boxes
  may already have been scanned — that would count the pairs twice).
- Not on any open bill, or more cartons than the bill lists → **Unexpected** (no stock change).
- Label MRP different from the bill → received, with a warning.
- Undo a carton (admin, supervisor, accountant): its stock is reversed; refused if boxes from it
  were already scanned or billed (carton stock would go below zero).

## What the bills show (analysis, 19 Nov 2026, 63 bills 27 Aug – 17 Nov, 13,032 pairs)

- Packing (pairs per carton) is the same for an article + size range on every bill: the bill is a
  reliable source of packing per article. Sparx 12 or 24; Flite EVA 24/30/36; Flite PU 12–48; Bahamas 36.
- Every line has pack letter A. Single-size cartons appear on Sparx bills (5 lines).
- Flite EVA: 31 of 35 lines matched an assortment automatically. Sparx: no assortments yet
  (company list awaited); 84 of 118 Sparx lines are article + colour codes already in the master.
- One bill was Cushion (CU) and Hi-Lite (HL) articles: no division suggested.
- The bill does not give the split by size inside a carton — that only comes from the assortment.

## Carton stock and boxes

- Warehouse scanner: a box whose size has carton stock moves **carton → scanned** (−1 carton,
  +1 scanned) instead of adding a pair; undoing that scan moves it back.
- Warehouse scanner, carton label: a sealed carton already on the shelf is **counted at stocktake**
  (no bill, `match = 'stocktake'`); its label then cannot be received here. See
  `docs/architecture/stocktake-cartons.md`.
- Billing: a box not scanned in individually comes out of carton stock before hand-counted stock.
- Inventory shows "Carton received" movements; carton stock is valued at the carton label's MRP.

## Screens

Purchases → **Bills** (upload, open/all, progress, overdue, bill detail with lines, assortment
choice, received cartons, undo, cancel bill), **Receive**, **Expected stock** (pairs still to
arrive per article + colour + range), **Unexpected**.

## Performance (AGENTS.md)

| Action | Statements | Notes |
|---|---|---|
| Open Purchases | 2 in parallel | figures + bills |
| Upload a bill | in-memory PDF read + 1 transaction (~6 statements) | ~1–3 s per PDF on development |
| Bill detail | 4 (3 in parallel) | lines carry progress, assortment, options and the proposal |
| Scan a carton (confirm step) | 1 transaction, ~5 reads, no writes | multi-size cartons; ~0.2–0.4 s from Vercel |
| Receive a carton | 1 transaction, ~14 statements (+~6 when a typed assortment is saved) | ~1–2 s from a laptop to Neon; much less from Vercel |
| Expected stock / receipts | 1 each | |
| Undo a carton | 1 transaction, ~7 statements | |

Not cached; no polling. Receiving refreshes the header figures at most every 2 s.

## Not built yet / open

- Every bill seen so far (8 samples, 7 mails) is a "PERFORMA INVOICE"; the owner treats these as the
  actual bills. A separate tax invoice, if one ever comes, is not handled yet.
- Pack letter: "A" on every sample; owner's guess (19 Nov 2026): another letter such as "B" may be
  factory seconds. Used to match bill lines and labels; a carton with a letter other than A gets a warning.
- Flite PU articles and assortments are not in the master yet, so the four sample bills' cartons
  would be recorded but not added to stock until they are.

## Manual carton entry (label damaged), 20 Nov 2026

Purchases → Receive → **Manual entry** (`lib/purchases/manual-carton.ts`, `components/purchases/manual-carton-panel.tsx`):

1. Scan **one pair box** from the carton (camera, USB scanner or typed): article, colour, size, MRP, mfg month.
2. Choose the carton's **size range** from the open proforma invoice lines for that article + colour
   (only ranges that contain the box's size; chosen automatically when only one fits).
   **Pairs per carton always come from the invoice line** — never typed. Not on an open invoice →
   cannot be entered by hand (upload the invoice, or scan the boxes with the warehouse scanner).
3. Contents by size: the proposed assortment is preselected (same rule as scanning) and confirmed
   with **Receive carton**; the receiver may pick another that fits, or type pairs per size (must add
   up to the invoice's pairs per carton) and choose the segment — saved to **Master → Assortments**
   (source manual, audited; only for this article when others with these pairs exist) and proposed
   on the open lines it now fits; the article gets that segment if it had none.

The carton is then received exactly like a scanned one (same stock posting, same undo). The pair
box's label is the receipt key (`manual:box:…`), so one box cannot receive two cartons. 2 reads
for step 1; 1 transaction (~12–16 statements) to receive.

All scanners (warehouse, Direct Billing, order billing, receive) start the camera only when
"Scan with camera" is tapped.

## Transport: where the goods are (Safexpress), 2 Dec 2026

Relaxo sends every bill through Safexpress. The Bills list shows, per open bill, what Safexpress
last said: Booked / In transit (latest hub) / In Surat / Out for delivery / Delivered, with
Safexpress's expected delivery date and the day the waybill was made ("waybill made 29 Nov"); the bill
window adds the waybill number (the "GR No" on Relaxo's dispatch sheet). Filter "Transport" picks e.g.
all bills "In Surat"; the "Cartons in Surat" tile adds up the not-yet-received cartons of open bills In
Surat or Out for delivery (from the loaded list, no query); tapping it opens Bills filtered "In Surat:
Yes" (same rule, so the rows add up to the tile).

- **Lookup**: by the bill's RV invoice number (already read from the proforma PDF), on the service
  behind safexpress.com's public tracking (`lib/purchases/safexpress.ts`). ~0.35 s per bill, no login.
  The newer service on that page takes 20–47 s by invoice and mostly times out — not used.
  Undocumented: if Safexpress changes it, "Check transport" shows an error; nothing else is affected.
- **When**: "Check transport" on the Bills tab, and once when Purchases opens if nobody checked for
  2 hours. No polling. Asks only open bills of the last 30 days not yet delivered (max 80), 6 at a
  time, 12 s limit each. A delivered bill is never asked again (except once if it has a waybill but
  no waybill date yet — bills delivered before migration 0027).
- **Cost per check**: 1 read + 1 write (all answers in one UPDATE), POST /api/purchases/transport.
  Measured on dev: 31 bills in 1.8 s.
- **Kept**: latest answer only, on purchase_bills (migration 0024: transportWaybill, transportStatus,
  transportNote, transportAt, transportEta, transportCheckedAt; migration 0027: transportWaybillOn = the
  India date of the "Waybill Generated at …" event, kept once found). A bill Safexpress does not answer
  for keeps its previous status. Stock and receiving never depend on these columns.
- **Not with Safexpress** (owner, 3 Dec 2026): a bill Safexpress still does not know 3+ days after its
  bill date is shown in red as "Not with Safexpress – ask Relaxo which transport it went with" (Safexpress
  books every bill within a day). Screen only, no column. Mehta Trans Logistics (used Aug–Oct 2026) is
  no longer used, so other transporters are not tracked.
