-- AlterTable
ALTER TABLE "ClaimDispute" ADD COLUMN     "deadlineConfirmedAt" TIMESTAMP(3),
ADD COLUMN     "deadlineConfirmedBy" TEXT,
ADD COLUMN     "deadlineSourcePage" INTEGER,
ADD COLUMN     "deadlineSourceQuote" TEXT,
ADD COLUMN     "deadlineVerificationStatus" TEXT NOT NULL DEFAULT 'unverified';

-- AlterTable
ALTER TABLE "ClaimParty" ADD COLUMN     "emailAllowed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "smsAllowed" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ClaimCopilotPendingAction" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "arguments" JSONB NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "idempotencyKey" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "approvedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "result" JSONB,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClaimCopilotPendingAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentRequestDelivery" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "partyId" TEXT,
    "channel" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "recipientMasked" TEXT,
    "providerMessageId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentRequestDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClaimAutoCallAttempt" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "actionId" TEXT,
    "partyId" TEXT,
    "source" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'requested',
    "providerSid" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClaimAutoCallAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClaimCopilotPendingAction_idempotencyKey_key" ON "ClaimCopilotPendingAction"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ClaimCopilotPendingAction_ownerId_status_expiresAt_idx" ON "ClaimCopilotPendingAction"("ownerId", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "ClaimCopilotPendingAction_claimId_status_idx" ON "ClaimCopilotPendingAction"("claimId", "status");

-- CreateIndex
CREATE INDEX "ClaimCopilotPendingAction_conversationId_status_idx" ON "ClaimCopilotPendingAction"("conversationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentRequestDelivery_idempotencyKey_key" ON "DocumentRequestDelivery"("idempotencyKey");

-- CreateIndex
CREATE INDEX "DocumentRequestDelivery_claimId_status_idx" ON "DocumentRequestDelivery"("claimId", "status");

-- CreateIndex
CREATE INDEX "DocumentRequestDelivery_requestId_idx" ON "DocumentRequestDelivery"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimAutoCallAttempt_idempotencyKey_key" ON "ClaimAutoCallAttempt"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ClaimAutoCallAttempt_providerSid_key" ON "ClaimAutoCallAttempt"("providerSid");

-- CreateIndex
CREATE INDEX "ClaimAutoCallAttempt_claimId_status_createdAt_idx" ON "ClaimAutoCallAttempt"("claimId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ClaimAutoCallAttempt_actionId_createdAt_idx" ON "ClaimAutoCallAttempt"("actionId", "createdAt");

-- AddForeignKey
ALTER TABLE "ClaimCopilotPendingAction" ADD CONSTRAINT "ClaimCopilotPendingAction_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimCopilotPendingAction" ADD CONSTRAINT "ClaimCopilotPendingAction_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimCopilotPendingAction" ADD CONSTRAINT "ClaimCopilotPendingAction_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "ClaimCopilotConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentRequestDelivery" ADD CONSTRAINT "DocumentRequestDelivery_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "DocumentRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentRequestDelivery" ADD CONSTRAINT "DocumentRequestDelivery_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentRequestDelivery" ADD CONSTRAINT "DocumentRequestDelivery_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "ClaimParty"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClaimAutoCallAttempt" ADD CONSTRAINT "ClaimAutoCallAttempt_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;
