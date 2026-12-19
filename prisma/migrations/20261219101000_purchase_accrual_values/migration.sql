-- Receipts and bills posted to goods received not invoiced (2200) in steps of the quantity received
-- and billed so far. Undoing a step that was not the latest left a cent behind. Receipt and bill
-- lines now keep the amount they posted, and later documents start from those amounts.
--
-- The amounts are optional because an instance of the previous version may still save lines while
-- this one is being deployed; the application reads a missing amount as the rounded line value.

-- AlterTable
ALTER TABLE "pur_order_lines" ADD COLUMN     "accrual_rounding" DECIMAL(19,4) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "pur_receipt_lines" ADD COLUMN     "accrued_value" DECIMAL(19,4);

-- AlterTable
ALTER TABLE "pur_bill_lines" ADD COLUMN     "cleared_value" DECIMAL(19,4);

-- CreateIndex
CREATE INDEX "pur_receipt_lines_order_line_id_idx" ON "pur_receipt_lines"("order_line_id");

-- What existing receipt lines posted. A journal has one amount for all lines of its receipt, so
-- each line gets its step, as the application worked it out, and the line worth the most takes
-- any difference from the journal (older versions rounded in other ways). A receipt without a
-- journal posted nothing.
--
-- A cent that finished purchase orders already left in 2200 stays there, because a migration must
-- not post: a journal between 2200 and 5100 clears it.
WITH "valued" AS (
  SELECT line."id", line."receipt_id", receipt."org_id",
    ROUND((COALESCE(SUM(earlier."quantity"), 0) + line."quantity_received") * line."unit_cost", 2)
      - ROUND(COALESCE(SUM(earlier."quantity"), 0) * line."unit_cost", 2) AS "value"
  FROM "pur_receipt_lines" AS line
  JOIN "pur_receipts" AS receipt ON receipt."id" = line."receipt_id"
  -- Receipts of the same purchase-order line that were in effect when this one was posted.
  LEFT JOIN (
    SELECT other."id", other."created_at", other."reversed_at",
      other_line."order_line_id", other_line."quantity_received" AS "quantity"
    FROM "pur_receipt_lines" AS other_line
    JOIN "pur_receipts" AS other ON other."id" = other_line."receipt_id"
  ) AS earlier
    ON earlier."order_line_id" = line."order_line_id"
    AND (earlier."created_at", earlier."id") < (receipt."created_at", receipt."id")
    AND (earlier."reversed_at" IS NULL OR earlier."reversed_at" > receipt."created_at")
  GROUP BY line."id", receipt."org_id"
),
"ranked" AS (
  SELECT valued.*,
    SUM(valued."value") OVER (PARTITION BY valued."receipt_id") AS "total",
    ROW_NUMBER() OVER (PARTITION BY valued."receipt_id" ORDER BY valued."value" DESC, valued."id") AS "place"
  FROM "valued" AS valued
),
"posted" AS (
  SELECT journal."org_id", journal."reference_id", SUM(entry."credit" - entry."debit") AS "value"
  FROM "fin_journals" AS journal
  JOIN "fin_journal_lines" AS entry ON entry."journal_id" = journal."id"
  JOIN "fin_accounts" AS account ON account."id" = entry."account_id"
  WHERE journal."reference_type" = 'PURCHASE_RECEIPT' AND account."code" = '2200'
  GROUP BY journal."org_id", journal."reference_id"
)
UPDATE "pur_receipt_lines" AS line
SET "accrued_value" = CASE
    WHEN posted."value" IS NULL THEN 0
    WHEN ranked."place" = 1 THEN ranked."value" + posted."value" - ranked."total"
    ELSE ranked."value"
  END
FROM "ranked" AS ranked
LEFT JOIN "posted" AS posted
  ON posted."org_id" = ranked."org_id" AND posted."reference_id" = ranked."receipt_id"
WHERE line."id" = ranked."id" AND line."accrued_value" IS NULL;

-- The same for existing bill lines. A cancelled bill last changed when it was cancelled.
WITH "valued" AS (
  SELECT line."id", line."bill_id", bill."org_id",
    ROUND((COALESCE(SUM(earlier."quantity"), 0) + line."quantity") * line."unit_cost", 2)
      - ROUND(COALESCE(SUM(earlier."quantity"), 0) * line."unit_cost", 2) AS "value"
  FROM "pur_bill_lines" AS line
  JOIN "pur_bills" AS bill ON bill."id" = line."bill_id"
  LEFT JOIN (
    SELECT other."id", other."created_at", other."status", other."updated_at",
      other_line."order_line_id", other_line."quantity"
    FROM "pur_bill_lines" AS other_line
    JOIN "pur_bills" AS other ON other."id" = other_line."bill_id"
  ) AS earlier
    ON earlier."order_line_id" = line."order_line_id"
    AND (earlier."created_at", earlier."id") < (bill."created_at", bill."id")
    AND (earlier."status" <> 'CANCELLED' OR earlier."updated_at" > bill."created_at")
  GROUP BY line."id", bill."org_id"
),
"ranked" AS (
  SELECT valued.*,
    SUM(valued."value") OVER (PARTITION BY valued."bill_id") AS "total",
    ROW_NUMBER() OVER (PARTITION BY valued."bill_id" ORDER BY valued."value" DESC, valued."id") AS "place"
  FROM "valued" AS valued
),
"posted" AS (
  SELECT journal."org_id", journal."reference_id", SUM(entry."debit" - entry."credit") AS "value"
  FROM "fin_journals" AS journal
  JOIN "fin_journal_lines" AS entry ON entry."journal_id" = journal."id"
  JOIN "fin_accounts" AS account ON account."id" = entry."account_id"
  WHERE journal."reference_type" = 'PURCHASE_BILL' AND account."code" = '2200'
  GROUP BY journal."org_id", journal."reference_id"
)
UPDATE "pur_bill_lines" AS line
SET "cleared_value" = CASE
    WHEN posted."value" IS NULL THEN 0
    WHEN ranked."place" = 1 THEN ranked."value" + posted."value" - ranked."total"
    ELSE ranked."value"
  END
FROM "ranked" AS ranked
LEFT JOIN "posted" AS posted
  ON posted."org_id" = ranked."org_id" AND posted."reference_id" = ranked."bill_id"
WHERE line."id" = ranked."id" AND line."cleared_value" IS NULL;
