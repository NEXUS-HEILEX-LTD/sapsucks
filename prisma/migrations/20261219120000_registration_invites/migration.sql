-- Sign-up can be limited to people who hold an invite code (REGISTRATION_MODE). Each code creates
-- one organization, expires, and can be meant for one email address. Only its digest is stored.
-- CreateTable
CREATE TABLE "registration_invites" (
    "id" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "email" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "org_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "registration_invites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "registration_invites_code_hash_key" ON "registration_invites"("code_hash");

-- CreateIndex
CREATE UNIQUE INDEX "registration_invites_org_id_key" ON "registration_invites"("org_id");

-- AddForeignKey
ALTER TABLE "registration_invites" ADD CONSTRAINT "registration_invites_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
