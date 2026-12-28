import type { InsurerAdapter, AdapterCapabilities } from "../insurerAdapter";
import { ALL_CAPABILITIES_OFF, unsupported } from "../insurerAdapter";
import { prisma } from "@workspace/db-prisma";

/**
 * Manual adapter: the insurer has no API. "Integration" means ClaimMate
 * prepares the submission package and tracks it through existing claim
 * workflows — nothing is sent automatically.
 */
export class ManualAdapter implements InsurerAdapter {
  readonly adapterKey = "manual";
  readonly integrationType = "manual" as const;
  readonly capabilities: AdapterCapabilities = {
    ...ALL_CAPABILITIES_OFF,
    // Manual flow supports claim submission as a prepared package + status
    // tracked internally; eligibility/pre-auth remain human steps.
    claimSubmission: true,
    claimStatus: true,
    supplementaryDocuments: true,
  };

  constructor(readonly insurerId: string) {}

  async submitClaim(input: { claimId: string }): Promise<{ supported: boolean; status?: string; reason?: string }> {
    // Records an action proposing manual submission — never auto-submits.
    const { proposeClaimAction } = await import("../../actions/actionService");
    const { action } = await proposeClaimAction({
      claimId: input.claimId,
      title: "Submit claim documents to insurer (manual)",
      description: "Manual adapter: prepare the submission package and send via the insurer's documented channel.",
      category: "insurer_follow_up",
      requiresApproval: true,
      sourceType: "system",
    });
    return { supported: true, status: "proposed", reason: `Action ${action.id} created for approval` };
  }

  async getClaimStatus(externalClaimId: string) {
    // Manual adapter tracks status internally — externalClaimId is a claim id.
    const claim = await prisma.claim.findUnique({
      where: { id: externalClaimId },
      select: { id: true, status: true, settlementAmount: true, claimNumber: true },
    });
    if (!claim) return unsupported<import("../insurerAdapter").ExternalClaimStatus>("claim not found");
    return {
      supported: true,
      externalClaimId: claim.id,
      status: claim.status,
      rawStatus: claim.status,
      settlementAmount: claim.settlementAmount,
    };
  }

  uploadDocument() { return Promise.resolve(unsupported("Manual adapter does not upload documents automatically")); }
  checkEligibility() { return Promise.resolve(unsupported("Manual adapter cannot check eligibility automatically")); }
  createPreAuthorization() { return Promise.resolve(unsupported("Manual adapter cannot create pre-authorizations")); }
  getSettlement() { return Promise.resolve(unsupported("Manual adapter does not fetch settlement details")); }
}
