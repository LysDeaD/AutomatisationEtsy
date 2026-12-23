ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS purchase_date TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS orders_shop_purchase_date_idx
  ON orders(shop_id, purchase_date DESC);
