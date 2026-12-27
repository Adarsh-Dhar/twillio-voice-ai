ALTER TABLE "Call" ADD COLUMN "providerSid" TEXT;
CREATE TABLE "Claim" ("id" TEXT PRIMARY KEY, "ownerId" TEXT NOT NULL, "contactId" TEXT NOT NULL REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE, "claimNumber" TEXT, "policyNumber" TEXT, "policyholder" TEXT, "claimType" TEXT, "status" TEXT NOT NULL DEFAULT 'open', "claimAmount" TEXT, "settlementAmount" TEXT, "nextAction" TEXT, "nextActionDate" TEXT, "analysis" JSONB, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL);
CREATE UNIQUE INDEX "Claim_contactId_key" ON "Claim"("contactId");
CREATE TABLE "ClaimEvent" ("id" TEXT PRIMARY KEY, "claimId" TEXT NOT NULL REFERENCES "Claim"("id") ON DELETE CASCADE ON UPDATE CASCADE, "callId" TEXT, "providerSid" TEXT, "type" TEXT NOT NULL, "summary" TEXT NOT NULL, "data" JSONB, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE UNIQUE INDEX "ClaimEvent_callId_key" ON "ClaimEvent"("callId");
CREATE UNIQUE INDEX "ClaimEvent_providerSid_key" ON "ClaimEvent"("providerSid");
