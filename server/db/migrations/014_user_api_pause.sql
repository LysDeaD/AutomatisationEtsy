-- Pause outbound Etsy and AliExpress API activity for each account independently.
ALTER TABLE user_accounts ADD COLUMN IF NOT EXISTS api_paused BOOLEAN NOT NULL DEFAULT FALSE;
