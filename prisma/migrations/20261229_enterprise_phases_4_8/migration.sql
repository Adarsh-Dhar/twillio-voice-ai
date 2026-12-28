-- Phase 4: multi-party coordination
CREATE TABLE "PartyAccessGrant" (
    "id" TEXT NOT NULL, "claimId" TEXT NOT NULL, "partyId" TEXT NOT NULL,
    "accessType" TEXT NOT NULL, "scope" TEXT NOT NULL DEFAULT 'contact_only',
    "grantedBy" TEXT NOT NULL, "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3), "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PartyAccessGrant_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PartyAccessGrant_claimId_partyId_idx" ON "PartyAccessGrant"("claimId", "partyId");
CREATE INDEX "PartyAccessGrant_partyId_idx" ON "PartyAccessGrant"("partyId");
ALTER TABLE "PartyAccessGrant"
    ADD CONSTRAINT "PartyAccessGrant_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "PartyAccessGrant_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "ClaimParty"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ExternalShare" (
    "id" TEXT NOT NULL, "claimId" TEXT NOT NULL, "partyId" TEXT,
    "tokenHash" TEXT NOT NULL, "resourceType" TEXT NOT NULL, "resourceId" TEXT NOT NULL,
    "permissions" TEXT NOT NULL DEFAULT 'upload', "purpose" TEXT,
    "expiresAt" TIMESTAMP(3), "revokedAt" TIMESTAMP(3), "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExternalShare_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ExternalShare_tokenHash_key" ON "ExternalShare"("tokenHash");
CREATE INDEX "ExternalShare_claimId_idx" ON "ExternalShare"("claimId");
CREATE INDEX "ExternalShare_resourceType_resourceId_idx" ON "ExternalShare"("resourceType", "resourceId");
ALTER TABLE "ExternalShare"
    ADD CONSTRAINT "ExternalShare_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "ExternalShare_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "ClaimParty"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "DocumentRequest" (
    "id" TEXT NOT NULL, "claimId" TEXT NOT NULL, "partyId" TEXT, "requirementId" TEXT,
    "title" TEXT NOT NULL, "description" TEXT, "documentType" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending', "dueAt" TIMESTAMP(3),
    "sourceFileId" TEXT, "requestedBy" TEXT, "fulfilledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DocumentRequest_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "DocumentRequest_claimId_status_idx" ON "DocumentRequest"("claimId", "status");
CREATE INDEX "DocumentRequest_partyId_idx" ON "DocumentRequest"("partyId");
ALTER TABLE "DocumentRequest"
    ADD CONSTRAINT "DocumentRequest_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "DocumentRequest_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "ClaimParty"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Phase 5: insurer integration hub
CREATE TABLE "InsurerIntegration" (
    "id" TEXT NOT NULL, "insurerDirectoryId" TEXT, "insurerContactId" TEXT,
    "integrationType" TEXT NOT NULL, "adapterKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'configured', "environment" TEXT NOT NULL DEFAULT 'sandbox',
    "capabilities" JSONB NOT NULL, "configuration" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "InsurerIntegration_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "InsurerIntegration_insurerDirectoryId_idx" ON "InsurerIntegration"("insurerDirectoryId");
CREATE INDEX "InsurerIntegration_status_idx" ON "InsurerIntegration"("status");
ALTER TABLE "InsurerIntegration"
    ADD CONSTRAINT "InsurerIntegration_insurerDirectoryId_fkey" FOREIGN KEY ("insurerDirectoryId") REFERENCES "InsurerDirectory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "IntegrationCredential" (
    "id" TEXT NOT NULL, "integrationId" TEXT NOT NULL,
    "credentialReference" TEXT NOT NULL, "credentialType" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3), "lastRotatedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "IntegrationCredential_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "IntegrationCredential_integrationId_idx" ON "IntegrationCredential"("integrationId");
ALTER TABLE "IntegrationCredential"
    ADD CONSTRAINT "IntegrationCredential_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "InsurerIntegration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ExternalClaimReference" (
    "id" TEXT NOT NULL, "claimId" TEXT NOT NULL, "integrationId" TEXT NOT NULL,
    "externalClaimId" TEXT NOT NULL, "externalPolicyId" TEXT, "externalStatus" TEXT,
    "lastSynchronizedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ExternalClaimReference_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ExternalClaimReference_integrationId_externalClaimId_key" ON "ExternalClaimReference"("integrationId", "externalClaimId");
CREATE INDEX "ExternalClaimReference_claimId_idx" ON "ExternalClaimReference"("claimId");
ALTER TABLE "ExternalClaimReference"
    ADD CONSTRAINT "ExternalClaimReference_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "ExternalClaimReference_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "InsurerIntegration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "IntegrationEvent" (
    "id" TEXT NOT NULL, "integrationId" TEXT NOT NULL, "claimId" TEXT,
    "eventType" TEXT NOT NULL, "externalEventId" TEXT, "payloadHash" TEXT, "payload" JSONB,
    "processingStatus" TEXT NOT NULL DEFAULT 'received',
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3), "lastError" TEXT,
    CONSTRAINT "IntegrationEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "IntegrationEvent_integrationId_externalEventId_key" ON "IntegrationEvent"("integrationId", "externalEventId");
CREATE INDEX "IntegrationEvent_claimId_idx" ON "IntegrationEvent"("claimId");
CREATE INDEX "IntegrationEvent_processingStatus_idx" ON "IntegrationEvent"("processingStatus");
ALTER TABLE "IntegrationEvent"
    ADD CONSTRAINT "IntegrationEvent_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "IntegrationEvent_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "InsurerIntegration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Phase 6: settlement valuation
CREATE TABLE "MedicalExpenseItem" (
    "id" TEXT NOT NULL, "claimId" TEXT NOT NULL, "documentId" TEXT, "disputeId" TEXT,
    "description" TEXT NOT NULL, "normalizedCategory" TEXT NOT NULL,
    "procedureCode" TEXT, "quantity" DECIMAL(12,2), "unit" TEXT,
    "claimedAmount" DECIMAL(14,2) NOT NULL, "currency" TEXT NOT NULL DEFAULT 'INR',
    "serviceDate" TIMESTAMP(3), "provider" TEXT, "sourcePage" INTEGER,
    "verificationStatus" TEXT NOT NULL DEFAULT 'unverified',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MedicalExpenseItem_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MedicalExpenseItem_claimId_idx" ON "MedicalExpenseItem"("claimId");
CREATE INDEX "MedicalExpenseItem_disputeId_idx" ON "MedicalExpenseItem"("disputeId");
ALTER TABLE "MedicalExpenseItem"
    ADD CONSTRAINT "MedicalExpenseItem_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "MedicalExpenseItem_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "ContactFile"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "MedicalExpenseItem_disputeId_fkey" FOREIGN KEY ("disputeId") REFERENCES "ClaimDispute"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "SettlementDeduction" (
    "id" TEXT NOT NULL, "disputeId" TEXT NOT NULL, "expenseItemId" TEXT,
    "deductionCategory" TEXT NOT NULL,
    "claimedAmount" DECIMAL(14,2) NOT NULL, "approvedAmount" DECIMAL(14,2) NOT NULL,
    "deductedAmount" DECIMAL(14,2) NOT NULL,
    "insurerReason" TEXT, "policyClauseId" TEXT, "sourceDocumentId" TEXT, "sourcePage" INTEGER,
    "verificationStatus" TEXT NOT NULL DEFAULT 'unverified',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SettlementDeduction_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SettlementDeduction_disputeId_idx" ON "SettlementDeduction"("disputeId");
CREATE INDEX "SettlementDeduction_expenseItemId_idx" ON "SettlementDeduction"("expenseItemId");
ALTER TABLE "SettlementDeduction"
    ADD CONSTRAINT "SettlementDeduction_disputeId_fkey" FOREIGN KEY ("disputeId") REFERENCES "ClaimDispute"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "SettlementDeduction_expenseItemId_fkey" FOREIGN KEY ("expenseItemId") REFERENCES "MedicalExpenseItem"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "SettlementDeduction_policyClauseId_fkey" FOREIGN KEY ("policyClauseId") REFERENCES "PolicyClause"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "SettlementDeduction_sourceDocumentId_fkey" FOREIGN KEY ("sourceDocumentId") REFERENCES "ContactFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "CostBenchmarkDataset" (
    "id" TEXT NOT NULL, "jurisdiction" TEXT, "region" TEXT, "procedureCode" TEXT,
    "providerCategory" TEXT, "effectiveDate" TIMESTAMP(3), "expiryDate" TIMESTAMP(3),
    "source" TEXT NOT NULL, "sourceReliability" TEXT NOT NULL DEFAULT 'unverified',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CostBenchmarkDataset_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CostBenchmarkDataset_jurisdiction_procedureCode_idx" ON "CostBenchmarkDataset"("jurisdiction", "procedureCode");

CREATE TABLE "CostBenchmarkObservation" (
    "id" TEXT NOT NULL, "datasetId" TEXT NOT NULL,
    "procedureCode" TEXT NOT NULL, "region" TEXT,
    "observedLow" DECIMAL(14,2) NOT NULL, "observedMedian" DECIMAL(14,2) NOT NULL,
    "observedHigh" DECIMAL(14,2) NOT NULL, "currency" TEXT NOT NULL DEFAULT 'INR',
    "sampleSize" INTEGER, "observedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CostBenchmarkObservation_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CostBenchmarkObservation_procedureCode_region_idx" ON "CostBenchmarkObservation"("procedureCode", "region");
ALTER TABLE "CostBenchmarkObservation"
    ADD CONSTRAINT "CostBenchmarkObservation_datasetId_fkey" FOREIGN KEY ("datasetId") REFERENCES "CostBenchmarkDataset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ValuationRun" (
    "id" TEXT NOT NULL, "claimId" TEXT NOT NULL, "disputeId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'completed', "inputSnapshot" JSONB, "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ValuationRun_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ValuationRun_claimId_createdAt_idx" ON "ValuationRun"("claimId", "createdAt");
ALTER TABLE "ValuationRun"
    ADD CONSTRAINT "ValuationRun_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "ValuationRun_disputeId_fkey" FOREIGN KEY ("disputeId") REFERENCES "ClaimDispute"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Phase 7: automated case management
CREATE TABLE "WorkflowDefinition" (
    "id" TEXT NOT NULL, "name" TEXT NOT NULL, "claimType" TEXT, "jurisdiction" TEXT,
    "insurerId" TEXT, "policyProduct" TEXT, "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WorkflowDefinition_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "WorkflowDefinition_claimType_status_idx" ON "WorkflowDefinition"("claimType", "status");

CREATE TABLE "WorkflowStep" (
    "id" TEXT NOT NULL, "workflowDefinitionId" TEXT NOT NULL,
    "stepCode" TEXT NOT NULL, "name" TEXT NOT NULL, "sequence" INTEGER NOT NULL,
    "triggerType" TEXT, "completionConditions" JSONB, "requiredActions" JSONB,
    "slaHours" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WorkflowStep_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WorkflowStep_workflowDefinitionId_stepCode_key" ON "WorkflowStep"("workflowDefinitionId", "stepCode");
CREATE INDEX "WorkflowStep_workflowDefinitionId_sequence_idx" ON "WorkflowStep"("workflowDefinitionId", "sequence");
ALTER TABLE "WorkflowStep"
    ADD CONSTRAINT "WorkflowStep_workflowDefinitionId_fkey" FOREIGN KEY ("workflowDefinitionId") REFERENCES "WorkflowDefinition"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "WorkflowInstance" (
    "id" TEXT NOT NULL, "claimId" TEXT NOT NULL, "workflowDefinitionId" TEXT NOT NULL,
    "currentStage" TEXT, "status" TEXT NOT NULL DEFAULT 'active',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "WorkflowInstance_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "WorkflowInstance_claimId_status_idx" ON "WorkflowInstance"("claimId", "status");
ALTER TABLE "WorkflowInstance"
    ADD CONSTRAINT "WorkflowInstance_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "WorkflowInstance_workflowDefinitionId_fkey" FOREIGN KEY ("workflowDefinitionId") REFERENCES "WorkflowDefinition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "WorkflowInstanceStep" (
    "id" TEXT NOT NULL, "instanceId" TEXT NOT NULL, "stepCode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "startedAt" TIMESTAMP(3), "completedAt" TIMESTAMP(3), "blockingReason" TEXT,
    CONSTRAINT "WorkflowInstanceStep_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WorkflowInstanceStep_instanceId_stepCode_key" ON "WorkflowInstanceStep"("instanceId", "stepCode");
CREATE INDEX "WorkflowInstanceStep_instanceId_status_idx" ON "WorkflowInstanceStep"("instanceId", "status");
ALTER TABLE "WorkflowInstanceStep"
    ADD CONSTRAINT "WorkflowInstanceStep_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "WorkflowInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "SLAClock" (
    "id" TEXT NOT NULL, "claimId" TEXT NOT NULL, "workflowStepId" TEXT, "workflowInstanceStepId" TEXT,
    "label" TEXT, "startAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dueAt" TIMESTAMP(3) NOT NULL, "pausedAt" TIMESTAMP(3), "completedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'running',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SLAClock_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SLAClock_claimId_status_idx" ON "SLAClock"("claimId", "status");
CREATE INDEX "SLAClock_status_dueAt_idx" ON "SLAClock"("status", "dueAt");
ALTER TABLE "SLAClock"
    ADD CONSTRAINT "SLAClock_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "SLAClock_workflowStepId_fkey" FOREIGN KEY ("workflowStepId") REFERENCES "WorkflowStep"("id") ON DELETE SET NULL ON UPDATE CASCADE;
