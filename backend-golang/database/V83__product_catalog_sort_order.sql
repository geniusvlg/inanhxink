-- Catalog order for each product type page (Thiệp, Khung Ảnh, …).
-- Previously those pages used ORDER BY updated_at DESC, so any product edit
-- moved that product to the front. sort_order is the explicit order instead.
--
-- Backfill keeps today's order: within each type, most recently updated first.
-- Drafts stay at 0; publishing them (or creating a product) places them at the
-- front via MIN(sort_order) - 1 in the admin handlers.

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;

WITH ranked AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY type
           ORDER BY updated_at DESC NULLS LAST, created_at DESC NULLS LAST, id DESC
         ) AS rn
  FROM products
  WHERE is_draft = false
)
UPDATE products p
SET sort_order = ranked.rn
FROM ranked
WHERE p.id = ranked.id;

CREATE INDEX IF NOT EXISTS idx_products_catalog_order
  ON products (type, sort_order, id)
  WHERE is_draft = false;

-- A sort_order-only update must not bump updated_at. Category, search, and
-- related-product lists still order by updated_at.
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
DECLARE
  comparable_new products;
BEGIN
  comparable_new := NEW;
  comparable_new.sold_count := OLD.sold_count;
  comparable_new.updated_at := OLD.updated_at;
  comparable_new.sort_order := OLD.sort_order;

  IF comparable_new IS DISTINCT FROM OLD THEN
    NEW.updated_at := NOW();
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
