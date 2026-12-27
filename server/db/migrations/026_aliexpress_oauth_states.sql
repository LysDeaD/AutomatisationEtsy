CREATE TABLE IF NOT EXISTS aliexpress_oauth_states (
  state_hash TEXT PRIMARY KEY,
  user_account_id BIGINT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS aliexpress_oauth_states_expiry_idx ON aliexpress_oauth_states(expires_at);
