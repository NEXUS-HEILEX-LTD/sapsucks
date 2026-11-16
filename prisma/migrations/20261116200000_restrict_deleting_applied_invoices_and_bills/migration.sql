-- DropForeignKey
ALTER TABLE "fin_payment_applications" DROP CONSTRAINT "fin_payment_applications_bill_id_fkey";

-- DropForeignKey
ALTER TABLE "fin_payment_applications" DROP CONSTRAINT "fin_payment_applications_invoice_id_fkey";

-- AddForeignKey
ALTER TABLE "fin_payment_applications" ADD CONSTRAINT "fin_payment_applications_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "sales_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_payment_applications" ADD CONSTRAINT "fin_payment_applications_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "pur_bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

