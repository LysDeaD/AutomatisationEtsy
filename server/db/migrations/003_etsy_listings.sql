-- Etsy listing identity fields; safe to run once after migrations 001 and 002.
ALTER TABLE products ADD COLUMN IF NOT EXISTS etsy_listing_id BIGINT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS etsy_listing_state TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS etsy_listing_url TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS products_shop_etsy_listing_unique
  ON products(shop_id, etsy_listing_id) WHERE etsy_listing_id IS NOT NULL;
