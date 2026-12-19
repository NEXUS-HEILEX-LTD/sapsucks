-- Vendor bills can't be edited, so a mistake is corrected by cancelling the bill and entering it
-- again. The unique bill number refused that. Now only bills that are in effect need a number of
-- their own.
--
-- Prisma can't describe an index on some of a table's rows, so schema.prisma only mentions it.
DROP INDEX "pur_bills_org_id_vendor_id_bill_number_key";
CREATE UNIQUE INDEX "pur_bills_number_in_effect_key" ON "pur_bills"("org_id", "vendor_id", "bill_number") WHERE "status" <> 'CANCELLED';
