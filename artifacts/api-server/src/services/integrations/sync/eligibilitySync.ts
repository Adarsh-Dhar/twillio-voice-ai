import { prisma } from "@workspace/db-prisma";
import { createAdapter } from "../integrationRegistry";
import { recordIntegrationEvent } from "./claimSync";
import { getIntegrationForClaim } from "./integrationForClaim";

/**
 * Eligibility sync: checks policy/claim eligibility through the adapter.
 * Returns an explicit supported/unsupported result either way.
 */
export async function syncEligibility(opts: {
  claimId: string;
  integrationId: string;
}): Promise<{ ok: boolean; supported?: boolean; eligible?: boolean; reason?: string }> {
  const resolved = await getIntegrationForClaim(opts.claimId, opts.integrationId);
  if (!resolved.ok) return { ok: false, reason: resolved.reason };
  const { claim, integration } = resolved;

  const adapter = createAdapter(integration.adapterKey, integration.insurerContactId ?? integration.id, {
    configuration: (integration.configuration as Record<string, unknown> | null) ?? null,
    credentialReference: integration.credentials[0]?.credentialReference ?? null,
  });
  if (!adapter?.checkEligibility || !adapter.capabilities.eligibility) {
    return { ok: false, supported: false, reason: "eligibility check not supported by this integration" };
  }

  try {
    const result = await adapter.checkEligibility({
      claimId: opts.claimId,
      policyNumber: claim.policy?.policyNumber ?? claim.policyNumber,
    });
    await recordIntegrationEvent(prisma, {
      integrationId: integration.id,
      claimId: opts.claimId,
      eventType: "eligibility_check",
      payload: result,
    });
    return { ok: true, supported: result.supported, eligible: result.eligible, reason: result.reason };
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }
}
