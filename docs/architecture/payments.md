# Payments: what retailers owe (party ledger)

Status: built on development, 23–24 Nov 2026 (migration 0017, steps 1–10). Not on production yet.
Owner decisions are in this file; ask the owner before changing any of them.

## Model (after ERPNext's Payment Ledger)

Every movement of money owed is one **ledger row**; a payment settles a bill through an
**allocation** ("against"). Nothing is ever edited or deleted: a mistake is a **reversal** row with a
reason. All money is integer **paise**; dates are business dates in IST.

| Table | What it holds |
| --- | --- |
| `sale_bills` | The frozen amounts of every bill (type, discount, GST, round-off, total), written in the billing transaction. Only status columns change (cancel). |
| `payments` | Money received: cash / UPI / cheque / bank. `clientId` makes a retry record once. Status `pending` (cheque in hand) → `active` (counted) → `bounced` / `reversed`; `pending` → `returned`. |
| `party_ledger_entries` | Append-only. `+` = the party owes more (bill, opening, charge); `−` = owes less (payment, discount, advance). Kinds: opening, bill, payment, charge, discount, adjustment, reversal. |
| `party_allocations` | Which credit pays which debit. Undo = a negative row pointing at the original. A deferred trigger refuses over- or under-allocation at commit. |
| `party_balances` | Balance per party, kept **only** by a trigger on the ledger (like stock). |
| `party_open_items` (view) | Debits with money unpaid; credits not yet used (advance). |

Checks (`npm run db:verify`): `party_balance_mismatches` and `party_open_item_mismatches` must be
empty — balance = sum of entries = unpaid − advance. Every DB test ends with these checks.

Every write locks the party's `retailers` row first, so two writes for one party never set the same
money twice.

## Bills (steps 2a, 2b, rates)

- **Bill types** (owner, 23 Nov): within the state (4.75 % discount + CGST 2.5 + SGST 2.5), outside the
  state (4.75 % + IGST 5), without GST (no 4.75 %, own number series `sale_bill_untaxed`, prefix E),
  walk-in (name only, without GST, typed discount, paid at once, **no ledger entry**).
  Three bill counters (owner, 2 Dec): Shayona = GST bills (`sale_bill`); Sai = without GST for parties
  (`sale_bill_untaxed`, prefix E); cash walk-in = `sale_bill_walkin`, prefix W, row created by the first
  walk-in bill or Master save (no migration). Each has its own Next bill number in Master → Bill template.
- The bill type comes from the retailer (`retailers.taxType`, Master → Retailers) and can be changed
  on one bill. The **rates** default from Master → Bill template and can be changed on one bill;
  each bill saves what it used, so a reprint never changes. Round-off to the rupee on new bills.
- Arithmetic: `lib/billing/bill-totals.ts` (one function for screen, saved bill, print, PDF).
- `freezeSaleBill` writes the bill and its ledger entry in one statement; `cancelSaleBill` marks it
  cancelled, frees what was set against it (it becomes advance) and reverses its entries.
- A new party bill takes the party's **advance**, oldest first (`applyAdvance`, called by the billing
  actions — not by `freezeSaleBill`, because Edit bill re-attaches its own payments).
- Billing needs a master retailer (except walk-in). Bills are never deleted: Cancel bill, with a reason.

## Payments (step 4) — `lib/payments/payments.ts`

- **Cash / UPI / bank** count at once: discounts first (each against its bill), then the payment is
  set against bills as typed, else **oldest first**; the rest is advance.
- **Cheque** (owner, 23 Nov): only "cheque received" (pending, no ledger entry, not in the balance)
  until **deposited**; it is counted from the deposit date and set against bills then. Returned
  before deposit = never counted. **Bounced** = its rows reversed (bills unpaid again) + optional
  bounce charge (`charge`, stays owed; advance is not applied to it automatically).
- **Reverse** a counted payment recorded by mistake, with a reason (its discounts come off too).
- **Early-payment discount** (owner, 23 Nov): some parties, own % (`earlyPayDiscountBp`) within own
  days (`earlyPayDays`), on the amount **before GST**. Not a formula ("it's subjective"): the screen
  pre-fills the suggestion (`lib/payments/early-discount.ts`); the accountant changes or unticks it.
  A plain ledger `discount` against the bill; GST on the bill is unchanged. A GST credit note is a
  later step.
