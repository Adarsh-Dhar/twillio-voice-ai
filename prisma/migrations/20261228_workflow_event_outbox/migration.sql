-- CreateTable
CREATE TABLE "WorkflowEventOutbox" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payload" JSONB,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowEventOutbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowEventOutbox_idempotencyKey_key" ON "WorkflowEventOutbox"("idempotencyKey");

-- CreateIndex
CREATE INDEX "WorkflowEventOutbox_status_availableAt_idx" ON "WorkflowEventOutbox"("status", "availableAt");

-- CreateIndex
CREATE INDEX "WorkflowEventOutbox_claimId_createdAt_idx" ON "WorkflowEventOutbox"("claimId", "createdAt");

-- AddForeignKey
ALTER TABLE "WorkflowEventOutbox" ADD CONSTRAINT "WorkflowEventOutbox_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE;
