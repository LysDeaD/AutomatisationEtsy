ALTER TABLE products ADD COLUMN IF NOT EXISTS etsy_views BIGINT;

CREATE TABLE IF NOT EXISTS user_audit_log (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_account_id BIGINT REFERENCES user_accounts(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS user_audit_log_user_created_idx ON user_audit_log(user_account_id, created_at DESC);
