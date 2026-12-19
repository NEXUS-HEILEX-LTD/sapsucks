-- There was no way to clear what a customer will never pay, whether a few cents or a bad debt, because
-- receivables accept no manual journals. A write-off settles part or all of what is left to pay on an
-- invoice and posts it to an expense account.
--
-- An invoice settled that way gets the new status WRITTEN_OFF. As with CREDITED, an instance of the
-- previous version can't read such an invoice.

-- AlterEnum
ALTER TYPE "InvoiceStatus" ADD VALUE 'WRITTEN_OFF';

-- AlterTable
ALTER TABLE "sales_invoices" ADD COLUMN     "written_off_amount" DECIMAL(19,4) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "sales_write_offs" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "amount" DECIMAL(19,4) NOT NULL,
    "date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_on" DATE,
    "cancelled_by" TEXT,
    "cancellation_reason" TEXT,

    CONSTRAINT "sales_write_offs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sales_write_offs_org_id_date_idx" ON "sales_write_offs"("org_id", "date");

-- CreateIndex
CREATE INDEX "sales_write_offs_invoice_id_idx" ON "sales_write_offs"("invoice_id");

-- AddForeignKey
ALTER TABLE "sales_write_offs" ADD CONSTRAINT "sales_write_offs_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_write_offs" ADD CONSTRAINT "sales_write_offs_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "sales_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_write_offs" ADD CONSTRAINT "sales_write_offs_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "fin_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_write_offs" ADD CONSTRAINT "sales_write_offs_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_write_offs" ADD CONSTRAINT "sales_write_offs_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Domain invariants Prisma cannot express natively.
ALTER TABLE "sales_invoices" DROP CONSTRAINT "sales_invoices_settlement_valid";
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_settlement_valid" CHECK ("credited_amount" >= 0 AND "written_off_amount" >= 0 AND "paid_amount" + "credited_amount" + "written_off_amount" <= "total");
ALTER TABLE "sales_write_offs" ADD CONSTRAINT "sales_write_offs_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "sales_write_offs" ADD CONSTRAINT "sales_write_offs_cancellation_coherent" CHECK (("cancelled_on" IS NULL AND "cancelled_by" IS NULL AND "cancellation_reason" IS NULL) OR ("cancelled_on" IS NOT NULL AND "cancelled_on" >= "date" AND "cancelled_by" IS NOT NULL AND "cancellation_reason" IS NOT NULL));
