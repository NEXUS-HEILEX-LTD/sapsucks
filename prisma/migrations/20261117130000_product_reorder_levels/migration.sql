-- AlterTable
ALTER TABLE "inv_products" ADD COLUMN     "reorder_level" DECIMAL(19,4);


-- Domain invariant Prisma cannot express natively.
ALTER TABLE "inv_products" ADD CONSTRAINT "inv_products_reorder_level_nonnegative" CHECK ("reorder_level" IS NULL OR "reorder_level" >= 0);
