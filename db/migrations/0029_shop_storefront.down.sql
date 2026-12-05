-- Rollback of 0029_shop_storefront.sql: article types, extra discounts and the shop home page go.
-- The shop falls back to its plain list; orders are not touched.

DROP TABLE IF EXISTS shop_pages;
DROP TABLE IF EXISTS shop_discounts;
ALTER TABLE articles DROP COLUMN IF EXISTS "productType";
