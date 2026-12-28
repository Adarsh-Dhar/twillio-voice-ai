/**
 * Common insurer adapter contract. Each adapter implements ONLY the
 * operations it genuinely supports; the manager checks `capabilities`
 * before calling and returns an explicit unsupported result otherwise.
 */

export interface AdapterCapabilities {
  eligibility: boolean;
  preAuthorization: boolean;
  claimSubmission: boolean;
  documentUpload: boolean;
  claimStatus: boolean;
  supplementaryDocuments: boolean;
  settlementDetails: boolean;
}

export interface EligibilityRequest {
  claimId: string;
  policyNumber?: string | null;
  insurerReference?: string | null;
}
export interface EligibilityResponse {
  supported: boolean;
  eligible?: boolean;
  reason?: string;
  raw?: unknown;
}

export interface PreAuthorizationRequest {
  claimId: string;
  policyNumber?: string | null;
  treatmentDetails?: string | null;
}
export interface PreAuthorizationResponse {
  supported: boolean;
  reference?: string | null;
  status?: string;
  reason?: string;
}

export interface ClaimSubmissionRequest {
  claimId: string;
  documents?: { fileId: string; filename: string }[];
}
export interface ClaimSubmissionResponse {
  supported: boolean;
  externalClaimId?: string | null;
  status?: string;
  reason?: string;
}

export interface DocumentSubmissionRequest {
  claimId: string;
  externalClaimId?: string | null;
  document: {
    fileId: string;
    filename: string;
    mimeType: string;
    size?: number;
    sha256?: string;
    documentType?: string | null;
    /**
     * Actual document bytes, supplied by the backend after ownership and
     * claim-scope verification. Adapters that support direct transfer
     * (e.g. multipart) use this; it is never populated from client input.
     */
    content?: Buffer;
    /**
     * An approved secure-transfer reference the partner can dereference.
     * Callers must never pass arbitrary external URLs.
     */
    secureReference?: string | null;
  };
  documentType?: string | null;
  /** Retry-safe idempotency key where the partner API supports one. */
  idempotencyKey?: string;
}
export interface DocumentSubmissionResponse {
  supported: boolean;
  reference?: string | null;
  reason?: string;
}

export interface ExternalClaimStatus {
  supported: boolean;
  externalClaimId?: string | null;
  status?: string | null;
  rawStatus?: string | null;
  settlementAmount?: string | null;
  reason?: string;
}

export interface SettlementResponse {
  supported: boolean;
  settlementAmount?: string | null;
  currency?: string | null;
  paidAt?: string | null;
  reason?: string;
}

export interface InsurerAdapter {
  insurerId: string;
  adapterKey: string;
  integrationType: "manual" | "voice" | "api" | "edi" | "sftp";
  capabilities: AdapterCapabilities;

  checkEligibility?(input: EligibilityRequest): Promise<EligibilityResponse>;
  createPreAuthorization?(input: PreAuthorizationRequest): Promise<PreAuthorizationResponse>;
  submitClaim?(input: ClaimSubmissionRequest): Promise<ClaimSubmissionResponse>;
  uploadDocument?(input: DocumentSubmissionRequest): Promise<DocumentSubmissionResponse>;
  getClaimStatus?(externalClaimId: string): Promise<ExternalClaimStatus>;
  getSettlement?(externalClaimId: string): Promise<SettlementResponse>;
}

export const ALL_CAPABILITIES_OFF: AdapterCapabilities = {
  eligibility: false,
  preAuthorization: false,
  claimSubmission: false,
  documentUpload: false,
  claimStatus: false,
  supplementaryDocuments: false,
  settlementDetails: false,
};

export function unsupported<T extends { supported: boolean; reason?: string }>(reason: string): T {
  return { supported: false, reason } as T;
}
