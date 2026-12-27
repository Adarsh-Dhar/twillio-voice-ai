/**
 * Server entry point
 */

import 'dotenv/config';
import app from "./app";
import { logger } from "./lib/logger";
import { requireTestModeOrExit } from "./lib/testMode";
import { sweepStaleConversations } from "./services/taskExtraction";
import { attachVoiceStreams } from "./services/voice";
import { startCallScheduler } from "./services/callScheduler";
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

  // On every boot, pick up any conversations that missed extraction due to
  // a restart killing their in-flight debounce timers.
  void sweepStaleConversations();

  // Start the call-due scheduler — watches scheduled follow-up calls
  // (e.g. claim call-backs) and notifies connected browser tabs when it's
  // time to call a contact.
  startCallScheduler();
}) as Server;

attachVoiceStreams(server);
