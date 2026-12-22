-- Etsy's primary listing photo is cached for the connected product dashboard.
ALTER TABLE products ADD COLUMN IF NOT EXISTS etsy_image_url TEXT;
