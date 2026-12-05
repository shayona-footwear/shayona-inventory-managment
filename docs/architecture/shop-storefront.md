# Retailer shop as an online store (4 Dec 2026)

Owner request: redesign `/shop` like an e-commerce site, with menus by division, segment and type
(Sandal, Slipper, School, Shoes …), a PUB & PUC winter section and "Extra discount" articles, and
sections that can be changed without code.

## Decisions
- **One product = article name + colour.** Before this, each article code (size range: G/L/B/S/U)
  was its own card, so the same article and colour showed several times (1,614 cards for 1,428
  name + colour pairs on dev). The size ranges are now sections of one article page. The cart
  still holds pairs per article code + size, so orders are written as before.
- **Type** comes from the owner's Excel (Master → Shop → Types: download, fill, upload) or is set
  for ticked codes there. Never guessed from the code or name. Segment from the file only fills blanks.
- **PUB / PUC** = Flite PU codes starting PUB / PUC (owner's own rule): a "code starts with" filter.
- **Extra discount** = % off MRP for an article name (all colours or one colour), the same for
  every retailer, optional last day. Shop badge + section. A shop order carries
  "Shop extra discount 10%" as the article note (computed on the server). Billing does not apply
  the % yet (later step).
- **Page editor**: [Puck](https://github.com/puckeditor/puck) (MIT), loaded only in Master → Shop.
  The page is JSON in `shop_pages` (draft + published). The shop draws it with its own small
  renderer (`components/shop/store/blocks.tsx`), so retailers' phones never load the editor.
  A full shop platform (Medusa, Saleor) was rejected: its own server and database (Neon free plan).

## Data (migration 0029)
- `articles."productType"` text, NULL = not given.
- `shop_discounts` (artName, color '' = all, pct 0–90, endsOn, note, who/when); unique per name + colour.
- `shop_pages` (slug 'home', draft, published, who/when).

## Queries
| Action | Queries |
|---|---|
| Open the shop | 0 when cached; otherwise catalogue 3 + store extras 3, in parallel |
| Browse, filter, search, open an article, cart | 0 (all on the phone) |
| Place order | 1 transaction (+1 query for the discount note) |
| Save draft / publish page | 1 / 1 transaction |
| Discount save / remove | 1 transaction + list (1) |
| Types: set / upload | 1 transaction + list (1); upload preview 1 |

Store extras are cached with tags `shop-store` and `shop-catalogue`; type, discount and page
saves expire them at once (`refreshShopStoreNow`), so a removed discount never shows again.
Expired discounts are also dropped on the phone by the India date.

## Files
`lib/shop/store-model.ts` (products, filters, pure) · `lib/shop/page-model.ts` (page sections, cleaning) ·
`lib/shop/store.ts` (cached extras) · `lib/shop/store-admin.ts` (Master side) · `app/actions/shop-admin.ts` ·
`components/shop/store/*` (storefront) · `components/master/shop/*` (Master → Shop) ·
`app/api/shop/types` (Excel) · `app/api/shop/images/upload` (banner pictures, shared Blob budget).
Tests: `tests/shop/store-model.test.ts`, `tests/db/shop-store.test.ts`.
