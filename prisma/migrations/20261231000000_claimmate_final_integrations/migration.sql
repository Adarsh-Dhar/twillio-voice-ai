-- AlterTable
ALTER TABLE "ClaimDispute" ADD COLUMN     "analysis" JSONB,
ADD COLUMN     "analysisUpdatedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ClaimEvidenceRequirement" ADD COLUMN     "reviewNotes" TEXT;

-- AlterTable
ALTER TABLE "ExtractedFact" ADD COLUMN     "dedupeKey" TEXT;

-- AlterTable
ALTER TABLE "NotificationOutbox" ADD COLUMN     "claimedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PolicyClause" ADD COLUMN     "dedupeKey" TEXT;

-- AlterTable
ALTER TABLE "SettlementLineItem" ADD COLUMN     "comparisonVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "isCurrent" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "sourceQuote" TEXT;

-- AlterTable (backfilled before NOT NULL + unique constraint)
ALTER TABLE "AppealDraft" ADD COLUMN     "versionKey" TEXT;

-- Backfill versionKey for existing AppealDraft rows.
-- claimId:scope:version where scope is disputeId or "claim".
-- Duplicate (claimId, disputeId, version) rows get a numeric suffix to stay unique.
WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY "claimId", "disputeId", "version"
      ORDER BY "createdAt", id
    ) AS rn
  FROM "AppealDraft"
)
UPDATE "AppealDraft" a
SET "versionKey" =
  a."claimId" || ':' ||
  COALESCE(a."disputeId", 'claim') || ':' ||
  a."version"::text ||
  CASE WHEN r.rn > 1 THEN '-' || r.rn::text ELSE '' END
FROM ranked r
WHERE a.id = r.id;

ALTER TABLE "AppealDraft" ALTER COLUMN "versionKey" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "AppealDraft_versionKey_key" ON "AppealDraft"("versionKey");

-- CreateIndex
CREATE UNIQUE INDEX "ExtractedFact_dedupeKey_key" ON "ExtractedFact"("dedupeKey");

-- CreateIndex
CREATE UNIQUE INDEX "PolicyClause_dedupeKey_key" ON "PolicyClause"("dedupeKey");

-- CreateIndex
CREATE INDEX "SettlementLineItem_disputeId_comparisonVersion_idx" ON "SettlementLineItem"("disputeId", "comparisonVersion");
