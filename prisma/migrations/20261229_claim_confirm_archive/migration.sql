ALTER TABLE "Claim" ADD COLUMN "explanation" TEXT, ADD COLUMN "representative" TEXT, ADD COLUMN "reference" TEXT, ADD COLUMN "missingDocuments" TEXT, ADD COLUMN "archivedAt" TIMESTAMP(3);
ALTER TABLE "ClaimEvent" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;
