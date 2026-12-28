-- DropForeignKey
ALTER TABLE "Task" DROP CONSTRAINT "Task_contactId_fkey";

-- DropForeignKey
ALTER TABLE "Task" DROP CONSTRAINT "Task_conversationId_fkey";

-- DropForeignKey
ALTER TABLE "TaskSourceMessage" DROP CONSTRAINT "TaskSourceMessage_messageId_fkey";

-- DropForeignKey
ALTER TABLE "TaskSourceMessage" DROP CONSTRAINT "TaskSourceMessage_taskId_fkey";

-- DropForeignKey
ALTER TABLE "Call" DROP CONSTRAINT "Call_taskId_fkey";

-- DropForeignKey
ALTER TABLE "OutboundMessage" DROP CONSTRAINT "OutboundMessage_ownerId_fkey";

-- DropIndex
DROP INDEX "Call_taskId_idx";

-- AlterTable
ALTER TABLE "Account" DROP COLUMN "allowFallbackMessage",
DROP COLUMN "declineMaxRetries",
DROP COLUMN "declineRetryDelayMin",
DROP COLUMN "emailFallback";

-- AlterTable
ALTER TABLE "Call" DROP COLUMN "taskId";

-- DropTable
DROP TABLE "Task";

-- DropTable
DROP TABLE "TaskSourceMessage";

-- DropTable
DROP TABLE "OutboundMessage";

