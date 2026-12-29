-- Catch-up for 20261228000000_phase1_security_governance.
--
-- That migration sorts before 20261229_enterprise_phases_4_8, which is where
-- "CostBenchmarkDataset" and "ExternalShare" are actually created. Databases
-- that applied the original statements while the tables already existed are
-- unaffected because every statement here uses IF NOT EXISTS. Fresh databases
-- receive the governance columns/indexes here, after the tables exist.

ALTER TABLE "CostBenchmarkDataset"
  ADD COLUMN IF NOT EXISTS "sourceUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "license" TEXT,
  ADD COLUMN IF NOT EXISTS "methodology" TEXT,
  ADD COLUMN IF NOT EXISTS "provenanceHash" TEXT,
  ADD COLUMN IF NOT EXISTS "approvalStatus" TEXT NOT NULL DEFAULT 'pending_review',
  ADD COLUMN IF NOT EXISTS "submittedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT;

UPDATE "CostBenchmarkDataset" SET "approvalStatus" = 'pending_review' WHERE "approvalStatus" IS NULL;

CREATE INDEX IF NOT EXISTS "CostBenchmarkDataset_approvalStatus_sourceReliability_idx"
  ON "CostBenchmarkDataset"("approvalStatus", "sourceReliability");

ALTER TABLE "ExternalShare"
  ADD COLUMN IF NOT EXISTS "maxUses" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "useCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "claimedAt" TIMESTAMP(3);