- Receipt numbers R1, R2 … (`document_sequences` 'payment_receipt').
- Bank and cheque confirmation from the **bank statement** is a later step (needs a sample statement).

## Cash and bank slips (24 Nov 2026, migration 0019) — `lib/payments/slips.ts`

Like the old software: a numbered **slip** holds one day's receipts from many parties — a cash slip,
or a bank slip for one of the shop's banks. Owner decisions: banks are kept in **Master → Banks**
(add / edit / retire; never a fixed list); cash slips C1, C2 …, each bank its own series with its own
prefix (e.g. SBI/1); one slip per day for cash and per bank — the same day's slip takes more lines
later; a wrong line is reversed with a reason (shown struck out). Every payment is recorded **into**
cash or a bank (Record payment → Into); bank lines are UPI / bank transfer / cheque, and a cheque on a
bank slip is a deposited cheque (counted on the slip date). Cheques and UPI land in different banks and
will be confirmed from each bank's statement (statement import: next step). Receipt no. = slip no. +
line (C12-3). Per line, the money goes to the oldest bill first; any other bill can be chosen.
Payments → Slips shows a day's slip (lines, total, Print, Reverse, Add entry). Cost: opening the day's
slip +1–3 statements in the payment's transaction; a slip view is 1 query.

## Bank statement import (25 Nov 2026, migration 0020) — `lib/payments/statements.ts`

Owner: UPI and cheques come into different banks; payer names differ from retailer names; "entries
should be accurate". So **nothing reaches a ledger until a person confirms the line**.
- Upload a bank's Excel / CSV statement (Payments → Bank statement). The columns (date, details,
  reference, credit / debit or amount + Dr/Cr) are chosen once and saved on the bank
  (`statementColumns`); they are guessed from the header the first time. `lineKey` (bank, date, amounts,
  reference, details, occurrence) makes an overlapping file add nothing twice.
- **PDF statements** (25 Nov 2026, `lib/payments/statement-pdf.ts`): the table is rebuilt from the text
  positions (column headings Date / Particulars / Chq No. / Value Date / Debit / Credit / Balance;
  particulars wrapping below their row and across pages; Balance B/F, C/F, totals skipped). Written from
  The Sarvodaya Sahakari Bank's "Statement Of Accounts". A PDF is imported **only** when every balance =
  the one before + credit − debit, and the closing balance, totals and debit / credit counts at the end
  match; otherwise nothing is imported (download Excel / CSV). A PDF's columns are not saved on the bank.
  Another bank's PDF layout may need its own sample.
- **Set aside on import** (`setAsideNonPayments`, every file type): money in that the same file proves is
  not a payment is saved as *ignored* with the reason — a bounced cheque (credit taken back by a
  "return" debit with the same amount and cheque no. within 10 days; Sarvodaya prints "By-Outward
  Return …" then "To-Outward Return Clg Return …") and a reversal ("… Rev" after the same amount went out
  with the same long reference). If a bounced cheque was typed on a slip, mark it Bounced in Payments &
  cheques (the reason says so).
- Clearing lines give the drawer's name as the payer ("By-Clg. NAME Br-, Chq : n" → `NAME`) and the
  cheque no. of any length when labelled ("Chq : 43"). A typed payment is a ✓ match only when its cheque
  no. equals the line's (or its UTR is in the line). A party whose name equals the payer's name is
  suggested (pre-filled, "(same name)", never pre-ticked) until the payer is learnt.
- Each money-in line shows: **typed on the slip** (a payment on that bank, same amount, close date;
  ✓ when its cheque no. / UTR is in the line) → confirming links it, nothing is added; **known payer**
  (`payer_aliases`: UPI ID or cleaned name → parties, learnt on confirm; one payer may pay for several
  shops); else choose the party, or **split** across parties (must add up exactly).
- **Exact** (pre-ticked; one click confirms all): one ✓ typed payment, or one known payer whose amount
  equals one of that party's unpaid bills. Everything else is confirmed line by line.
