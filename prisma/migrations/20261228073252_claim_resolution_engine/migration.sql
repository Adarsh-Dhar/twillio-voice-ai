/*
  Warnings:

  - You are about to drop the column `followUpTaskId` on the `OpenLoop` table. All the data in the column will be lost.
  - You are about to drop the column `taskId` on the `OpenLoop` table. All the data in the column will be lost.
  - A unique constraint covering the columns `[ownerId,linkedAccountId]` on the table `Account` will be added. If there are existing duplicate values, this will fail.
  - Made the column `responseConcise` on table `Account` required. This step will fail if there are existing NULL values in that column.
  - Made the column `askClarifying` on table `Account` required. This step will fail if there are existing NULL values in that column.
  - Made the column `confirmBeforeAction` on table `Account` required. This step will fail if there are existing NULL values in that column.
  - Made the column `isPrivate` on table `ContactKnowledge` required. This step will fail if there are existing NULL values in that column.

*/
-- DropForeignKey
ALTER TABLE "Handoff" DROP CONSTRAINT "Handoff_callId_fkey";

-- DropForeignKey
ALTER TABLE "RuleDecision" DROP CONSTRAINT "RuleDecision_callId_fkey";

-- DropIndex
DROP INDEX "OpenLoop_followUpTaskId_idx";

-- AlterTable
ALTER TABLE "Account" ALTER COLUMN "responseConcise" SET NOT NULL,
ALTER COLUMN "askClarifying" SET NOT NULL,
ALTER COLUMN "confirmBeforeAction" SET NOT NULL;

-- AlterTable
ALTER TABLE "ApprovalRule" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "Call" ADD COLUMN     "claimPartyId" TEXT;

-- AlterTable
ALTER TABLE "Claim" ADD COLUMN     "policyId" TEXT;

-- AlterTable
ALTER TABLE "ContactFile" ADD COLUMN     "documentType" TEXT,
ADD COLUMN     "fileHash" TEXT,
ADD COLUMN     "pageCount" INTEGER,
ADD COLUMN     "policyId" TEXT,
ADD COLUMN     "processingStatus" TEXT NOT NULL DEFAULT 'uploaded';

-- AlterTable
ALTER TABLE "ContactKnowledge" ALTER COLUMN "isPrivate" SET NOT NULL;

-- AlterTable
ALTER TABLE "LiveQuery" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "OpenLoop" DROP COLUMN "followUpTaskId",
DROP COLUMN "taskId";

