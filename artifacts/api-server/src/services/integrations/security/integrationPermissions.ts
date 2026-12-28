import type { AdapterCapabilities } from "../insurerAdapter";

/**
 * Capability gate. The backend MUST check capabilities before invoking an
 * adapter method — an unsupported capability returns an explicit result,
 * never a simulated success.
 */

export type CapabilityName = keyof AdapterCapabilities;

export function hasCapability(caps: AdapterCapabilities, name: CapabilityName): boolean {
  return caps[name] === true;
}

/** Method name -> required capability, for the manager's dispatch guard. */
export const METHOD_CAPABILITY: Record<string, CapabilityName> = {
  checkEligibility: "eligibility",
  createPreAuthorization: "preAuthorization",
  submitClaim: "claimSubmission",
  uploadDocument: "documentUpload",
  getClaimStatus: "claimStatus",
  getSettlement: "settlementDetails",
};
