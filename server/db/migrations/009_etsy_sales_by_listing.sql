CREATE TABLE IF NOT EXISTS etsy_order_lines (
  shop_id BIGINT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  transaction_id TEXT NOT NULL,
  listing_id BIGINT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (shop_id, transaction_id)
);
CREATE INDEX IF NOT EXISTS etsy_order_lines_listing_idx ON etsy_order_lines(shop_id, listing_id);
