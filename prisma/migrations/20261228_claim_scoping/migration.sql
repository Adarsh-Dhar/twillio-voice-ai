DROP INDEX "Claim_contactId_key";
CREATE INDEX "Claim_contactId_idx" ON "Claim"("contactId");
CREATE INDEX "Claim_ownerId_idx" ON "Claim"("ownerId");
ALTER TABLE "ContactFile" ADD COLUMN "claimId" TEXT REFERENCES "Claim"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Call" ADD COLUMN "claimId" TEXT REFERENCES "Claim"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- Until now a contact had at most one claim, so its files and phone calls belong to it.
UPDATE "ContactFile" f SET "claimId" = c."id" FROM "Claim" c WHERE c."contactId" = f."contactId" AND c."ownerId" = f."ownerId";
UPDATE "Call" k SET "claimId" = c."id" FROM "Claim" c WHERE c."contactId" = k."contactId" AND k."providerSid" IS NOT NULL;
