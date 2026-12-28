import { prisma } from "@workspace/db-prisma";
import { buildPolicyStructure } from "./policyStructureExtractor";
import { extractCoverageRules } from "./coverageRuleExtractor";
import { resolvePolicyDependencies } from "./policyDependencyResolver";
import { classifyPolicyDocument } from "./policyClassifier";
import { recordClaimEvent } from "../events/claimEvents";
import { logger } from "../../lib/logger";

export interface PolicyAnalysisResult {
  versionId: string;
  structure: unknown;
  rules: { created: number; verified: number; unverified: number };
  dependencies: number;
}

/**
 * Orchestrates the full policy analysis pipeline for a version:
 * structure outline -> classification -> coverage rules -> dependencies.
 * Deterministic where possible; Gemini only proposes candidate rules/clauses
 * and every extracted item is verified against page text before persisting.
 */
export async function analyzePolicyVersion(versionId: string): Promise<PolicyAnalysisResult | null> {
  const version = await prisma.policyVersion.findUnique({ where: { id: versionId } });
  if (!version) return null;

  const structure = await buildPolicyStructure(versionId);

  // Persist classification back onto the policy when detected.
  const classification = (structure as { classification?: { policyType: string | null; jurisdiction: string | null } } | null)?.classification;
  if (classification) {
    await prisma.insurancePolicy.update({
      where: { id: version.policyId },
      data: {
        ...(classification.policyType ? { policyType: classification.policyType } : {}),
        ...(classification.jurisdiction ? { jurisdiction: classification.jurisdiction } : {}),
      },
    }).catch(() => {});
  }

  const rules = await extractCoverageRules(versionId);
  const deps = await resolvePolicyDependencies(versionId);

  // Record on linked claims.
  const claims = await prisma.claim.findMany({ where: { policyId: version.policyId }, select: { id: true } });
  await Promise.all(claims.map((c) =>
    recordClaimEvent({
      claimId: c.id,
      type: "policy_updated",
      summary: `Policy v${version.versionNumber} analysed: ${rules.created} rules, ${deps.created} dependencies`,
      data: { source: "policy_analysis", versionId, rules, dependencies: deps.created },
    }).catch((err) => logger.warn({ err: (err as Error).message }, "policy event write failed")),
  ));

  return { versionId, structure, rules, dependencies: deps.created };
}

export { classifyPolicyDocument };
