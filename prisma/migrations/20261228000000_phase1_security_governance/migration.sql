-- Phase 1 security & governance: benchmark provenance/approval and
-- atomic external-share consumption.
--
-- NOTE: "CostBenchmarkDataset" and "ExternalShare" are created by the later
-- migration 20261229_enterprise_phases_4_8. On databases where this migration
-- runs before those tables exist, every statement below is a no-op; the
-- companion migration 20261231000001_phase1_security_governance_catchup applies
-- the same changes once the tables are guaranteed to exist.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'CostBenchmarkDataset'
  ) THEN
    EXECUTE $ddl$
      ALTER TABLE "CostBenchmarkDataset"
        ADD COLUMN IF NOT EXISTS "sourceUrl" TEXT,
        ADD COLUMN IF NOT EXISTS "license" TEXT,
        ADD COLUMN IF NOT EXISTS "methodology" TEXT,
        ADD COLUMN IF NOT EXISTS "provenanceHash" TEXT,
        ADD COLUMN IF NOT EXISTS "approvalStatus" TEXT NOT NULL DEFAULT 'pending_review',
        ADD COLUMN IF NOT EXISTS "submittedBy" TEXT,
        ADD COLUMN IF NOT EXISTS "reviewedBy" TEXT,
        ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3),
        ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT
    $ddl$;

    -- Existing datasets were imported without provenance review: keep them out
    -- of authoritative valuation until an administrator approves them.
    EXECUTE 'UPDATE "CostBenchmarkDataset" SET "approvalStatus" = ''pending_review'' WHERE "approvalStatus" IS NULL';

    EXECUTE $ddl$
      CREATE INDEX IF NOT EXISTS "CostBenchmarkDataset_approvalStatus_sourceReliability_idx"
        ON "CostBenchmarkDataset"("approvalStatus", "sourceReliability")
    $ddl$;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'ExternalShare'
  ) THEN
    EXECUTE $ddl$
      ALTER TABLE "ExternalShare"
        ADD COLUMN IF NOT EXISTS "maxUses" INTEGER NOT NULL DEFAULT 1,
        ADD COLUMN IF NOT EXISTS "useCount" INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "claimedAt" TIMESTAMP(3)
    $ddl$;
  END IF;
END $$;
