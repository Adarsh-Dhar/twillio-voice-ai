-- Phase 1 security & governance: benchmark provenance/approval and
-- atomic external-share consumption.

-- AlterTable
ALTER TABLE "CostBenchmarkDataset"
  ADD COLUMN "sourceUrl" TEXT,
  ADD COLUMN "license" TEXT,
  ADD COLUMN "methodology" TEXT,
  ADD COLUMN "provenanceHash" TEXT,
  ADD COLUMN "approvalStatus" TEXT NOT NULL DEFAULT 'pending_review',
  ADD COLUMN "submittedBy" TEXT,
  ADD COLUMN "reviewedBy" TEXT,
  ADD COLUMN "reviewedAt" TIMESTAMP(3),
  ADD COLUMN "rejectionReason" TEXT;

-- Existing datasets were imported without provenance review: keep them out of
-- authoritative valuation until an administrator approves them.
UPDATE "CostBenchmarkDataset" SET "approvalStatus" = 'pending_review';

-- CreateIndex
CREATE INDEX "CostBenchmarkDataset_approvalStatus_sourceReliability_idx"
  ON "CostBenchmarkDataset"("approvalStatus", "sourceReliability");

-- AlterTable
ALTER TABLE "ExternalShare"
  ADD COLUMN "maxUses" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "useCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "claimedAt" TIMESTAMP(3);
