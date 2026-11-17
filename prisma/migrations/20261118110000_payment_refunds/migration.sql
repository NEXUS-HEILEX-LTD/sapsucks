-- Refunds of the unapplied (on-account) part of a payment: money returned to a customer who
-- paid too much, or by a vendor who was prepaid.
-- CreateTable
CREATE TABLE "fin_payment_refunds" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "amount" DECIMAL(19,4) NOT NULL,
    "date" DATE NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fin_payment_refunds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "fin_payment_refunds_payment_id_idx" ON "fin_payment_refunds"("payment_id");

-- CreateIndex
CREATE INDEX "fin_payment_refunds_org_id_date_idx" ON "fin_payment_refunds"("org_id", "date");

-- AddForeignKey
ALTER TABLE "fin_payment_refunds" ADD CONSTRAINT "fin_payment_refunds_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_payment_refunds" ADD CONSTRAINT "fin_payment_refunds_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "fin_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fin_payment_refunds" ADD CONSTRAINT "fin_payment_refunds_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A refund returns a positive amount (it cannot exceed the payment's unapplied part; the service
-- checks that under a serializable transaction).
ALTER TABLE "fin_payment_refunds" ADD CONSTRAINT "fin_payment_refunds_amount_positive" CHECK ("amount" > 0);
