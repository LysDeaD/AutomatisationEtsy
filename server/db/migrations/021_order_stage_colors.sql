ALTER TABLE order_progress_steps
  ADD COLUMN IF NOT EXISTS color CHAR(7) NOT NULL DEFAULT '#64748B';

DO $$ BEGIN
  ALTER TABLE order_progress_steps
    ADD CONSTRAINT order_progress_steps_color_check
    CHECK (color ~ '^#[0-9A-Fa-f]{6}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE orders
  DROP CONSTRAINT IF EXISTS orders_progress_bucket_check;

ALTER TABLE orders
  ADD CONSTRAINT orders_progress_bucket_check
  CHECK (progress_bucket IN ('new', 'problems', 'custom', 'completed'));
