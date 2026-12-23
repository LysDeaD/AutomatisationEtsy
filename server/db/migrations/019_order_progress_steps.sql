CREATE TABLE IF NOT EXISTS order_progress_steps (
  id BIGSERIAL PRIMARY KEY,
  shop_id BIGINT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  name VARCHAR(60) NOT NULL,
  position SMALLINT NOT NULL CHECK (position BETWEEN 1 AND 5),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (shop_id, position)
);

CREATE UNIQUE INDEX IF NOT EXISTS order_progress_steps_shop_name_unique
  ON order_progress_steps (shop_id, LOWER(name));

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS progress_step_id BIGINT REFERENCES order_progress_steps(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS manually_completed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS orders_progress_step_idx ON orders(shop_id, progress_step_id);
