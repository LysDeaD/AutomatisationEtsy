-- Stock quantity synchronized from Etsy listing and inventory webhooks.
ALTER TABLE products ADD COLUMN IF NOT EXISTS etsy_quantity INTEGER;
ALTER TABLE products ADD COLUMN IF NOT EXISTS etsy_out_of_stock BOOLEAN;

UPDATE products SET etsy_out_of_stock = (etsy_quantity = 0)
WHERE etsy_out_of_stock IS NULL AND etsy_quantity IS NOT NULL;
