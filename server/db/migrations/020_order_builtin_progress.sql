ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS progress_bucket TEXT NOT NULL DEFAULT 'new';

DO $$ BEGIN
  ALTER TABLE orders
    ADD CONSTRAINT orders_progress_bucket_check
    CHECK (progress_bucket IN ('new', 'problems', 'custom'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Earlier versions automatically assigned every open order to the first
-- custom step. Reclassify those automatic placements into the built-in tabs.
UPDATE orders
SET progress_bucket = CASE WHEN status = 'cancelled' THEN 'problems' ELSE 'new' END,
    progress_step_id = NULL
WHERE progress_bucket = 'new';

UPDATE orders
SET progress_bucket = 'problems', progress_step_id = NULL
WHERE status = 'cancelled';
