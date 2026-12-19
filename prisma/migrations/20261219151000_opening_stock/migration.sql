-- Stock that a company had on hand on its cut-over date. Until now it could only be entered as a stock
-- adjustment, which counts it as profit. Each entry keeps what it posted to inventory and what its
-- product cost before, so that it can be undone.

-- CreateTable
CREATE TABLE "inv_opening_stock" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "opening_date" DATE NOT NULL,
    "quantity" DECIMAL(19,4) NOT NULL,
    "unit_cost" DECIMAL(19,4) NOT NULL,
    "value" DECIMAL(19,4) NOT NULL,
    "cost_before" DECIMAL(19,4) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undone_at" TIMESTAMP(3),

    CONSTRAINT "inv_opening_stock_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "inv_opening_stock_amounts_valid" CHECK ("quantity" > 0 AND "unit_cost" >= 0 AND "value" >= 0 AND "cost_before" >= 0)
);

-- One entry in effect per product and warehouse.
CREATE UNIQUE INDEX "inv_opening_stock_in_effect_key" ON "inv_opening_stock"("product_id", "warehouse_id") WHERE "undone_at" IS NULL;

-- CreateIndex
CREATE INDEX "inv_opening_stock_org_id_idx" ON "inv_opening_stock"("org_id");

-- CreateIndex
CREATE INDEX "inv_opening_stock_product_id_idx" ON "inv_opening_stock"("product_id");

-- AddForeignKey
ALTER TABLE "inv_opening_stock" ADD CONSTRAINT "inv_opening_stock_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_opening_stock" ADD CONSTRAINT "inv_opening_stock_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inv_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_opening_stock" ADD CONSTRAINT "inv_opening_stock_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "inv_warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
