CREATE TABLE IF NOT EXISTS order_progress_layouts (
  shop_id BIGINT PRIMARY KEY REFERENCES shops(id) ON DELETE CASCADE,
  stage_order JSONB NOT NULL DEFAULT '["problems"]'::jsonb
    CHECK (jsonb_typeof(stage_order) = 'array'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
