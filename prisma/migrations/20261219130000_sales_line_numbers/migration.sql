-- The lines of quotes, orders and invoices were listed by their id, which does not always follow the
-- order they were entered in, so an invoice could print its lines in another order than its quote.
-- Each line now keeps its place in the document, as purchase order lines already do.
--
-- The column has a default because an instance of the previous version may still save lines while this
-- one is being deployed. Lines with the same number are listed by id, as before.

-- AlterTable
ALTER TABLE "sales_quote_lines" ADD COLUMN     "line_number" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "sales_order_lines" ADD COLUMN     "line_number" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "sales_invoice_lines" ADD COLUMN     "line_number" INTEGER NOT NULL DEFAULT 0;

-- Existing lines keep the order they have been shown in.
UPDATE "sales_quote_lines" AS line
SET "line_number" = numbered."number"
FROM (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "quote_id" ORDER BY "id") AS "number" FROM "sales_quote_lines"
) AS numbered
WHERE line."id" = numbered."id";

UPDATE "sales_order_lines" AS line
SET "line_number" = numbered."number"
FROM (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "order_id" ORDER BY "id") AS "number" FROM "sales_order_lines"
) AS numbered
WHERE line."id" = numbered."id";

UPDATE "sales_invoice_lines" AS line
SET "line_number" = numbered."number"
FROM (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "invoice_id" ORDER BY "id") AS "number" FROM "sales_invoice_lines"
) AS numbered
WHERE line."id" = numbered."id";
