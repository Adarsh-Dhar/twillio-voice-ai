import { prisma } from "@workspace/db-prisma";

/** Builds a compact, claim-scoped context for the Copilot. Ownership is verified first. */
export async function buildClaimContext(ownerId: string, claimId: string) {
  const claim = await prisma.claim.findFirst({
    where: { id: claimId, ownerId },
    include: {
      contact: { select: { name: true, business: true } },
      policy: {
        select: {
          id: true, policyNumber: true, policyType: true, status: true,
          effectiveFrom: true, effectiveTo: true, sumInsured: true, currency: true,
          clauses: { select: { id: true, title: true, aiSummary: true, clauseText: true, pageNumber: true, verificationStatus: true, sourceFileId: true, sourceQuote: true }, take: 40 },
        },
      },
      parties: { select: { id: true, role: true, name: true, organization: true, phone: true, email: true, communicationAllowed: true } },
      actions: {
        where: { status: { in: ["proposed", "active", "blocked"] } },
        orderBy: [{ dueAt: "asc" }],
        take: 30,
        select: { id: true, title: true, category: true, status: true, dueAt: true, responsiblePartyId: true },
      },
      evidenceRequirements: {
        orderBy: { createdAt: "desc" },
        take: 40,
        select: { id: true, code: true, title: true, status: true, dueAt: true, responsiblePartyId: true, sourceFileId: true },
      },
      extractedFacts: {
        orderBy: { createdAt: "desc" },
        take: 60,
        select: { id: true, factKey: true, value: true, sourcePage: true, verificationStatus: true, fileId: true },
      },
      disputes: {
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, type: true, status: true, insurerReason: true, claimedAmount: true, offeredAmount: true, disputedAmount: true, deadlineAt: true },
      },
      events: { orderBy: { createdAt: "desc" }, take: 15, select: { id: true, type: true, summary: true, createdAt: true } },
      files: { select: { id: true, filename: true, documentType: true, processingStatus: true, pageCount: true }, orderBy: { createdAt: "desc" }, take: 30 },
      calls: { orderBy: { createdAt: "desc" }, take: 5, select: { id: true, status: true, createdAt: true, outcome: true, outcomeSummary: true } },
    },
  });
  if (!claim) return null;

  // Keep prompts bounded: truncate long text fields.
  const clip = (s: unknown, n = 400) => (typeof s === "string" ? s.slice(0, n) : s);
  return {
    claim: {
      id: claim.id,
      claimNumber: claim.claimNumber,
      status: claim.status,
      claimType: claim.claimType,
      claimAmount: claim.claimAmount,
      settlementAmount: claim.settlementAmount,
      nextAction: claim.nextAction,
      policyNumber: claim.policyNumber,
      policyholder: claim.policyholder,
      explanation: clip(claim.explanation),
      insurer: claim.contact.business ?? claim.contact.name,
      createdAt: claim.createdAt,
    },
    policy: claim.policy
      ? {
          id: claim.policy.id,
          policyNumber: claim.policy.policyNumber,
          policyType: claim.policy.policyType,
          status: claim.policy.status,
          effectiveFrom: claim.policy.effectiveFrom,
          effectiveTo: claim.policy.effectiveTo,
          sumInsured: claim.policy.sumInsured?.toString() ?? null,
          currency: claim.policy.currency,
          clauses: claim.policy.clauses.map((c) => ({
            id: c.id, title: c.title, summary: clip(c.aiSummary, 300), page: c.pageNumber,
            fileId: c.sourceFileId, quote: clip(c.sourceQuote, 300),
            verified: c.verificationStatus === "verified" || c.verificationStatus === "ocr_matched",
          })),
        }
      : null,
    parties: claim.parties,
    actions: claim.actions,
    evidence: claim.evidenceRequirements,
    facts: claim.extractedFacts.map((f) => ({
      id: f.id, key: f.factKey, value: clip(f.value, 200), page: f.sourcePage, verified: f.verificationStatus === "verified", fileId: f.fileId,
    })),
    disputes: claim.disputes,
    events: claim.events,
    documents: claim.files,
    calls: claim.calls,
  };
}

export type ClaimContext = NonNullable<Awaited<ReturnType<typeof buildClaimContext>>>;
