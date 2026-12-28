/** Map internal claim fields to an insurer-facing submission payload. */

export interface ClaimSubmissionPayload {
  claimNumber: string | null;
  policyNumber: string | null;
  claimType: string | null;
  claimAmount: string | null;
  currency: string;
  documentFileIds: string[];
}

export function mapClaimForSubmission(claim: {
  claimNumber: string | null;
  policyNumber: string | null;
  claimType: string | null;
  claimAmount: string | null;
  policy?: { currency?: string | null } | null;
}, documentFileIds: string[]): ClaimSubmissionPayload {
  return {
    claimNumber: claim.claimNumber,
    policyNumber: claim.policyNumber,
    claimType: claim.claimType,
    claimAmount: claim.claimAmount,
    currency: claim.policy?.currency ?? "INR",
    documentFileIds,
  };
}

export function mapDocumentForSubmission(file: {
  id: string; filename: string; mimeType: string; documentType: string | null;
  size?: number; sha256?: string; secureReference?: string | null;
}) {
  return {
    fileId: file.id,
    filename: file.filename,
    mimeType: file.mimeType,
    documentType: file.documentType,
    size: file.size,
    sha256: file.sha256,
    secureReference: file.secureReference ?? null,
  };
}
