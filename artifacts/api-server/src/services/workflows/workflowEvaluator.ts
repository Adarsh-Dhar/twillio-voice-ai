import { prisma, Prisma } from "@workspace/db-prisma";
import type { ClaimSnapshot } from "../readiness/readinessRules";

/**
 * Evaluates whether a workflow step's completionConditions are met against
 * current claim state. Conditions are simple declarative checks — the engine
 * decides, not the AI.
 */

export interface StepCondition {
  /** e.g. {"readinessStatus": "ready"} or {"noBlockers": true} */
  [key: string]: unknown;
}

export async function evaluateStepConditions(
  conditions: unknown,
  claimId: string,
  client?: Prisma.TransactionClient,
): Promise<{ satisfied: boolean; details: Record<string, unknown> }> {
  const db = (client ?? prisma) as typeof prisma;
  if (!conditions || typeof conditions !== "object") {
    return { satisfied: true, details: { reason: "no conditions" } };
  }
  const cond = conditions as StepCondition;
  const details: Record<string, unknown> = {};

  if ("readinessStatus" in cond) {
    const latest = await db.claimReadinessAssessment.findFirst({
      where: { claimId },
      orderBy: { assessmentVersion: "desc" },
      select: { readinessStatus: true },
    });
    details.readinessStatus = latest?.readinessStatus ?? null;
    if (latest?.readinessStatus !== cond.readinessStatus) {
      return { satisfied: false, details };
    }
  }

  if ("noBlockers" in cond && cond.noBlockers === true) {
    const latest = await db.claimReadinessAssessment.findFirst({
      where: { claimId },
      orderBy: { assessmentVersion: "desc" },
      select: { blockerCount: true },
    });
    details.blockerCount = latest?.blockerCount ?? null;
    if ((latest?.blockerCount ?? 1) > 0) return { satisfied: false, details };
  }

  if ("allEvidenceVerified" in cond && cond.allEvidenceVerified === true) {
    const outstanding = await db.claimEvidenceRequirement.count({
      where: { claimId, status: { in: ["missing", "requested", "uploaded", "rejected"] } },
    });
    details.outstandingEvidence = outstanding;
    if (outstanding > 0) return { satisfied: false, details };
  }

  return { satisfied: true, details };
}
