-- An owner can close the organization. Its data stays, nobody can sign in, and the date says when
-- the retention period before permanent deletion started.
-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "closed_at" TIMESTAMP(3);
