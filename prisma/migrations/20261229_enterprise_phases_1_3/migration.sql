-- Phase 1-3: enterprise policy intelligence + claim readiness

CREATE TABLE "InsurerDirectory" (
    "id" TEXT NOT NULL,
    "legalName" TEXT NOT NULL,
    "displayName" TEXT,
    "jurisdiction" TEXT,
    "organizationCode" TEXT,
    "website" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InsurerDirectory_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "InsurerDirectory_organizationCode_key" ON "InsurerDirectory"("organizationCode");
CREATE INDEX "InsurerDirectory_jurisdiction_idx" ON "InsurerDirectory"("jurisdiction");
CREATE INDEX "InsurerDirectory_status_idx" ON "InsurerDirectory"("status");

ALTER TABLE "InsurancePolicy"
    ADD COLUMN "insurerDirectoryId" TEXT,
    ADD COLUMN "product" TEXT,
    ADD COLUMN "plan" TEXT,
    ADD COLUMN "jurisdiction" TEXT;
CREATE INDEX "InsurancePolicy_insurerDirectoryId_idx" ON "InsurancePolicy"("insurerDirectoryId");
ALTER TABLE "InsurancePolicy"
    ADD CONSTRAINT "InsurancePolicy_insurerDirectoryId_fkey"
    FOREIGN KEY ("insurerDirectoryId") REFERENCES "InsurerDirectory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PolicyClause" ADD COLUMN "category" TEXT;

CREATE TABLE "PolicyVersion" (
    "id" TEXT NOT NULL,
    "policyId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveTo" TIMESTAMP(3),
    "documentId" TEXT,
    "versionStatus" TEXT NOT NULL DEFAULT 'current',
    "supersedesVersionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PolicyVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PolicyVersion_policyId_versionNumber_key" ON "PolicyVersion"("policyId", "versionNumber");
CREATE INDEX "PolicyVersion_policyId_versionStatus_idx" ON "PolicyVersion"("policyId", "versionStatus");
CREATE INDEX "PolicyVersion_documentId_idx" ON "PolicyVersion"("documentId");
ALTER TABLE "PolicyVersion"
    ADD CONSTRAINT "PolicyVersion_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "InsurancePolicy"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "PolicyVersion_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "ContactFile"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "PolicyVersion_supersedesVersionId_fkey" FOREIGN KEY ("supersedesVersionId") REFERENCES "PolicyVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "CoverageRule" (
    "id" TEXT NOT NULL,
    "policyVersionId" TEXT NOT NULL,
    "clauseId" TEXT,
    "ruleType" TEXT NOT NULL,
    "condition" JSONB,
    "outcome" TEXT NOT NULL DEFAULT 'unknown',
    "amountLimit" DECIMAL(14,2),
    "percentageLimit" DECIMAL(7,4),
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "applicability" TEXT,
    "sourceReferences" JSONB,
    "verificationStatus" TEXT NOT NULL DEFAULT 'unverified',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CoverageRule_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CoverageRule_policyVersionId_ruleType_idx" ON "CoverageRule"("policyVersionId", "ruleType");
CREATE INDEX "CoverageRule_clauseId_idx" ON "CoverageRule"("clauseId");
ALTER TABLE "CoverageRule"
    ADD CONSTRAINT "CoverageRule_policyVersionId_fkey" FOREIGN KEY ("policyVersionId") REFERENCES "PolicyVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "CoverageRule_clauseId_fkey" FOREIGN KEY ("clauseId") REFERENCES "PolicyClause"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "PolicyDependency" (
    "id" TEXT NOT NULL,
    "policyVersionId" TEXT NOT NULL,
    "sourceClauseId" TEXT NOT NULL,
    "dependentClauseId" TEXT NOT NULL,
    "relationshipType" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PolicyDependency_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PolicyDependency_policyVersionId_sourceClauseId_dependentClauseId_re_key" ON "PolicyDependency"("policyVersionId", "sourceClauseId", "dependentClauseId", "relationshipType");
CREATE INDEX "PolicyDependency_policyVersionId_idx" ON "PolicyDependency"("policyVersionId");
ALTER TABLE "PolicyDependency"
    ADD CONSTRAINT "PolicyDependency_policyVersionId_fkey" FOREIGN KEY ("policyVersionId") REFERENCES "PolicyVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "PolicyDependency_sourceClauseId_fkey" FOREIGN KEY ("sourceClauseId") REFERENCES "PolicyClause"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "PolicyDependency_dependentClauseId_fkey" FOREIGN KEY ("dependentClauseId") REFERENCES "PolicyClause"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "CoverageAssessment" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "policyVersionId" TEXT,
    "assessment" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "rulesEvaluated" JSONB,
    "explanation" TEXT,
    "sources" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CoverageAssessment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CoverageAssessment_claimId_createdAt_idx" ON "CoverageAssessment"("claimId", "createdAt");
ALTER TABLE "CoverageAssessment"
    ADD CONSTRAINT "CoverageAssessment_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "CoverageAssessment_policyVersionId_fkey" FOREIGN KEY ("policyVersionId") REFERENCES "PolicyVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE TABLE "_CoverageAssessmentToCoverageRule" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,
    CONSTRAINT "_CoverageAssessmentToCoverageRule_AB_pkey" PRIMARY KEY ("A","B")
);
CREATE INDEX "_CoverageAssessmentToCoverageRule_B_index" ON "_CoverageAssessmentToCoverageRule"("B");
ALTER TABLE "_CoverageAssessmentToCoverageRule"
    ADD CONSTRAINT "_CoverageAssessmentToCoverageRule_A_fkey" FOREIGN KEY ("A") REFERENCES "CoverageAssessment"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "_CoverageAssessmentToCoverageRule_B_fkey" FOREIGN KEY ("B") REFERENCES "CoverageRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ReadinessTemplate" (
    "id" TEXT NOT NULL,
    "jurisdiction" TEXT,
    "claimType" TEXT,
    "insurerDirectoryId" TEXT,
    "policyProduct" TEXT,
    "requirements" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveTo" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ReadinessTemplate_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ReadinessTemplate_claimType_jurisdiction_idx" ON "ReadinessTemplate"("claimType", "jurisdiction");
CREATE INDEX "ReadinessTemplate_insurerDirectoryId_idx" ON "ReadinessTemplate"("insurerDirectoryId");
CREATE INDEX "ReadinessTemplate_status_idx" ON "ReadinessTemplate"("status");
ALTER TABLE "ReadinessTemplate"
    ADD CONSTRAINT "ReadinessTemplate_insurerDirectoryId_fkey" FOREIGN KEY ("insurerDirectoryId") REFERENCES "InsurerDirectory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "ClaimReadinessAssessment" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "policyVersionId" TEXT,
    "templateId" TEXT,
    "assessmentVersion" INTEGER NOT NULL DEFAULT 1,
    "readinessStatus" TEXT NOT NULL DEFAULT 'needs_attention',
    "readinessScore" INTEGER NOT NULL DEFAULT 0,
    "blockerCount" INTEGER NOT NULL DEFAULT 0,
    "warningCount" INTEGER NOT NULL DEFAULT 0,
    "assessmentSnapshot" JSONB,
    "triggerEvent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ClaimReadinessAssessment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ClaimReadinessAssessment_claimId_createdAt_idx" ON "ClaimReadinessAssessment"("claimId", "createdAt");
ALTER TABLE "ClaimReadinessAssessment"
    ADD CONSTRAINT "ClaimReadinessAssessment_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "ClaimReadinessAssessment_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ReadinessTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "ClaimReadinessCheck" (
    "id" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "ruleCode" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'warning',
    "description" TEXT NOT NULL,
    "sourceReferences" JSONB,
    "recommendedAction" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ClaimReadinessCheck_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ClaimReadinessCheck_assessmentId_category_idx" ON "ClaimReadinessCheck"("assessmentId", "category");
CREATE INDEX "ClaimReadinessCheck_assessmentId_status_idx" ON "ClaimReadinessCheck"("assessmentId", "status");
ALTER TABLE "ClaimReadinessCheck"
    ADD CONSTRAINT "ClaimReadinessCheck_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "ClaimReadinessAssessment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
