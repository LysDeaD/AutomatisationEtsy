-- One AliExpress purchase per Etsy transaction. Store no shipping address.
CREATE TABLE IF NOT EXISTS aliexpress_order_links (
  order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  transaction_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','uncertain','rejected','linked')),
  external_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  snapshots JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (order_id, transaction_id)
);