- Confirming a party line = a payment on that bank's slip for the statement date (UPI / transfer /
  cheque from the details), set against the oldest bills, `payments.statementLineId` set. A typed
  payment may be linked once (the payments guard allows only that change). Lines that are not party
  payments are ignored with a reason; money out is listed, never posted.
- Cost: preview 1 query; import 1 transaction (3 statements + audit); review list 1 query; confirm
  1 transaction (~8 statements per new payment). Reading a PDF and the set-aside checks add no queries.

## Opening balances (step 6) — `lib/payments/opening.ts`

What parties owed (or had paid in advance) before the app, as of go-live: one row per party or per
old bill (kind `opening`, `+` owes / `−` advance). One at a time, or Excel / CSV upload with a
preview (party by name or code; DD/MM/YYYY; Dr/Cr or a minus amount = advance). The ledger key is
party + date + bill no. + amount, so the same file twice adds nothing; a row re-entered after its
reversal gets `…:r2`. After saving, each party's dues and advance are matched oldest first
(`settleParties`, one statement). Production has nothing before go-live to backfill.

`scripts/billing/backfill-sale-bills.ts` saves amounts for bills made before migration 0017 (dry run
by default; `--apply` on the development database only; no ledger entry unless `--ledger`). Run on
dev 24 Nov: 1 bill.

## Credit notes (24 Nov 2026, migration 0018) — `lib/payments/credit-notes.ts`

Owner: both kinds; against a bill or none; amount typed before GST; own series CN1, CN2 … (Master →
Bill template → Credit note numbers).
- **Money** (discount / rate difference): amount before GST; GST added at the bill's saved rates, or —
  no bill — at the chosen bill type's Master rates (`lib/payments/credit-note-math.ts`); total
  rounded to the rupee. Can be cancelled with a reason (ledger reversed; the number stays used).
- **Goods returned**: needs the bill; each box of that bill is scanned; its stock-out is reversed (back
  in stock) and the box is marked `returned` on the bill (`bill_scans.creditNoteId`). The amount is
  what those boxes were billed at. Cannot be cancelled (bill the boxes again).
- Ledger: one `credit_note` entry (−), set against its bill first, then the oldest unpaid bills; the
  rest is advance. Printed as "CREDIT NOTE (GST)" with the original bill no. and date.
- Saving: 1 transaction, ~9 statements + audit (+1 query per scanned box while scanning).

## Credit hold and terms (steps 7–9) — `lib/payments/credit.ts`

- A party with anything unpaid longer than its **credit days** (`retailers.creditDays`, default 90)
  cannot get a **new order** or a **Direct bill**; an admin can tick "Allow anyway" (audited:
  `order.credit_override`, `direct_bill.credit_override`). Retailer shop orders are not checked.
  Billing an order already taken is not blocked. The **credit limit** only warns.
- The order form and Direct bill show the party's balance / hold when the party is chosen.
- Receipts and bill details show **Paid / Part-paid / Unpaid**.
- Master → Retailers: bill type, credit days, credit limit, early-payment discount % and days.

## Salesman collections (owner 26 Nov – 6 Dec 2026, migration 0031) — `lib/payments/collections.ts`

- The salesman, at the shop (`payments.collect`: salesman, admin), records cash / UPI / cheque:
  party, amount; a cheque needs its number, bank and date. Saved as `payments.source = 'salesman'`,
  status `pending`: **not counted, no ledger entry**. He cannot edit or delete it.
- The shopkeeper is sent a receipt naming the amount, mode, salesman and receipt no. (email through
  the bill Gmail sender, after the answer; `receipt_messages` keeps the delivery state, Resend for a
  failed one). Until `RECEIPT_EMAIL_TO_PARTIES=on` every message goes to the shop's own inbox.
- The office (Payments → Collections) **accepts** it — counted that day, onto that day's cash / bank
  slip, oldest bills first, exactly like an office payment — or marks it **not handed over** (never
  counted; the shopkeeper is sent a correction). A cheque is accepted only on or after its date.
