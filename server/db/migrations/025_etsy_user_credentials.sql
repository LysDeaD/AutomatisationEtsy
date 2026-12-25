ALTER TABLE user_integrations
  DROP CONSTRAINT IF EXISTS user_integrations_provider_check;

ALTER TABLE user_integrations
  ADD CONSTRAINT user_integrations_provider_check
  CHECK (provider IN ('aliexpress', 'discord', 'etsy'));
