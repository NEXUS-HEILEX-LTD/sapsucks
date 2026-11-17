-- A payment application takes effect on its own day: the payment date when it is made with the
-- payment, the day it is made when an on-account payment is applied later. Point-in-time aging
-- uses it, so applying a payment later no longer changes earlier periods.
ALTER TABLE "fin_payment_applications" ADD COLUMN "applied_on" DATE;

-- Existing applications were made with their payments.
UPDATE "fin_payment_applications" AS application
SET "applied_on" = payment."date"
FROM "fin_payments" AS payment
WHERE payment."id" = application."payment_id";

ALTER TABLE "fin_payment_applications" ALTER COLUMN "applied_on" SET NOT NULL;
