-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('OWNER', 'ADMIN', 'SALES_MANAGER', 'SALES_REP', 'WAREHOUSE', 'ACCOUNTANT', 'VIEWER');

-- CreateEnum
CREATE TYPE "QuoteStatus" AS ENUM ('DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CONVERTED');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('DRAFT', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'SENT', 'PARTIAL', 'PAID', 'OVERDUE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "MovementType" AS ENUM ('IN', 'OUT', 'ADJUSTMENT', 'TRANSFER', 'RESERVE', 'UNRESERVE');

-- CreateEnum
CREATE TYPE "AdjustmentReason" AS ENUM ('CYCLE_COUNT', 'DAMAGE', 'THEFT', 'CORRECTION', 'OTHER');

-- CreateEnum
CREATE TYPE "PurOrderStatus" AS ENUM ('DRAFT', 'PENDING', 'APPROVED', 'SENT', 'PARTIAL', 'RECEIVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "BillStatus" AS ENUM ('DRAFT', 'RECEIVED', 'PARTIAL', 'PAID', 'OVERDUE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE');

-- CreateEnum
CREATE TYPE "JournalStatus" AS ENUM ('DRAFT', 'POSTED', 'REVERSED');

-- CreateEnum
CREATE TYPE "PaymentType" AS ENUM ('CUSTOMER_PAYMENT', 'VENDOR_PAYMENT');

-- CreateTable
CREATE TABLE "organizations" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "owner_recovery_code_hash" TEXT,
    "owner_recovery_code_version" INTEGER NOT NULL DEFAULT 0,
    "owner_recovery_code_rotated_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "organizations_owner_recovery_code_state_check" CHECK (
      (
        "owner_recovery_code_hash" IS NULL
        AND "owner_recovery_code_version" = 0
        AND "owner_recovery_code_rotated_at" IS NULL
      )
      OR
      (
        "owner_recovery_code_hash" ~ '^[0-9a-f]{64}$'
        AND "owner_recovery_code_version" > 0
        AND "owner_recovery_code_rotated_at" IS NOT NULL
      )
    )
);

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT,
    "name" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'VIEWER',
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_login_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "family" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_sequences" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "next_value" INTEGER NOT NULL DEFAULT 2,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_sequences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "user_id" TEXT,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "old_values" JSONB,
    "new_values" JSONB,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_customers" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "billing_address" JSONB,
    "shipping_address" JSONB,
    "tax_id" TEXT,
    "notes" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "sales_customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_quotes" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "quote_number" TEXT NOT NULL,
    "status" "QuoteStatus" NOT NULL DEFAULT 'DRAFT',
    "subtotal" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "tax_amount" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "tax_rate" DECIMAL(7,4) NOT NULL DEFAULT 0,
    "total" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "valid_until" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_quotes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_quote_lines" (
    "id" TEXT NOT NULL,
    "quote_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "quantity" DECIMAL(19,4) NOT NULL,
    "unit_price" DECIMAL(19,4) NOT NULL,
    "discount" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(19,4) NOT NULL,

    CONSTRAINT "sales_quote_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_orders" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "quote_id" TEXT,
    "warehouse_id" TEXT,
    "order_number" TEXT NOT NULL,
    "status" "OrderStatus" NOT NULL DEFAULT 'DRAFT',
    "subtotal" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "tax_amount" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "tax_rate" DECIMAL(7,4) NOT NULL DEFAULT 0,
    "total" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "notes" TEXT,
    "fulfilled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_order_lines" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "quantity" DECIMAL(19,4) NOT NULL,
    "unit_price" DECIMAL(19,4) NOT NULL,
    "discount" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(19,4) NOT NULL,
    "quantity_reserved" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "quantity_fulfilled" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "fulfillment_unit_cost" DECIMAL(19,4),

    CONSTRAINT "sales_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_invoices" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "invoice_number" TEXT NOT NULL,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'DRAFT',
    "subtotal" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "tax_amount" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "tax_rate" DECIMAL(7,4) NOT NULL DEFAULT 0,
    "total" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "issue_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_date" TIMESTAMP(3) NOT NULL,
    "paid_amount" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "sent_at" TIMESTAMP(3),
    "paid_at" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_invoice_lines" (
    "id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "quantity" DECIMAL(19,4) NOT NULL,
    "unit_price" DECIMAL(19,4) NOT NULL,
    "discount" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(19,4) NOT NULL,

    CONSTRAINT "sales_invoice_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_price_lists" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "valid_from" TIMESTAMP(3),
    "valid_to" TIMESTAMP(3),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_price_lists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_prices" (
    "id" TEXT NOT NULL,
    "price_list_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "unit_price" DECIMAL(19,4) NOT NULL,
    "min_quantity" DECIMAL(19,4) NOT NULL DEFAULT 1,

    CONSTRAINT "sales_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inv_products" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "unit" TEXT NOT NULL DEFAULT 'EA',
    "cost" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "category" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "inv_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inv_warehouses" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "address" JSONB,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "inv_warehouses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inv_stock" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "quantity" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "reserved" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "available" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inv_stock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inv_movements" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "type" "MovementType" NOT NULL,
    "quantity" DECIMAL(19,4) NOT NULL,
    "reference_type" TEXT,
    "reference_id" TEXT,
    "notes" TEXT,
    "reason" TEXT,
    "quantity_before" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "quantity_after" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inv_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inv_adjustments" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "reason" "AdjustmentReason" NOT NULL,
    "notes" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inv_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inv_adjustment_lines" (
    "id" TEXT NOT NULL,
    "adjustment_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "old_qty" DECIMAL(19,4) NOT NULL,
    "new_qty" DECIMAL(19,4) NOT NULL,

    CONSTRAINT "inv_adjustment_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pur_vendors" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "address" JSONB,
    "payment_terms" TEXT,
    "tax_id" TEXT,
    "notes" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "pur_vendors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pur_orders" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "order_number" TEXT NOT NULL,
    "status" "PurOrderStatus" NOT NULL DEFAULT 'DRAFT',
    "subtotal" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "tax_amount" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "tax_rate" DECIMAL(7,4) NOT NULL DEFAULT 0,
    "total" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "expected_date" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pur_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pur_order_lines" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "line_number" INTEGER NOT NULL,
    "quantity" DECIMAL(19,4) NOT NULL,
    "unit_cost" DECIMAL(19,4) NOT NULL,
    "total" DECIMAL(19,4) NOT NULL,
    "quantity_received" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "quantity_billed" DECIMAL(19,4) NOT NULL DEFAULT 0,

    CONSTRAINT "pur_order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pur_receipts" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "received_by" TEXT NOT NULL,
    "order_status_before" "PurOrderStatus" NOT NULL,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversed_at" TIMESTAMP(3),
    "reversed_by" TEXT,
    "reversal_reason" TEXT,

    CONSTRAINT "pur_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pur_receipt_lines" (
    "id" TEXT NOT NULL,
    "receipt_id" TEXT NOT NULL,
    "order_line_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "quantity_received" DECIMAL(19,4) NOT NULL,
    "unit_cost" DECIMAL(19,4) NOT NULL,
    "product_cost_before" DECIMAL(19,4) NOT NULL,
    "product_cost_after" DECIMAL(19,4) NOT NULL,

    CONSTRAINT "pur_receipt_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pur_bills" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "bill_number" TEXT NOT NULL,
    "status" "BillStatus" NOT NULL DEFAULT 'DRAFT',
    "subtotal" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "tax_amount" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "tax_rate" DECIMAL(7,4) NOT NULL DEFAULT 0,
    "total" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "issue_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_date" TIMESTAMP(3) NOT NULL,
    "paid_amount" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "paid_at" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pur_bills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pur_bill_lines" (
    "id" TEXT NOT NULL,
    "bill_id" TEXT NOT NULL,
    "order_line_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "quantity" DECIMAL(19,4) NOT NULL,
    "unit_cost" DECIMAL(19,4) NOT NULL,
    "total" DECIMAL(19,4) NOT NULL,

    CONSTRAINT "pur_bill_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fin_accounts" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "type" "AccountType" NOT NULL,
    "parent_id" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fin_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fin_journals" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "journal_number" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "status" "JournalStatus" NOT NULL DEFAULT 'DRAFT',
    "description" TEXT,
    "reference_type" TEXT,
    "reference_id" TEXT,
    "total_debits" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "total_credits" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "created_by" TEXT NOT NULL,
    "posted_at" TIMESTAMP(3),
    "reversed_at" TIMESTAMP(3),
    "reversal_of_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fin_journals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fin_journal_lines" (
    "id" TEXT NOT NULL,
    "journal_id" TEXT NOT NULL,
    "line_number" INTEGER NOT NULL,
    "account_id" TEXT NOT NULL,
    "debit" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "credit" DECIMAL(19,4) NOT NULL DEFAULT 0,
    "description" TEXT,

    CONSTRAINT "fin_journal_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fin_ar_entries" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "amount" DECIMAL(19,4) NOT NULL,
    "balance" DECIMAL(19,4) NOT NULL,
    "due_date" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fin_ar_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fin_ap_entries" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "vendor_id" TEXT NOT NULL,
    "bill_id" TEXT NOT NULL,
    "amount" DECIMAL(19,4) NOT NULL,
    "balance" DECIMAL(19,4) NOT NULL,
    "due_date" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fin_ap_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fin_payments" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "type" "PaymentType" NOT NULL,
    "entity_id" TEXT NOT NULL,
    "account_id" TEXT,
    "amount" DECIMAL(19,4) NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "date" DATE NOT NULL,
    "notes" TEXT,
    "created_by" TEXT NOT NULL,
    "reversed_at" TIMESTAMP(3),
    "reversal_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fin_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fin_payment_applications" (
    "id" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "invoice_id" TEXT,
    "bill_id" TEXT,
    "amount" DECIMAL(19,4) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fin_payment_applications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organizations_slug_key" ON "organizations"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "users_org_id_email_idx" ON "users"("org_id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "document_sequences_org_id_type_key" ON "document_sequences"("org_id", "type");

-- CreateIndex
CREATE INDEX "audit_logs_org_id_entity_type_entity_id_idx" ON "audit_logs"("org_id", "entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_org_id_timestamp_idx" ON "audit_logs"("org_id", "timestamp");

-- CreateIndex
CREATE INDEX "sales_customers_org_id_name_idx" ON "sales_customers"("org_id", "name");

-- CreateIndex
CREATE INDEX "sales_customers_org_id_email_idx" ON "sales_customers"("org_id", "email");

-- CreateIndex
CREATE INDEX "sales_quotes_org_id_status_idx" ON "sales_quotes"("org_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "sales_quotes_org_id_quote_number_key" ON "sales_quotes"("org_id", "quote_number");

-- CreateIndex
CREATE INDEX "sales_orders_org_id_status_idx" ON "sales_orders"("org_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "sales_orders_org_id_order_number_key" ON "sales_orders"("org_id", "order_number");

-- CreateIndex
CREATE INDEX "sales_invoices_org_id_status_idx" ON "sales_invoices"("org_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "sales_invoices_org_id_invoice_number_key" ON "sales_invoices"("org_id", "invoice_number");

-- CreateIndex
CREATE INDEX "sales_price_lists_org_id_is_active_idx" ON "sales_price_lists"("org_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "sales_prices_price_list_id_product_id_min_quantity_key" ON "sales_prices"("price_list_id", "product_id", "min_quantity");

-- CreateIndex
CREATE INDEX "inv_products_org_id_name_idx" ON "inv_products"("org_id", "name");

-- CreateIndex
CREATE INDEX "inv_products_org_id_category_idx" ON "inv_products"("org_id", "category");

-- CreateIndex
CREATE UNIQUE INDEX "inv_products_org_id_sku_key" ON "inv_products"("org_id", "sku");

-- CreateIndex
CREATE UNIQUE INDEX "inv_warehouses_org_id_code_key" ON "inv_warehouses"("org_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "inv_stock_org_id_product_id_warehouse_id_key" ON "inv_stock"("org_id", "product_id", "warehouse_id");

-- CreateIndex
CREATE INDEX "inv_movements_org_id_product_id_idx" ON "inv_movements"("org_id", "product_id");

-- CreateIndex
CREATE INDEX "inv_movements_org_id_created_at_idx" ON "inv_movements"("org_id", "created_at");

-- CreateIndex
CREATE INDEX "inv_movements_reference_type_reference_id_idx" ON "inv_movements"("reference_type", "reference_id");

-- CreateIndex
CREATE INDEX "pur_vendors_org_id_name_idx" ON "pur_vendors"("org_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "pur_vendors_org_id_code_key" ON "pur_vendors"("org_id", "code");

-- CreateIndex
CREATE INDEX "pur_orders_org_id_status_idx" ON "pur_orders"("org_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "pur_orders_org_id_order_number_key" ON "pur_orders"("org_id", "order_number");

-- CreateIndex
CREATE INDEX "pur_bills_org_id_status_idx" ON "pur_bills"("org_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "pur_bills_org_id_bill_number_key" ON "pur_bills"("org_id", "bill_number");

-- CreateIndex
CREATE INDEX "pur_bill_lines_order_line_id_idx" ON "pur_bill_lines"("order_line_id");

-- CreateIndex
CREATE INDEX "pur_receipts_org_id_created_at_idx" ON "pur_receipts"("org_id", "created_at");

-- CreateIndex
CREATE INDEX "fin_accounts_org_id_type_idx" ON "fin_accounts"("org_id", "type");

-- CreateIndex
CREATE UNIQUE INDEX "fin_accounts_org_id_code_key" ON "fin_accounts"("org_id", "code");

-- CreateIndex
CREATE INDEX "fin_journals_org_id_date_idx" ON "fin_journals"("org_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "fin_journals_org_id_reference_type_reference_id_key" ON "fin_journals"("org_id", "reference_type", "reference_id");

-- CreateIndex
CREATE UNIQUE INDEX "fin_journals_org_id_journal_number_key" ON "fin_journals"("org_id", "journal_number");

-- CreateIndex
CREATE UNIQUE INDEX "fin_journal_lines_journal_id_line_number_key" ON "fin_journal_lines"("journal_id", "line_number");

-- CreateIndex
CREATE INDEX "fin_ar_entries_org_id_customer_id_idx" ON "fin_ar_entries"("org_id", "customer_id");

-- CreateIndex
CREATE INDEX "fin_ar_entries_org_id_due_date_idx" ON "fin_ar_entries"("org_id", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "fin_ar_entries_invoice_id_key" ON "fin_ar_entries"("invoice_id");

-- CreateIndex
CREATE INDEX "fin_ap_entries_org_id_vendor_id_idx" ON "fin_ap_entries"("org_id", "vendor_id");

-- CreateIndex
CREATE INDEX "fin_ap_entries_org_id_due_date_idx" ON "fin_ap_entries"("org_id", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "fin_ap_entries_bill_id_key" ON "fin_ap_entries"("bill_id");

-- CreateIndex
CREATE INDEX "fin_payments_org_id_type_entity_id_idx" ON "fin_payments"("org_id", "type", "entity_id");

-- CreateIndex
CREATE INDEX "fin_payments_org_id_date_idx" ON "fin_payments"("org_id", "date");

-- CreateIndex
CREATE INDEX "fin_payment_applications_payment_id_idx" ON "fin_payment_applications"("payment_id");

-- CreateIndex
CREATE INDEX "fin_payment_applications_invoice_id_idx" ON "fin_payment_applications"("invoice_id");

-- CreateIndex
CREATE INDEX "fin_payment_applications_bill_id_idx" ON "fin_payment_applications"("bill_id");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_sequences" ADD CONSTRAINT "document_sequences_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_customers" ADD CONSTRAINT "sales_customers_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_quotes" ADD CONSTRAINT "sales_quotes_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_quotes" ADD CONSTRAINT "sales_quotes_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "sales_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_quote_lines" ADD CONSTRAINT "sales_quote_lines_quote_id_fkey" FOREIGN KEY ("quote_id") REFERENCES "sales_quotes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_quote_lines" ADD CONSTRAINT "sales_quote_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inv_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "sales_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_quote_id_fkey" FOREIGN KEY ("quote_id") REFERENCES "sales_quotes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "inv_warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "sales_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inv_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "sales_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "sales_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_invoice_lines" ADD CONSTRAINT "sales_invoice_lines_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "sales_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_invoice_lines" ADD CONSTRAINT "sales_invoice_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inv_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_price_lists" ADD CONSTRAINT "sales_price_lists_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_prices" ADD CONSTRAINT "sales_prices_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "sales_price_lists"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_prices" ADD CONSTRAINT "sales_prices_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inv_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_products" ADD CONSTRAINT "inv_products_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_warehouses" ADD CONSTRAINT "inv_warehouses_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_stock" ADD CONSTRAINT "inv_stock_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_stock" ADD CONSTRAINT "inv_stock_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inv_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_stock" ADD CONSTRAINT "inv_stock_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "inv_warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_movements" ADD CONSTRAINT "inv_movements_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_movements" ADD CONSTRAINT "inv_movements_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inv_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_movements" ADD CONSTRAINT "inv_movements_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "inv_warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_adjustments" ADD CONSTRAINT "inv_adjustments_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_adjustments" ADD CONSTRAINT "inv_adjustments_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "inv_warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_adjustments" ADD CONSTRAINT "inv_adjustments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_adjustment_lines" ADD CONSTRAINT "inv_adjustment_lines_adjustment_id_fkey" FOREIGN KEY ("adjustment_id") REFERENCES "inv_adjustments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inv_adjustment_lines" ADD CONSTRAINT "inv_adjustment_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inv_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_vendors" ADD CONSTRAINT "pur_vendors_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_orders" ADD CONSTRAINT "pur_orders_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_orders" ADD CONSTRAINT "pur_orders_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "pur_vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_orders" ADD CONSTRAINT "pur_orders_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "inv_warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_order_lines" ADD CONSTRAINT "pur_order_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "pur_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_order_lines" ADD CONSTRAINT "pur_order_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inv_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_receipts" ADD CONSTRAINT "pur_receipts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_receipts" ADD CONSTRAINT "pur_receipts_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "pur_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_receipts" ADD CONSTRAINT "pur_receipts_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "inv_warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_receipts" ADD CONSTRAINT "pur_receipts_received_by_fkey" FOREIGN KEY ("received_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_receipts" ADD CONSTRAINT "pur_receipts_reversed_by_fkey" FOREIGN KEY ("reversed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_receipt_lines" ADD CONSTRAINT "pur_receipt_lines_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "pur_receipts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_receipt_lines" ADD CONSTRAINT "pur_receipt_lines_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "pur_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_receipt_lines" ADD CONSTRAINT "pur_receipt_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inv_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_bills" ADD CONSTRAINT "pur_bills_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_bills" ADD CONSTRAINT "pur_bills_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "pur_vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_bills" ADD CONSTRAINT "pur_bills_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "pur_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_bill_lines" ADD CONSTRAINT "pur_bill_lines_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "pur_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_bill_lines" ADD CONSTRAINT "pur_bill_lines_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "pur_order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pur_bill_lines" ADD CONSTRAINT "pur_bill_lines_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inv_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_accounts" ADD CONSTRAINT "fin_accounts_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_accounts" ADD CONSTRAINT "fin_accounts_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "fin_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_journals" ADD CONSTRAINT "fin_journals_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_journals" ADD CONSTRAINT "fin_journals_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_journals" ADD CONSTRAINT "fin_journals_reversal_of_id_fkey" FOREIGN KEY ("reversal_of_id") REFERENCES "fin_journals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_journal_lines" ADD CONSTRAINT "fin_journal_lines_journal_id_fkey" FOREIGN KEY ("journal_id") REFERENCES "fin_journals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_journal_lines" ADD CONSTRAINT "fin_journal_lines_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "fin_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_ar_entries" ADD CONSTRAINT "fin_ar_entries_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_ar_entries" ADD CONSTRAINT "fin_ar_entries_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "sales_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_ar_entries" ADD CONSTRAINT "fin_ar_entries_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "sales_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_ap_entries" ADD CONSTRAINT "fin_ap_entries_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_ap_entries" ADD CONSTRAINT "fin_ap_entries_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "pur_vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_ap_entries" ADD CONSTRAINT "fin_ap_entries_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "pur_bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_payments" ADD CONSTRAINT "fin_payments_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_payments" ADD CONSTRAINT "fin_payments_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "fin_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_payments" ADD CONSTRAINT "fin_payments_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_payment_applications" ADD CONSTRAINT "fin_payment_applications_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "fin_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_payment_applications" ADD CONSTRAINT "fin_payment_applications_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "sales_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_payment_applications" ADD CONSTRAINT "fin_payment_applications_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "pur_bills"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Domain invariants Prisma cannot express natively.
ALTER TABLE "document_sequences" ADD CONSTRAINT "document_sequences_next_value_positive" CHECK ("next_value" > 0);

ALTER TABLE "sales_quote_lines" ADD CONSTRAINT "sales_quote_lines_amounts_valid" CHECK ("quantity" > 0 AND "unit_price" >= 0 AND "discount" BETWEEN 0 AND 100 AND "total" >= 0);
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_amounts_valid" CHECK ("quantity" > 0 AND "unit_price" >= 0 AND "discount" BETWEEN 0 AND 100 AND "total" >= 0 AND "quantity_reserved" BETWEEN 0 AND "quantity" AND "quantity_fulfilled" BETWEEN 0 AND "quantity" AND (("quantity_fulfilled" = 0 AND "fulfillment_unit_cost" IS NULL) OR ("quantity_fulfilled" > 0 AND "fulfillment_unit_cost" >= 0)));
ALTER TABLE "sales_invoice_lines" ADD CONSTRAINT "sales_invoice_lines_amounts_valid" CHECK ("quantity" > 0 AND "unit_price" >= 0 AND "discount" BETWEEN 0 AND 100 AND "total" >= 0);
ALTER TABLE "sales_prices" ADD CONSTRAINT "sales_prices_amounts_valid" CHECK ("unit_price" >= 0 AND "min_quantity" > 0);
ALTER TABLE "sales_quotes" ADD CONSTRAINT "sales_quotes_totals_valid" CHECK ("subtotal" >= 0 AND "tax_amount" >= 0 AND "tax_rate" BETWEEN 0 AND 100 AND "total" >= 0);
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_totals_valid" CHECK ("subtotal" >= 0 AND "tax_amount" >= 0 AND "tax_rate" BETWEEN 0 AND 100 AND "total" >= 0);
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_totals_valid" CHECK ("subtotal" >= 0 AND "tax_amount" >= 0 AND "tax_rate" BETWEEN 0 AND 100 AND "total" >= 0 AND "paid_amount" BETWEEN 0 AND "total" AND "due_date" >= "issue_date");

ALTER TABLE "inv_products" ADD CONSTRAINT "inv_products_cost_nonnegative" CHECK ("cost" >= 0);
ALTER TABLE "inv_stock" ADD CONSTRAINT "inv_stock_quantities_valid" CHECK ("quantity" >= 0 AND "reserved" >= 0 AND "available" >= 0 AND "available" = "quantity" - "reserved");
ALTER TABLE "inv_movements" ADD CONSTRAINT "inv_movements_nonzero" CHECK ("quantity" <> 0);
ALTER TABLE "inv_adjustment_lines" ADD CONSTRAINT "inv_adjustment_lines_quantities_valid" CHECK ("old_qty" >= 0 AND "new_qty" >= 0);

ALTER TABLE "pur_order_lines" ADD CONSTRAINT "pur_order_lines_amounts_valid" CHECK ("quantity" > 0 AND "unit_cost" >= 0 AND "total" >= 0 AND "quantity_received" BETWEEN 0 AND "quantity" AND "quantity_billed" BETWEEN 0 AND "quantity_received");
ALTER TABLE "pur_receipts" ADD CONSTRAINT "pur_receipts_reversal_coherent" CHECK (("reversed_at" IS NULL AND "reversed_by" IS NULL AND "reversal_reason" IS NULL) OR ("reversed_at" IS NOT NULL AND "reversed_by" IS NOT NULL AND length(trim("reversal_reason")) > 0));
ALTER TABLE "pur_receipt_lines" ADD CONSTRAINT "pur_receipt_lines_amounts_valid" CHECK ("quantity_received" > 0 AND "unit_cost" >= 0 AND "product_cost_before" >= 0 AND "product_cost_after" >= 0);
ALTER TABLE "pur_bill_lines" ADD CONSTRAINT "pur_bill_lines_amounts_valid" CHECK ("quantity" > 0 AND "unit_cost" >= 0 AND "total" >= 0);
ALTER TABLE "pur_orders" ADD CONSTRAINT "pur_orders_totals_valid" CHECK ("subtotal" >= 0 AND "tax_amount" >= 0 AND "tax_rate" BETWEEN 0 AND 100 AND "total" >= 0);
ALTER TABLE "pur_bills" ADD CONSTRAINT "pur_bills_totals_valid" CHECK ("subtotal" >= 0 AND "tax_amount" >= 0 AND "tax_rate" BETWEEN 0 AND 100 AND "total" >= 0 AND "paid_amount" BETWEEN 0 AND "total" AND "due_date" >= "issue_date");

ALTER TABLE "fin_journals" ADD CONSTRAINT "fin_journals_balanced" CHECK ("total_debits" >= 0 AND "total_credits" >= 0 AND "total_debits" = "total_credits");
ALTER TABLE "fin_journal_lines" ADD CONSTRAINT "fin_journal_lines_one_sided" CHECK (("debit" > 0 AND "credit" = 0) OR ("credit" > 0 AND "debit" = 0));

-- A header can be balanced while still disagreeing with its lines. Defer this
-- check until commit so Prisma nested writes can create the header and lines in
-- one transaction without exposing an inconsistent ledger state.
CREATE FUNCTION "assert_fin_journal_line_totals"("target_journal_id" TEXT) RETURNS void AS $$
DECLARE
  header_debits NUMERIC(19,4);
  header_credits NUMERIC(19,4);
  line_debits NUMERIC(19,4);
  line_credits NUMERIC(19,4);
  line_count INTEGER;
BEGIN
  SELECT "total_debits", "total_credits"
    INTO header_debits, header_credits
    FROM "fin_journals"
    WHERE "id" = "target_journal_id";

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT COALESCE(SUM("debit"), 0), COALESCE(SUM("credit"), 0), COUNT(*)
    INTO line_debits, line_credits, line_count
    FROM "fin_journal_lines"
    WHERE "journal_id" = "target_journal_id";

  IF line_count < 2 OR header_debits <> line_debits OR header_credits <> line_credits OR line_debits <> line_credits THEN
    RAISE EXCEPTION 'Journal % header/line totals are inconsistent', "target_journal_id"
      USING ERRCODE = '23514';
  END IF;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION "enforce_fin_journal_header_totals"() RETURNS trigger AS $$
BEGIN
  PERFORM "assert_fin_journal_line_totals"(NEW."id");
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION "enforce_fin_journal_line_totals"() RETURNS trigger AS $$
BEGIN
  IF TG_OP <> 'DELETE' THEN
    PERFORM "assert_fin_journal_line_totals"(NEW."journal_id");
  END IF;
  IF TG_OP <> 'INSERT' AND (TG_OP = 'DELETE' OR OLD."journal_id" <> NEW."journal_id") THEN
    PERFORM "assert_fin_journal_line_totals"(OLD."journal_id");
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "fin_journals_line_totals_match"
AFTER INSERT OR UPDATE ON "fin_journals"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "enforce_fin_journal_header_totals"();

CREATE CONSTRAINT TRIGGER "fin_journal_lines_header_totals_match"
AFTER INSERT OR UPDATE OR DELETE ON "fin_journal_lines"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION "enforce_fin_journal_line_totals"();

ALTER TABLE "fin_ar_entries" ADD CONSTRAINT "fin_ar_entries_balance_valid" CHECK ("amount" >= 0 AND "balance" BETWEEN 0 AND "amount");
ALTER TABLE "fin_ap_entries" ADD CONSTRAINT "fin_ap_entries_balance_valid" CHECK ("amount" >= 0 AND "balance" BETWEEN 0 AND "amount");
ALTER TABLE "fin_payments" ADD CONSTRAINT "fin_payments_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "fin_payment_applications" ADD CONSTRAINT "fin_payment_applications_valid" CHECK ("amount" > 0 AND (("invoice_id" IS NOT NULL)::integer + ("bill_id" IS NOT NULL)::integer) = 1);
