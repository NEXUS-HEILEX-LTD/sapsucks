-- An invoice was printed with the company, customer and product details of the day it was printed, so
-- after a change of address an old invoice no longer showed what had been sent. Issuing an invoice now
-- stores what is printed on it, and an issued invoice is printed from that.
--
-- The columns stay empty on drafts. They are optional also because an instance of the previous version
-- may still issue invoices while this one is being deployed; such an invoice prints today's details.

-- AlterTable
ALTER TABLE "sales_invoices" ADD COLUMN     "company_details" JSONB,
ADD COLUMN     "customer_details" JSONB;

-- AlterTable
ALTER TABLE "sales_invoice_lines" ADD COLUMN     "name" TEXT,
ADD COLUMN     "sku" TEXT,
ADD COLUMN     "unit" TEXT;

-- What was printed on the invoices issued so far is not known. They keep the details as they are now,
-- so at least they don't change any more. An invoice cancelled as a draft was never issued.
UPDATE "sales_invoices" AS invoice
SET
  "company_details" = jsonb_build_object(
    'name', organization."name",
    'address', organization."settings" -> 'address',
    'taxId', organization."settings" -> 'taxId',
    'email', organization."settings" -> 'email',
    'phone', organization."settings" -> 'phone',
    'paymentInstructions', organization."settings" -> 'paymentInstructions'
  ),
  "customer_details" = jsonb_build_object(
    'name', customer."name",
    'billingAddress', customer."billing_address",
    'taxId', customer."tax_id"
  )
FROM "organizations" AS organization, "sales_customers" AS customer
WHERE organization."id" = invoice."org_id"
  AND customer."id" = invoice."customer_id"
  AND (invoice."status" NOT IN ('DRAFT', 'CANCELLED') OR invoice."sent_at" IS NOT NULL);

UPDATE "sales_invoice_lines" AS line
SET "sku" = product."sku", "name" = product."name", "unit" = product."unit"
FROM "inv_products" AS product, "sales_invoices" AS invoice
WHERE product."id" = line."product_id"
  AND invoice."id" = line."invoice_id"
  AND invoice."company_details" IS NOT NULL;
