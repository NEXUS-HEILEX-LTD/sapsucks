-- Closing the books: nothing can be posted on or before this day, so a period that was reported
-- stays as it was reported. Null while no period is closed, as for every existing organization.
ALTER TABLE "organizations" ADD COLUMN     "books_locked_through" DATE;