- Waiting collections stay out of the cheques-in-hand lists; Deposit / Return / Reverse refuse them.
  Once accepted it is an ordinary payment: bounce + bounce charge and the bank statement match work
  unchanged.
- Cost: record 1 transaction, 6 statements (+2 for the email afterwards); accept ~8; not handed
  over 5; the list 1 query (≤ 300 rows, `payments_collected_idx`).
- **No signal** (owner, 6 Dec 2026): Collect saves to the phone's outbox first (`lib/outbox.ts`,
  localStorage, one list per user), then sends (`sendCollectionAction` answers sent / try later /
  refused instead of throwing). `components/outbox-sync.tsx` sends what waits when the app opens,
  comes online or comes to the front, and once a minute only while something waits; a badge shows
  "n waiting" / "n not accepted". The day of the money is the phone's (`collectedAt`; at most 7
  days back, never ahead); a late one also lists on the day it arrived, marked "Sent late". The
  salesman's Payments page saves itself for offline once a day (`lib/offline-page.ts`).
- **New orders use the same outbox** (migration 0032, `orders."clientId"`, `lib/orders/new-order.ts`):
  the order saved under a clientId is returned before the credit check, and two sends at once
  still make one order (ON CONFLICT). Waiting / refused orders show on the salesman's Orders screen
  (`components/orders/phone-orders.tsx`) with "Back to Drafts"; the ORD number and order date are
  given when it reaches the server; editing a sent order still needs signal. The app opened with no
  signal starts on the saved Home page (`public/sw.js`), and New Order saves itself once a day.

## Screens — `/payments` (`payments.view`: admin, accountant, salesman; record: admin, accountant)

A salesman sees only **Collections** (his own, per day) and **Party statement**, with **+ Collect**;
the office sees every tab. The sidebar's sub-items follow the same rule (`lib/nav.ts`).

| Tab | What |
| --- | --- |
| Outstanding | Who owes what, by age 0–30 / 31–60 / 61–90 / 90+, totals, search, sort, 50 a page. |
| Collections | Money salesmen took at shops: per-salesman totals, Accept / Not handed over / Resend. |
| Payments & cheques | Cheques to deposit (Deposit / Return); last 60 days (Bounced / Reverse). |
| Party statement | Opening, entries with running balance, closing, unpaid now; Print, WhatsApp. |
| Credit notes | New credit note (money / goods returned), list, Print, Cancel (money only). |
| Opening balances | Add one, upload with preview, list with Reverse. |

Record payment: `n` (or the button) → party → amount → mode (← →) → Ctrl+Enter; receipt Print /
WhatsApp. `g y` opens Payments.

## Cost per action (AGENTS.md)

| Action | Database work |
| --- | --- |
| Open Payments | office: 3 queries in parallel (outstanding page, party list, banks); salesman: 2 (no outstanding) |
| Outstanding page / search / statement / payments list / openings list | 1 query each (GET `/api/payments`) |
| Choose a party (Record payment) | 1 query (`getPartyForPayment`) |
| Record payment | 1 transaction, ~7 statements + audit |
| Deposit / bounce / reverse / return | 1 transaction, 3–6 statements + audit |
| Opening upload | preview 2 queries; save 1 transaction (lock, 1 insert, 1 matching statement, audit) |
| Credit check (order form, Direct bill) | 1 query when the party is chosen; 1 query in the save |
| Bill with advance | +2 statements in the billing transaction (none applied when no advance) |

## Tests

`tests/db/payments.test.ts` (part payment, oldest first, chosen bills, advance → next bill, cancelled
bill frees money, idempotent retry, cheque pending → deposit → bounce + charge, return, early
discount, reverse, outstanding ageing, statement running balance, opening balances, credit hold),
`tests/db/sale-bills.test.ts`, `tests/db/collections.test.ts` (collect, accept, not handed over,
post-dated cheque, bounce of an accepted cheque), `tests/bill/bill-totals.test.ts`, `tests/payments/*.test.ts`.

## Later (not built; room left in the design)

Supplier side (what we owe Relaxo) in its own `supplier_*` tables. Receipts by WhatsApp: only the
sender in `sendMessage` changes; the wording (`receipt-message.ts`) is shared.
