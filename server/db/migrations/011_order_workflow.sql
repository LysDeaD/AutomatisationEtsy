ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS supplier_order_reference TEXT,
  ADD COLUMN IF NOT EXISTS carrier_name TEXT,
  ADD COLUMN IF NOT EXISTS tracking_code TEXT,
  ADD COLUMN IF NOT EXISTS shipped_at TIMESTAMPTZ;

ALTER TABLE etsy_order_lines
  ADD COLUMN IF NOT EXISTS order_id BIGINT REFERENCES orders(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS etsy_order_lines_order_idx ON etsy_order_lines(order_id);
