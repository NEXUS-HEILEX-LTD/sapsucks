-- AlterTable
ALTER TABLE "sales_customers" ADD COLUMN     "price_list_id" TEXT;

-- CreateIndex
CREATE INDEX "sales_customers_price_list_id_idx" ON "sales_customers"("price_list_id");

-- AddForeignKey
ALTER TABLE "sales_customers" ADD CONSTRAINT "sales_customers_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "sales_price_lists"("id") ON DELETE SET NULL ON UPDATE CASCADE;

