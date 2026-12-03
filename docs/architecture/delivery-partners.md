# Delivery partners (owner, 4 Dec 2026)

Tempo drivers who take bills to the shops, and Pick Up of one or several bills by one driver.

## What the owner asked for

- Master → **Delivery partners**: name, contact number, the areas the driver goes to. An area can have
  several drivers. Admin and accountant edit it.
- On Pick Up (Orders → Dispatcher), suggest the drivers who go to the bill's area.
- Owner choices: one driver can take **several bills at once** ("Pick up together"); the dispatcher may
  still **type any name** (one-off driver); shop areas on the live retailer list are mostly blank or
  messy, so areas can be set from Pick Up and from Master → Delivery partners → "Shops with no area".

## Data (migration 0026)

- `delivery_partners` — name (unique, any case), phone, `areas text[]` (as typed), notes, status.
- `orders."deliveryPartnerId"` — the saved driver who took the bill; NULL for a typed one-off name and
  for every order before 0026. `orders."deliveryAgentName"` keeps the name as saved, so history does not
  change when a driver is renamed. A driver who took bills cannot be deleted (FK); make them inactive.

## Matching (lib/delivery/match.ts, in the browser, no query)

A driver's area matches a shop by, best first: the shop's area (4), a whole phrase of it ("Varachha" in
"Varachha Road", 3), its city (2), a whole phrase of its address (1). Case, spaces and punctuation are
ignored. For several bills, drivers covering the most bills come first ("2 of 3 bills").

## Queries per action

| Action | Queries | Notes |
|---|---|---|
| Dispatcher screen (3 places: /orders, /orders/dispatcher, admin hub tab) | 2 in parallel | bills with their shop (LATERAL join, by retailerId else party name) + active drivers. Before: bills + the whole retailer list. |
| Pick Up, one or many bills | 1 statement | `dispatchBills`: only bills still `billed` change; open admin edits are discarded and their boxes freed (same as `discardOpenOrderDrafts`). Returns the ids picked up; the screen says how many were skipped. |
| Set a shop's area | 1 transaction, 4 statements | lock + update + catalogue version bump + audit. |
| Master page | +1 query in the existing parallel load | driver list. Shop areas for suggestions come from the retailer list Master already loads. |
| Save / delete driver | 1 transaction | audited. |

No caching: the list is tiny and read with the screen's own data.
