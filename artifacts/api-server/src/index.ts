/**
 * Server entry point
 */

import 'dotenv/config';
import app from "./app";
import { logger } from "./lib/logger";
import { requireTestModeOrExit } from "./lib/testMode";
import { attachVoiceStreams } from "./services/voice";
import { startClaimReminderWorker, stopClaimReminderWorker } from "./services/actions/claimReminderWorker";
import { startOutboxWorker, stopOutboxWorker } from "./services/notifications/outboxWorker";
import { startWorkflowEventWorker, stopWorkflowEventWorker } from "./services/workflows/workflowEventWorker";
import { startSLAWorker, stopSLAWorker } from "./services/workflows/slaWorker";
import { startCoordinationWorker, stopCoordinationWorker } from "./services/coordination/coordinationWorker";
import type { Server } from "http";

// ---------------------------------------------------------------------------
// Validate required env vars
// ---------------------------------------------------------------------------

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error("PORT environment variable is required but was not provided.");
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL environment variable is required but was not provided."
  );
}

// Validate JWT_SECRET at startup (required in all environments)
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error('JWT_SECRET environment variable is required');
}

// ---------------------------------------------------------------------------
// Test mode boot guard
// ---------------------------------------------------------------------------

requireTestModeOrExit();

// ---------------------------------------------------------------------------
// Start listening
// ---------------------------------------------------------------------------

const server = app.listen(port, () => {
  logger.info({ port }, "Server listening");
}) as Server;

attachVoiceStreams(server);

// Claim resolution engine workers: reminders enqueue notifications; the outbox delivers them.
startClaimReminderWorker();
startOutboxWorker();
startWorkflowEventWorker();
startSLAWorker();
startCoordinationWorker();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopClaimReminderWorker();
    stopOutboxWorker();
    stopWorkflowEventWorker();
    stopSLAWorker();
    stopCoordinationWorker();
    server.close(() => process.exit(0));
  });
}
