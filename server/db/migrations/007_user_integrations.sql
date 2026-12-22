CREATE TABLE IF NOT EXISTS user_integrations (
  user_account_id BIGINT NOT NULL REFERENCES user_accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('aliexpress')),
  credentials_encrypted TEXT NOT NULL,
  configured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_account_id, provider)
);
