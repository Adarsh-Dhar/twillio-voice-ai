import { prisma } from "@workspace/db-prisma";
import type { AdapterCapabilities } from "./insurerAdapter";
import { ALL_CAPABILITIES_OFF } from "./insurerAdapter";
import { createAdapter, adapterKeys } from "./integrationRegistry";
import { validateCredentialReference } from "./security/integrationCredentials";

/** CRUD + capability resolution for insurer integrations. */

export interface IntegrationInput {
  insurerDirectoryId?: string | null;
  insurerContactId?: string | null;
  integrationType: string;
  adapterKey: string;
  environment?: string;
  capabilities?: Partial<AdapterCapabilities>;
  configuration?: Record<string, unknown> | null;
  credentialReference?: string | null;
  credentialType?: string;
}

const TYPES = ["manual", "voice", "api", "edi", "sftp"];
const ENVIRONMENTS = ["sandbox", "production"];

export function supportedAdapterKeys() {
  return adapterKeys();
}

export async function createIntegration(input: IntegrationInput) {
  if (!TYPES.includes(input.integrationType)) {
    throw new Error(`integrationType must be one of ${TYPES.join(", ")}`);
  }
  if (!adapterKeys().includes(input.adapterKey)) {
    throw new Error(`adapterKey must be one of ${adapterKeys().join(", ")}`);
  }
  if (input.credentialReference) {
    const err = validateCredentialReference(input.credentialReference);
    if (err) throw new Error(err);
  }
  const capabilities = { ...ALL_CAPABILITIES_OFF, ...(input.capabilities ?? {}) };

  return prisma.insurerIntegration.create({
    data: {
      insurerDirectoryId: input.insurerDirectoryId ?? null,
      insurerContactId: input.insurerContactId ?? null,
      integrationType: input.integrationType,
      adapterKey: input.adapterKey,
      environment: ENVIRONMENTS.includes(input.environment ?? "") ? input.environment! : "sandbox",
      status: input.environment === "production" ? "configured" : "sandbox",
      capabilities: capabilities as object,
      configuration: (input.configuration ?? undefined) as object | undefined,
      credentials: input.credentialReference
        ? {
            create: {
              credentialReference: input.credentialReference,
              credentialType: input.credentialType ?? "api_key",
            },
          }
        : undefined,
    },
    include: { credentials: { select: { id: true, credentialType: true, status: true, expiresAt: true } } },
  });
}

export async function listIntegrations() {
  return prisma.insurerIntegration.findMany({
    orderBy: { updatedAt: "desc" },
    include: {
      insurerDirectory: { select: { id: true, legalName: true, displayName: true } },
      credentials: { select: { id: true, credentialType: true, status: true, expiresAt: true, lastRotatedAt: true } },
      _count: { select: { externalClaims: true, events: true } },
    },
  });
}

export async function getIntegration(id: string) {
  return prisma.insurerIntegration.findUnique({
    where: { id },
    include: {
      insurerDirectory: { select: { id: true, legalName: true, displayName: true } },
      credentials: true,
      externalClaims: { include: { claim: { select: { id: true, claimNumber: true, status: true } } } },
    },
  });
}

export async function updateIntegrationStatus(id: string, status: string) {
  if (!["configured", "sandbox", "active", "disabled", "error"].includes(status)) {
    throw new Error("invalid status");
  }
  return prisma.insurerIntegration.update({ where: { id }, data: { status } });
}

/**
 * Capability matrix for a claim: integrations matching the claim's insurer
 * (directory link or insurer contact) plus the always-available manual
 * fallback. Unsupported insurers degrade to manual/voice — never fake APIs.
 */
export async function getClaimCapabilities(claimId: string) {
  const claim = await prisma.claim.findUnique({
    where: { id: claimId },
    include: {
      policy: { select: { insurerDirectoryId: true, insurerContactId: true } },
    },
  });
  if (!claim) return null;

  const insurerContactId = claim.policy?.insurerContactId ?? claim.contactId;
  const insurerDirectoryId = claim.policy?.insurerDirectoryId ?? null;

  const integrations = await prisma.insurerIntegration.findMany({
    where: {
      status: { not: "disabled" },
      OR: [
        ...(insurerDirectoryId ? [{ insurerDirectoryId }] : []),
        { insurerContactId },
      ],
    },
    include: { insurerDirectory: { select: { displayName: true, legalName: true } } },
  });

  // Manual fallback is always available.
  const manual = createAdapter("manual", insurerContactId);

  const rows = integrations.map((i) => {
    const adapter = createAdapter(i.adapterKey, i.insurerContactId ?? i.id, {
      configuration: (i.configuration as Record<string, unknown> | null) ?? null,
      credentialReference: null,
    });
    return {
      integrationId: i.id,
      adapterKey: i.adapterKey,
      integrationType: i.integrationType,
      status: i.status,
      environment: i.environment,
      insurerName: i.insurerDirectory?.displayName ?? i.insurerDirectory?.legalName ?? null,
      capabilities: adapter?.capabilities ?? (i.capabilities as unknown as AdapterCapabilities),
    };
  });

  return {
    claimId,
    insurerContactId,
    insurerDirectoryId,
    integrations: rows,
    fallback: manual
      ? { adapterKey: "manual", capabilities: manual.capabilities, note: "Manual workflow fallback always available" }
      : null,
  };
}
