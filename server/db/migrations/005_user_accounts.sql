-- User accounts and ownership for existing and future shops.
-- Account authentication and shop ownership enforcement are added in later steps.
CREATE TABLE IF NOT EXISTS user_accounts (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT user_accounts_email_normalized CHECK (email = lower(trim(email))),
  CONSTRAINT user_accounts_email_not_empty CHECK (length(email) > 3),
  CONSTRAINT user_accounts_display_name_not_empty CHECK (length(trim(display_name)) > 0),
  CONSTRAINT user_accounts_password_hash_not_empty CHECK (length(password_hash) > 0)
);

ALTER TABLE shops
  ADD COLUMN IF NOT EXISTS owner_user_id BIGINT REFERENCES user_accounts(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS shops_owner_user_id_idx ON shops(owner_user_id);
