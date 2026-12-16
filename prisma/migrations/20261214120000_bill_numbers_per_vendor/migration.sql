-- A bill number is the vendor's own invoice number: unique per vendor, not per organization.
-- DropIndex
DROP INDEX "pur_bills_org_id_bill_number_key";

-- CreateIndex
CREATE UNIQUE INDEX "pur_bills_org_id_vendor_id_bill_number_key" ON "pur_bills"("org_id", "vendor_id", "bill_number");
