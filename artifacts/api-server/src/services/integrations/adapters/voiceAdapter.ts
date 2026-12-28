import type { InsurerAdapter, AdapterCapabilities } from "../insurerAdapter";
import { ALL_CAPABILITIES_OFF, unsupported } from "../insurerAdapter";

/**
 * Voice adapter: insurer reachable only by phone (Twilio). Voice calls are
 * asynchronous and require explicit authorization — the adapter can prepare
 * a call but never places one by itself.
 */
export class VoiceAdapter implements InsurerAdapter {
  readonly adapterKey = "voice";
  readonly integrationType = "voice" as const;
  readonly capabilities: AdapterCapabilities = {
    ...ALL_CAPABILITIES_OFF,
    // Status can be obtained via an authorized outbound call — prepared, not automatic.
    claimStatus: true,
  };

  constructor(readonly insurerId: string) {}

  async getClaimStatus() {
    return unsupported("Voice status checks require an authorized outbound call — use prepare_insurer_call / the calls API");
  }

  checkEligibility() { return Promise.resolve(unsupported("Voice adapter cannot check eligibility automatically")); }
  createPreAuthorization() { return Promise.resolve(unsupported("Voice adapter cannot create pre-authorizations")); }
  submitClaim() { return Promise.resolve(unsupported("Voice adapter cannot submit claims")); }
  uploadDocument() { return Promise.resolve(unsupported("Voice adapter cannot upload documents")); }
  getSettlement() { return Promise.resolve(unsupported("Voice adapter cannot fetch settlement details")); }
}
