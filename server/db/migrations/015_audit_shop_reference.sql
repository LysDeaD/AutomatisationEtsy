-- Link audit actions to the affected shop while retaining account-level events.
ALTER TABLE user_audit_log
  ADD COLUMN IF NOT EXISTS shop_id BIGINT REFERENCES shops(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS user_audit_log_shop_created_idx
  ON user_audit_log(shop_id, created_at DESC);