-- AlterTable
ALTER TABLE "PromptLesson" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- CreateTable
CREATE TABLE "InsurancePolicy" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "insurerContactId" TEXT NOT NULL,
    "policyNumber" TEXT,
    "policyType" TEXT,
    "policyholderName" TEXT,
    "effectiveFrom" TIMESTAMP(3),
    "effectiveTo" TIMESTAMP(3),
    "sumInsured" DECIMAL(14,2),
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "status" TEXT NOT NULL DEFAULT 'active',
    "coverageSummary" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InsurancePolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PolicyClause" (
    "id" TEXT NOT NULL,
    "policyId" TEXT NOT NULL,
    "sourceFileId" TEXT,
    "clauseNumber" TEXT,
    "title" TEXT,
    "clauseText" TEXT NOT NULL,
    "aiSummary" TEXT,
    "pageNumber" INTEGER,
    "sourceQuote" TEXT,
    "verificationStatus" TEXT NOT NULL DEFAULT 'unverified',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolicyClause_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentPage" (
    "id" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "pageNumber" INTEGER NOT NULL,
    "textContent" TEXT NOT NULL,
    "extractionMethod" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentPage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExtractedFact" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "factKey" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "normalizedValue" TEXT,
    "sourcePage" INTEGER,
    "sourceQuote" TEXT,
    "confidence" DOUBLE PRECISION,
    "verificationStatus" TEXT NOT NULL DEFAULT 'unverified',
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExtractedFact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClaimParty" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "organization" TEXT,
    "contactId" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "communicationAllowed" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClaimParty_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClaimAction" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'proposed',
    "responsiblePartyId" TEXT,
    "dueAt" TIMESTAMP(3),
    "nextReminderAt" TIMESTAMP(3),
    "requiresApproval" BOOLEAN NOT NULL DEFAULT true,
    "approvedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "completedAt" TIMESTAMP(3),
    "reminderEnabled" BOOLEAN NOT NULL DEFAULT true,
    "reminderCount" INTEGER NOT NULL DEFAULT 0,
    "sourceEventId" TEXT,
    "sourceCallId" TEXT,
    "sourceFileId" TEXT,
    "dedupeKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClaimAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClaimEvidenceRequirement" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'missing',
    "responsiblePartyId" TEXT,
    "sourceFileId" TEXT,
    "dueAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "verifiedBy" TEXT,
    "source" TEXT NOT NULL DEFAULT 'ai_proposed',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClaimEvidenceRequirement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClaimDispute" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "insurerReason" TEXT,
    "policyClauseId" TEXT,
    "sourceDocumentId" TEXT,
    "claimedAmount" DECIMAL(14,2),
    "offeredAmount" DECIMAL(14,2),
    "disputedAmount" DECIMAL(14,2),
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "deadlineAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClaimDispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SettlementLineItem" (
    "id" TEXT NOT NULL,
    "disputeId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(12,2),
    "claimedAmount" DECIMAL(14,2) NOT NULL,
    "approvedAmount" DECIMAL(14,2) NOT NULL,
    "deductionReason" TEXT,
    "sourceFileId" TEXT,
    "sourcePage" INTEGER,
    "verificationStatus" TEXT NOT NULL DEFAULT 'unverified',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SettlementLineItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AppealDraft" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "disputeId" TEXT,
    "version" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL DEFAULT 'user',
    "sourceReferences" JSONB,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppealDraft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClaimCopilotConversation" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "title" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClaimCopilotConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClaimCopilotMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "citations" JSONB,
    "toolName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClaimCopilotMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationOutbox" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "claimId" TEXT,
    "actionId" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotificationOutbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InsurancePolicy_ownerId_idx" ON "InsurancePolicy"("ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "InsurancePolicy_ownerId_insurerContactId_policyNumber_key" ON "InsurancePolicy"("ownerId", "insurerContactId", "policyNumber");

-- CreateIndex
CREATE INDEX "PolicyClause_policyId_idx" ON "PolicyClause"("policyId");

-- CreateIndex
CREATE INDEX "PolicyClause_sourceFileId_idx" ON "PolicyClause"("sourceFileId");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentPage_fileId_pageNumber_key" ON "DocumentPage"("fileId", "pageNumber");

-- CreateIndex
CREATE INDEX "ExtractedFact_claimId_factKey_idx" ON "ExtractedFact"("claimId", "factKey");

-- CreateIndex
CREATE INDEX "ExtractedFact_fileId_idx" ON "ExtractedFact"("fileId");

-- CreateIndex
CREATE INDEX "ClaimParty_claimId_role_idx" ON "ClaimParty"("claimId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimAction_dedupeKey_key" ON "ClaimAction"("dedupeKey");

-- CreateIndex
CREATE INDEX "ClaimAction_claimId_status_dueAt_idx" ON "ClaimAction"("claimId", "status", "dueAt");

-- CreateIndex
CREATE INDEX "ClaimAction_status_nextReminderAt_idx" ON "ClaimAction"("status", "nextReminderAt");

-- CreateIndex
CREATE INDEX "ClaimEvidenceRequirement_claimId_status_idx" ON "ClaimEvidenceRequirement"("claimId", "status");

-- CreateIndex
CREATE INDEX "ClaimDispute_claimId_status_idx" ON "ClaimDispute"("claimId", "status");

-- CreateIndex
CREATE INDEX "SettlementLineItem_disputeId_idx" ON "SettlementLineItem"("disputeId");

-- CreateIndex
CREATE INDEX "AppealDraft_claimId_idx" ON "AppealDraft"("claimId");

-- CreateIndex
CREATE INDEX "AppealDraft_disputeId_idx" ON "AppealDraft"("disputeId");

-- CreateIndex
CREATE INDEX "ClaimCopilotConversation_ownerId_claimId_idx" ON "ClaimCopilotConversation"("ownerId", "claimId");

-- CreateIndex
CREATE INDEX "ClaimCopilotMessage_conversationId_createdAt_idx" ON "ClaimCopilotMessage"("conversationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationOutbox_dedupeKey_key" ON "NotificationOutbox"("dedupeKey");

-- CreateIndex
CREATE INDEX "NotificationOutbox_status_availableAt_idx" ON "NotificationOutbox"("status", "availableAt");

-- CreateIndex
CREATE INDEX "NotificationOutbox_ownerId_idx" ON "NotificationOutbox"("ownerId");

-- CreateIndex
CREATE INDEX "Account_ownerId_isService_idx" ON "Account"("ownerId", "isService");

-- CreateIndex
CREATE INDEX "Account_ownerId_isService_createdAt_idx" ON "Account"("ownerId", "isService", "createdAt");

-- CreateIndex
CREATE INDEX "Account_linkedAccountId_idx" ON "Account"("linkedAccountId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Account_ownerId_linkedAccountId_key" ON "Account"("ownerId", "linkedAccountId");

-- CreateIndex
CREATE INDEX "Claim_policyId_idx" ON "Claim"("policyId");

-- CreateIndex
CREATE INDEX "ContactFile_policyId_idx" ON "ContactFile"("policyId");

-- AddForeignKey
ALTER TABLE "Call" ADD CONSTRAINT "Call_claimPartyId_fkey" FOREIGN KEY ("claimPartyId") REFERENCES "ClaimParty"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContactFile" ADD CONSTRAINT "ContactFile_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "InsurancePolicy"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "InsurancePolicy"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InsurancePolicy" ADD CONSTRAINT "InsurancePolicy_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InsurancePolicy" ADD CONSTRAINT "InsurancePolicy_insurerContactId_fkey" FOREIGN KEY ("insurerContactId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PolicyClause" ADD CONSTRAINT "PolicyClause_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "InsurancePolicy"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PolicyClause" ADD CONSTRAINT "PolicyClause_sourceFileId_fkey" FOREIGN KEY ("sourceFileId") REFERENCES "ContactFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentPage" ADD CONSTRAINT "DocumentPage_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "ContactFile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExtractedFact" ADD CONSTRAINT "ExtractedFact_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExtractedFact" ADD CONSTRAINT "ExtractedFact_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "ContactFile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimParty" ADD CONSTRAINT "ClaimParty_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimParty" ADD CONSTRAINT "ClaimParty_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimAction" ADD CONSTRAINT "ClaimAction_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimAction" ADD CONSTRAINT "ClaimAction_responsiblePartyId_fkey" FOREIGN KEY ("responsiblePartyId") REFERENCES "ClaimParty"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimAction" ADD CONSTRAINT "ClaimAction_sourceEventId_fkey" FOREIGN KEY ("sourceEventId") REFERENCES "ClaimEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimAction" ADD CONSTRAINT "ClaimAction_sourceCallId_fkey" FOREIGN KEY ("sourceCallId") REFERENCES "Call"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimAction" ADD CONSTRAINT "ClaimAction_sourceFileId_fkey" FOREIGN KEY ("sourceFileId") REFERENCES "ContactFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimEvidenceRequirement" ADD CONSTRAINT "ClaimEvidenceRequirement_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimEvidenceRequirement" ADD CONSTRAINT "ClaimEvidenceRequirement_responsiblePartyId_fkey" FOREIGN KEY ("responsiblePartyId") REFERENCES "ClaimParty"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimEvidenceRequirement" ADD CONSTRAINT "ClaimEvidenceRequirement_sourceFileId_fkey" FOREIGN KEY ("sourceFileId") REFERENCES "ContactFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimDispute" ADD CONSTRAINT "ClaimDispute_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimDispute" ADD CONSTRAINT "ClaimDispute_policyClauseId_fkey" FOREIGN KEY ("policyClauseId") REFERENCES "PolicyClause"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimDispute" ADD CONSTRAINT "ClaimDispute_sourceDocumentId_fkey" FOREIGN KEY ("sourceDocumentId") REFERENCES "ContactFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementLineItem" ADD CONSTRAINT "SettlementLineItem_disputeId_fkey" FOREIGN KEY ("disputeId") REFERENCES "ClaimDispute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementLineItem" ADD CONSTRAINT "SettlementLineItem_sourceFileId_fkey" FOREIGN KEY ("sourceFileId") REFERENCES "ContactFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppealDraft" ADD CONSTRAINT "AppealDraft_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AppealDraft" ADD CONSTRAINT "AppealDraft_disputeId_fkey" FOREIGN KEY ("disputeId") REFERENCES "ClaimDispute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimCopilotConversation" ADD CONSTRAINT "ClaimCopilotConversation_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimCopilotConversation" ADD CONSTRAINT "ClaimCopilotConversation_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimCopilotMessage" ADD CONSTRAINT "ClaimCopilotMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "ClaimCopilotConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationOutbox" ADD CONSTRAINT "NotificationOutbox_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationOutbox" ADD CONSTRAINT "NotificationOutbox_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationOutbox" ADD CONSTRAINT "NotificationOutbox_actionId_fkey" FOREIGN KEY ("actionId") REFERENCES "ClaimAction"("id") ON DELETE SET NULL ON UPDATE CASCADE;
