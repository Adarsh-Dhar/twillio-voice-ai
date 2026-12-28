import { prisma, Prisma } from "@workspace/db-prisma";

/**
 * Resolve an integration for use against a specific claim. Enforces that the
 * integration is enabled and actually belongs to the insurer associated with
 * the claim — a caller must not be able to drive a different insurer's
 * integration through their own claim. Loads the active credential reference
 * so adapters receive it (never the secret itself).
 */

type ClaimForIntegration = Prisma.ClaimGetPayload<{
  include: { policy: { select: { policyNumber: true; insurerDirectoryId: true; insurerContactId: true } } };
}>;

type IntegrationWithCredentials = Prisma.InsurerIntegrationGetPayload<{
  include: { credentials: true };
}>;

export type ClaimIntegrationResult =
  | { ok: true; claim: ClaimForIntegration; integration: IntegrationWithCredentials }
  | { ok: false; reason: string };

export async function getIntegrationForClaim(
  claimId: string,
  integrationId: string,
): Promise<ClaimIntegrationResult> {
  const claim = await prisma.claim.findUnique({
    where: { id: claimId },
    include: { policy: { select: { policyNumber: true, insurerDirectoryId: true, insurerContactId: true } } },
  });
  if (!claim) return { ok: false, reason: "claim not found" };

  const integration = await prisma.insurerIntegration.findUnique({
    where: { id: integrationId },
    include: {
      credentials: { where: { status: "active" }, take: 1, orderBy: { updatedAt: "desc" } },
    },
  });
  if (!integration) return { ok: false, reason: "integration not found" };
  if (integration.status === "disabled") return { ok: false, reason: "integration is disabled" };

  // The integration must target the claim's insurer — either through the
  // canonical insurer directory or the policyholder's insurer contact.
  const insurerDirectoryId = claim.policy?.insurerDirectoryId ?? null;
  const insurerContactId = claim.policy?.insurerContactId ?? claim.contactId;
  const matches =
    (insurerDirectoryId != null && integration.insurerDirectoryId === insurerDirectoryId) ||
    (insurerContactId != null && integration.insurerContactId === insurerContactId);
  if (!matches) {
    return { ok: false, reason: "integration does not belong to this claim's insurer" };
  }

  return { ok: true, claim, integration };
}
