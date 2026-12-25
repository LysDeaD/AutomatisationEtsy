-- Order information returned by Etsy. Address fields are intentionally excluded.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS etsy_order_details JSONB;
