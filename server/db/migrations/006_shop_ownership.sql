-- Assign existing shops to the first created account before enabling owner checks.
UPDATE shops
SET owner_user_id = (SELECT id FROM user_accounts ORDER BY id LIMIT 1)
WHERE owner_user_id IS NULL
  AND EXISTS (SELECT 1 FROM user_accounts);

ALTER TABLE shops ALTER COLUMN owner_user_id SET NOT NULL;

ALTER TABLE etsy_oauth_states
  ADD COLUMN IF NOT EXISTS user_account_id BIGINT REFERENCES user_accounts(id) ON DELETE CASCADE;
