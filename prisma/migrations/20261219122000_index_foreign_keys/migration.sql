-- For every deleted row PostgreSQL checks whether others still refer to it. Without an index on the
-- referring column, each check reads the whole table with every organization's rows: deleting an
-- organization with 4,000 orders took 30 seconds, and the time grows with the square of its size.
-- With these indexes it took one second. They also serve everyday reads, such as the lines of a
-- document and the session of every API request.
--
-- An organization has few users, warehouses, accounts and price lists, so references to those get
-- no index. Three indexes on (org_id, reference) become indexes on the reference alone, which find
-- the same rows because ids are unique across organizations.
--
-- Building an index holds up writes to its table: briefly, or for minutes if it is very large.
-- DropIndex
DROP INDEX "inv_movements_org_id_product_id_idx";

-- DropIndex
DROP INDEX "fin_ar_entries_org_id_customer_id_idx";

-- DropIndex
DROP INDEX "fin_ap_entries_org_id_vendor_id_idx";

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_family_idx" ON "refresh_tokens"("user_id", "family");

-- CreateIndex
CREATE INDEX "sales_quotes_customer_id_idx" ON "sales_quotes"("customer_id");

-- CreateIndex
CREATE INDEX "sales_quote_lines_quote_id_idx" ON "sales_quote_lines"("quote_id");

-- CreateIndex
CREATE INDEX "sales_quote_lines_product_id_idx" ON "sales_quote_lines"("product_id");

-- CreateIndex
CREATE INDEX "sales_orders_customer_id_idx" ON "sales_orders"("customer_id");

-- CreateIndex
CREATE INDEX "sales_orders_quote_id_idx" ON "sales_orders"("quote_id");

-- CreateIndex
CREATE INDEX "sales_order_lines_order_id_idx" ON "sales_order_lines"("order_id");

-- CreateIndex
CREATE INDEX "sales_order_lines_product_id_idx" ON "sales_order_lines"("product_id");

-- CreateIndex
CREATE INDEX "sales_invoices_customer_id_idx" ON "sales_invoices"("customer_id");

-- CreateIndex
CREATE INDEX "sales_invoices_order_id_idx" ON "sales_invoices"("order_id");

-- CreateIndex
CREATE INDEX "sales_invoice_lines_invoice_id_idx" ON "sales_invoice_lines"("invoice_id");

-- CreateIndex
CREATE INDEX "sales_invoice_lines_product_id_idx" ON "sales_invoice_lines"("product_id");

-- CreateIndex
CREATE INDEX "sales_prices_product_id_idx" ON "sales_prices"("product_id");

-- CreateIndex
CREATE INDEX "inv_stock_product_id_idx" ON "inv_stock"("product_id");

-- CreateIndex
CREATE INDEX "inv_movements_product_id_idx" ON "inv_movements"("product_id");

-- CreateIndex
CREATE INDEX "inv_adjustment_lines_adjustment_id_idx" ON "inv_adjustment_lines"("adjustment_id");

-- CreateIndex
CREATE INDEX "inv_adjustment_lines_product_id_idx" ON "inv_adjustment_lines"("product_id");

-- CreateIndex
CREATE INDEX "pur_orders_vendor_id_idx" ON "pur_orders"("vendor_id");

-- CreateIndex
CREATE INDEX "pur_order_lines_order_id_idx" ON "pur_order_lines"("order_id");

-- CreateIndex
CREATE INDEX "pur_order_lines_product_id_idx" ON "pur_order_lines"("product_id");

-- CreateIndex
CREATE INDEX "pur_receipts_order_id_idx" ON "pur_receipts"("order_id");

-- CreateIndex
CREATE INDEX "pur_receipt_lines_receipt_id_idx" ON "pur_receipt_lines"("receipt_id");

-- CreateIndex
CREATE INDEX "pur_receipt_lines_product_id_idx" ON "pur_receipt_lines"("product_id");

-- CreateIndex
CREATE INDEX "pur_bills_vendor_id_idx" ON "pur_bills"("vendor_id");

-- CreateIndex
CREATE INDEX "pur_bills_order_id_idx" ON "pur_bills"("order_id");

-- CreateIndex
CREATE INDEX "pur_bill_lines_bill_id_idx" ON "pur_bill_lines"("bill_id");

-- CreateIndex
CREATE INDEX "pur_bill_lines_product_id_idx" ON "pur_bill_lines"("product_id");

-- CreateIndex
CREATE INDEX "fin_journals_reversal_of_id_idx" ON "fin_journals"("reversal_of_id");

-- CreateIndex
CREATE INDEX "fin_ar_entries_customer_id_idx" ON "fin_ar_entries"("customer_id");

-- CreateIndex
CREATE INDEX "fin_ap_entries_vendor_id_idx" ON "fin_ap_entries"("vendor_id");
