CREATE TABLE IF NOT EXISTS supplier_price_alerts (
  product_id BIGINT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  signature TEXT NOT NULL,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notified_at TIMESTAMPTZ
);
