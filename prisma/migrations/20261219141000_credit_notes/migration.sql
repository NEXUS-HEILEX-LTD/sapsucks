-- Credit notes: an issued invoice could only be cancelled as a whole, and only while nothing was paid.
-- A credit note takes back some or all of it, and the goods if they come back.
--
-- What was credited is also kept on the invoice and on its lines, so that the database itself refuses
-- to credit more than was invoiced. Payments that a credit note leaves unneeded are released with
-- applications of a negative amount, which keeps what was applied on any earlier day as it was.
--
-- An invoice that credit notes settled without any payment gets the new status CREDITED. An instance of
-- the previous version can't read such an invoice, so replace all instances before crediting any.

-- CreateEnum
CREATE TYPE "CreditNoteStatus" AS ENUM ('ISSUED', 'CANCELLED');

-- AlterEnum
ALTER TYPE "InvoiceStatus" ADD VALUE 'CREDITED';

-- AlterTable
ALTER TABLE "sales_invoices" ADD COLUMN     "credited_amount" DECIMAL(19,4) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "sales_invoice_lines" ADD COLUMN     "credited_quantity" DECIMAL(19,4) NOT NULL DEFAULT 0,
ADD COLUMN     "credited_total" DECIMAL(19,4) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "fin_payment_applications" ADD COLUMN     "credit_note_id" TEXT;

-- CreateTable
CREATE TABLE "sales_credit_notes" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "credit_note_number" TEXT NOT NULL,
    "status" "CreditNoteStatus" NOT NULL DEFAULT 'ISSUED',
    "date" DATE NOT NULL,
    "subtotal" DECIMAL(19,4) NOT NULL,
    "tax_amount" DECIMAL(19,4) NOT NULL,
    "tax_rate" DECIMAL(7,4) NOT NULL,
    "total" DECIMAL(19,4) NOT NULL,
    "currency" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "returned_cost" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "company_details" JSONB NOT NULL,
    "customer_details" JSONB NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_on" DATE,
    "cancelled_by" TEXT,
    "cancellation_reason" TEXT,

    CONSTRAINT "sales_credit_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_credit_note_lines" (
    "id" TEXT NOT NULL,
    "credit_note_id" TEXT NOT NULL,
    "invoice_line_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "line_number" INTEGER NOT NULL,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "quantity" DECIMAL(19,4) NOT NULL,
    "unit_price" DECIMAL(19,4) NOT NULL,
    "discount" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(19,4) NOT NULL,
    "warehouse_id" TEXT,
    "unit_cost" DECIMAL(19,4),
    "product_cost_before" DECIMAL(19,4),

    CONSTRAINT "sales_credit_note_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sales_credit_notes_org_id_date_idx" ON "sales_credit_notes"("org_id", "date");

-- CreateIndex
CREATE INDEX "sales_credit_notes_customer_id_idx" ON "sales_credit_notes"("customer_id");

-- CreateIndex
CREATE INDEX "sales_credit_notes_invoice_id_idx" ON "sales_credit_notes"("invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "sales_credit_notes_org_id_credit_note_number_key" ON "sales_credit_notes"("org_id", "credit_note_number");

-- CreateIndex
CREATE INDEX "sales_credit_note_lines_credit_note_id_idx" ON "sales_credit_note_lines"("credit_note_id");

-- CreateIndex
CREATE INDEX "sales_credit_note_lines_invoice_line_id_idx" ON "sales_credit_note_lines"("invoice_line_id");

-- CreateIndex
CREATE INDEX "sales_credit_note_lines_product_id_idx" ON "sales_credit_note_lines"("product_id");

-- CreateIndex
CREATE INDEX "fin_payment_applications_credit_note_id_idx" ON "fin_payment_applications"("credit_note_id");

-- AddForeignKey
ALTER TABLE "sales_credit_notes" ADD CONSTRAINT "sales_credit_notes_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_credit_notes" ADD CONSTRAINT "sales_credit_notes_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "sales_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_credit_notes" ADD CONSTRAINT "sales_credit_notes_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "sales_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_credit_notes" ADD CONSTRAINT "sales_credit_notes_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_credit_notes" ADD CONSTRAINT "sales_credit_notes_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_credit_note_lines" ADD CONSTRAINT "sales_credit_note_lines_credit_note_id_fkey" FOREIGN KEY ("credit_note_id") REFERENCES "sales_credit_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_credit_note_lines" ADD CONSTRAINT "sales_credit_note_lines_invoice_line_id_fkey" FOREIGN KEY ("invoice_line_id") REFERENCES "sales_invoice_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_credit_note_lines" ADD CONSTRAINT "sales_credit_note_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inv_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_credit_note_lines" ADD CONSTRAINT "sales_credit_note_lines_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "inv_warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_payment_applications" ADD CONSTRAINT "fin_payment_applications_credit_note_id_fkey" FOREIGN KEY ("credit_note_id") REFERENCES "sales_credit_notes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Domain invariants Prisma cannot express natively.
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_settlement_valid" CHECK ("credited_amount" >= 0 AND "paid_amount" + "credited_amount" <= "total");
ALTER TABLE "sales_invoice_lines" ADD CONSTRAINT "sales_invoice_lines_credit_valid" CHECK ("credited_quantity" BETWEEN 0 AND "quantity" AND "credited_total" BETWEEN 0 AND "total");
ALTER TABLE "sales_credit_notes" ADD CONSTRAINT "sales_credit_notes_totals_valid" CHECK ("subtotal" >= 0 AND "tax_amount" >= 0 AND "tax_rate" BETWEEN 0 AND 100 AND "total" = "subtotal" + "tax_amount" AND "returned_cost" >= 0);
ALTER TABLE "sales_credit_notes" ADD CONSTRAINT "sales_credit_notes_cancellation_coherent" CHECK (("status" = 'ISSUED' AND "cancelled_on" IS NULL AND "cancelled_by" IS NULL AND "cancellation_reason" IS NULL) OR ("status" = 'CANCELLED' AND "cancelled_on" IS NOT NULL AND "cancelled_on" >= "date" AND "cancelled_by" IS NOT NULL AND "cancellation_reason" IS NOT NULL));
ALTER TABLE "sales_credit_note_lines" ADD CONSTRAINT "sales_credit_note_lines_amounts_valid" CHECK ("quantity" > 0 AND "unit_price" >= 0 AND "discount" BETWEEN 0 AND 100 AND "total" >= 0 AND ("warehouse_id" IS NULL) = ("unit_cost" IS NULL) AND ("warehouse_id" IS NULL) = ("product_cost_before" IS NULL) AND COALESCE("unit_cost", 0) >= 0 AND COALESCE("product_cost_before", 0) >= 0);

ALTER TABLE "fin_payment_applications" DROP CONSTRAINT "fin_payment_applications_valid";
ALTER TABLE "fin_payment_applications" ADD CONSTRAINT "fin_payment_applications_valid" CHECK (("amount" > 0 OR ("amount" < 0 AND "credit_note_id" IS NOT NULL)) AND ("credit_note_id" IS NULL OR "invoice_id" IS NOT NULL) AND (("invoice_id" IS NOT NULL)::integer + ("bill_id" IS NOT NULL)::integer) = 1);
