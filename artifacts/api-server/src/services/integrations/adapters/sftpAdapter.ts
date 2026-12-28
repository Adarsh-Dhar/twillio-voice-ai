import type { InsurerAdapter, AdapterCapabilities } from "../insurerAdapter";
import { ALL_CAPABILITIES_OFF, unsupported } from "../insurerAdapter";

/**
 * SFTP adapter placeholder. File-drop integrations require provisioned
 * credentials and partner-defined file layouts — reported as unsupported
 * until a real transport is configured.
 */
export class SftpAdapter implements InsurerAdapter {
  readonly adapterKey = "sftp";
  readonly integrationType = "sftp" as const;
  readonly capabilities: AdapterCapabilities = { ...ALL_CAPABILITIES_OFF };
  constructor(readonly insurerId: string) {}
  checkEligibility() { return Promise.resolve(unsupported("SFTP transport not configured")); }
  createPreAuthorization() { return Promise.resolve(unsupported("SFTP transport not configured")); }
  submitClaim() { return Promise.resolve(unsupported("SFTP transport not configured")); }
  uploadDocument() { return Promise.resolve(unsupported("SFTP transport not configured")); }
  getClaimStatus() { return Promise.resolve(unsupported("SFTP transport not configured")); }
  getSettlement() { return Promise.resolve(unsupported("SFTP transport not configured")); }
}
