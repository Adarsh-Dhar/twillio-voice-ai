-- AlterTable
ALTER TABLE "Claim" ADD COLUMN     "autoCoordinationApprovedAt" TIMESTAMP(3),
ADD COLUMN     "autoCoordinationApprovedBy" TEXT;
