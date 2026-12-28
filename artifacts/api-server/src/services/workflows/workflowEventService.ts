import { prisma, Prisma } from "@workspace/db-prisma";
import {
  isWorkflowEventType,
  isWorkflowEventSource,
  type WorkflowEventSource,
  type WorkflowEventType,
} from "./workflowEventTypes";

/**
 * Durable workflow-event producer. Events are written to WorkflowEventOutbox
 * inside the SAME transaction as the business change that produced them, so
 * an event can never be lost or applied without its originating write.
 *
 * `client` must be a Prisma.TransactionClient when called inside
 * prisma.$transaction; the plain client is accepted for standalone use.
 */

type DbClient = Prisma.TransactionClient | typeof prisma;

export interface EnqueueWorkflowEventInput {
  claimId: string;
  type: WorkflowEventType | string;
  /** Derived by the backend — never trusted from a request body. */
  source: WorkflowEventSource;
  /** Deterministic dedupe key, e.g. `insurer.decision:${externalRef}`. */
  idempotencyKey: string;
  payload?: Record<string, unknown>;
}

export async function enqueueWorkflowEvent(
  client: DbClient,
  input: EnqueueWorkflowEventInput,
) {
  if (!isWorkflowEventType(input.type)) {
    throw new Error(`Unknown workflow event type: ${input.type}`);
  }
  if (!isWorkflowEventSource(input.source)) {
    throw new Error(`Unknown workflow event source: ${input.source}`);
  }
  if (!input.idempotencyKey || input.idempotencyKey.length > 500) {
    throw new Error("idempotencyKey is required (max 500 chars)");
  }

  const db = client as typeof prisma;
  try {
    return await db.workflowEventOutbox.create({
      data: {
        claimId: input.claimId,
        eventType: input.type,
        source: input.source,
        idempotencyKey: input.idempotencyKey,
        payload: (input.payload ?? undefined) as object | undefined,
      },
    });
  } catch (err) {
    // Idempotent: a duplicate key means this exact event was already queued.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return db.workflowEventOutbox.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
    }
    throw err;
  }
}

/** Convenience for non-transactional callers (still durable + idempotent). */
export function emitWorkflowEvent(input: EnqueueWorkflowEventInput) {
  return enqueueWorkflowEvent(prisma, input);
}
