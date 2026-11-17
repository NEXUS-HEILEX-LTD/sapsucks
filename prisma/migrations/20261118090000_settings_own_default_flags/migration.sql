-- Organization settings own the default warehouse and price list; the is_default flags mirror
-- them. Before this, either side could change on its own, so align existing data once.

-- 1. Where settings name no existing record, adopt the flagged (active) record as the default.
--    A configured record is kept even when it is inactive.
UPDATE "organizations" AS o
SET "settings" = jsonb_set(COALESCE(o."settings", '{}'::jsonb), '{defaultWarehouseId}', to_jsonb(flagged."id"))
FROM (
  SELECT DISTINCT ON ("org_id") "org_id", "id"
  FROM "inv_warehouses"
  WHERE "is_default" AND "is_active" AND "deleted_at" IS NULL
  ORDER BY "org_id", "created_at"
) AS flagged
WHERE flagged."org_id" = o."id"
  AND NOT EXISTS (
    SELECT 1 FROM "inv_warehouses" AS configured
    WHERE configured."org_id" = o."id"
      AND configured."id" = o."settings"->>'defaultWarehouseId'
      AND configured."deleted_at" IS NULL
  );

UPDATE "organizations" AS o
SET "settings" = jsonb_set(COALESCE(o."settings", '{}'::jsonb), '{defaultPriceListId}', to_jsonb(flagged."id"))
FROM (
  SELECT DISTINCT ON ("org_id") "org_id", "id"
  FROM "sales_price_lists"
  WHERE "is_default" AND "is_active"
  ORDER BY "org_id", "created_at"
) AS flagged
WHERE flagged."org_id" = o."id"
  AND NOT EXISTS (
    SELECT 1 FROM "sales_price_lists" AS configured
    WHERE configured."org_id" = o."id"
      AND configured."id" = o."settings"->>'defaultPriceListId'
  );

-- 2. Flag exactly the configured records.
UPDATE "inv_warehouses" AS w
SET "is_default" = false
FROM "organizations" AS o
WHERE o."id" = w."org_id"
  AND w."is_default"
  AND w."id" IS DISTINCT FROM (o."settings"->>'defaultWarehouseId');

UPDATE "inv_warehouses" AS w
SET "is_default" = true
FROM "organizations" AS o
WHERE o."id" = w."org_id"
  AND NOT w."is_default"
  AND w."deleted_at" IS NULL
  AND w."id" = (o."settings"->>'defaultWarehouseId');

UPDATE "sales_price_lists" AS l
SET "is_default" = false
FROM "organizations" AS o
WHERE o."id" = l."org_id"
  AND l."is_default"
  AND l."id" IS DISTINCT FROM (o."settings"->>'defaultPriceListId');

UPDATE "sales_price_lists" AS l
SET "is_default" = true
FROM "organizations" AS o
WHERE o."id" = l."org_id"
  AND NOT l."is_default"
  AND l."id" = (o."settings"->>'defaultPriceListId');
