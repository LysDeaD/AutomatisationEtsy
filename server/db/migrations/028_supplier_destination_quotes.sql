CREATE TABLE IF NOT EXISTS supplier_destination_quotes (
  supplier_id BIGINT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  country CHAR(2) NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  status TEXT NOT NULL CHECK (status IN ('available','unavailable','unknown')),
  item_price NUMERIC(14,4),
  shipping_total NUMERIC(14,4),
  currency TEXT,
  origin CHAR(2),
  service TEXT,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (supplier_id,country,quantity)
);
