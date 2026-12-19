-- A company that moves in from another system brings over the invoices and bills that were still open
-- on its cut-over date. They are posted on that date against an equity account of their own, so they
-- are not sales or purchases here, and they have no order.
--
-- An instance of the previous version can't read an invoice or bill without an order, so replace all
-- instances before entering any.

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "opening_date" DATE;

-- AlterTable
ALTER TABLE "sales_invoices" ADD COLUMN     "opening_date" DATE,
ALTER COLUMN "order_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "pur_bills" ADD COLUMN     "opening_date" DATE,
ALTER COLUMN "order_id" DROP NOT NULL;

-- Every other invoice and bill still needs its order.
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_order_or_opening" CHECK (("order_id" IS NULL) = ("opening_date" IS NOT NULL));
ALTER TABLE "pur_bills" ADD CONSTRAINT "pur_bills_order_or_opening" CHECK (("order_id" IS NULL) = ("opening_date" IS NOT NULL));

-- Opening invoices keep the number they had, which may be one that this system gives to an invoice of
-- its own, now or later. So each kind has unique numbers of its own. A cancelled opening invoice gives
-- its number back, because a mistake is corrected by entering the invoice again.
DROP INDEX "sales_invoices_org_id_invoice_number_key";
CREATE UNIQUE INDEX "sales_invoices_own_number_key" ON "sales_invoices"("org_id", "invoice_number") WHERE "opening_date" IS NULL;
CREATE UNIQUE INDEX "sales_invoices_opening_number_key" ON "sales_invoices"("org_id", "invoice_number") WHERE "opening_date" IS NOT NULL AND "status" <> 'CANCELLED';

-- The account that opening balances are posted against, for the organizations that exist. New ones get
-- it when they sign up. Where 3900 is taken, the account gets the next free code. The application
-- finds it as the only system account with a 39xx code; users can't create system accounts.
INSERT INTO "fin_accounts" ("id", "org_id", "code", "name", "type", "is_system", "updated_at")
SELECT
  'c' || substr(md5(random()::text || organization."id"), 1, 24),
  organization."id",
  (
    SELECT MIN(free."code") FROM (SELECT generate_series(3900, 3999)::text AS "code") AS free
    WHERE NOT EXISTS (
      SELECT 1 FROM "fin_accounts" AS account WHERE account."org_id" = organization."id" AND account."code" = free."code"
    )
  ),
  'Opening Balances',
  'EQUITY',
  true,
  CURRENT_TIMESTAMP
FROM "organizations" AS organization;
