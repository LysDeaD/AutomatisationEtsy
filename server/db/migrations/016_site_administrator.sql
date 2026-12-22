-- The original account owner becomes the site administrator.
ALTER TABLE user_accounts
  ADD COLUMN IF NOT EXISTS is_site_admin BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE user_accounts
SET is_site_admin = TRUE
WHERE id = (SELECT id FROM user_accounts ORDER BY id LIMIT 1)
  AND NOT EXISTS (SELECT 1 FROM user_accounts WHERE is_site_admin = TRUE);

CREATE INDEX IF NOT EXISTS user_accounts_site_admin_idx
  ON user_accounts(is_site_admin) WHERE is_site_admin = TRUE;
