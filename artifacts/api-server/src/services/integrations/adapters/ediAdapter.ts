import type { InsurerAdapter, AdapterCapabilities } from "../insurerAdapter";
import { ALL_CAPABILITIES_OFF, unsupported } from "../insurerAdapter";

/**
 * EDI adapter placeholder. Real EDI requires partner-specific envelopes,
 * trading-partner agreements and VAN connectivity — none of which can be
 * simulated honestly. Reports no capabilities until configured with a real
 * transport; methods return explicit unsupported results.
 */
export class EdiAdapter implements InsurerAdapter {
  readonly adapterKey = "edi";
  readonly integrationType = "edi" as const;
  readonly capabilities: AdapterCapabilities = { ...ALL_CAPABILITIES_OFF };
  constructor(readonly insurerId: string) {}
  checkEligibility() { return Promise.resolve(unsupported("EDI transport not configured")); }
  createPreAuthorization() { return Promise.resolve(unsupported("EDI transport not configured")); }
  submitClaim() { return Promise.resolve(unsupported("EDI transport not configured")); }
  uploadDocument() { return Promise.resolve(unsupported("EDI transport not configured")); }
  getClaimStatus() { return Promise.resolve(unsupported("EDI transport not configured")); }
  getSettlement() { return Promise.resolve(unsupported("EDI transport not configured")); }
}
