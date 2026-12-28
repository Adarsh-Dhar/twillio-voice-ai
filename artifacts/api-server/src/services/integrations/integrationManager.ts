import { prisma, Prisma } from "@workspace/db-prisma";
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

const CAPABILITY_KEYS = [
  "eligibility", "preAuthorization", "claimSubmission", "documentUpload",
  "claimStatus", "supplementaryDocuments", "settlementDetails",
] as const;

/** Configuration keys that could smuggle secrets — never accepted via PATCH.
 *  Matches secret-like key NAMES (apiKey, client_secret, access_token…), not
 *  innocent endpoints like tokenUrl. */
const FORBIDDEN_CONFIG_KEYS = /secret|password|passwd|credential|private[-_]?key|authorization|api[-_]?key|apikey|(^|_)token($|_)|access[-_]?token|refresh[-_]?token/i;

function assertNoSecretKeys(value: unknown, path: string) {
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoSecretKeys(v, `${path}[${i}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_CONFIG_KEYS.test(k)) {
        throw new Error(`configuration key "${path ? `${path}.` : ""}${k}" is not allowed — secrets belong in credential references`);
      }
      assertNoSecretKeys(v, path ? `${path}.${k}` : k);
    }
  }
}

function sanitizeConfiguration(input: unknown): Record<string, unknown> | null {
  if (input === null || input === undefined) return null;
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new Error("configuration must be a JSON object");
  }
  const json = JSON.stringify(input);
  if (json.length > 20_000) throw new Error("configuration too large");
  assertNoSecretKeys(input, "");
  return input as Record<string, unknown>;
}

/**
 * Update an integration's non-secret configuration: adapter, type,
 * environment, capabilities, insurer association and plain configuration.
 * Credential references are NEVER changeable here — rotation is a separate
 * protected operation.
 */
export async function updateIntegrationConfiguration(
  id: string,
  input: {
    insurerDirectoryId?: string | null;
    integrationType?: string;
    adapterKey?: string;
    environment?: string;
    capabilities?: Record<string, unknown> | null;
    configuration?: Record<string, unknown> | null;
  },
) {
  const existing = await prisma.insurerIntegration.findUnique({ where: { id } });
  if (!existing) throw new Error("Integration not found");

  const data: Prisma.InsurerIntegrationUpdateInput = {};

  if (input.insurerDirectoryId !== undefined) {
    if (input.insurerDirectoryId === null) {
      data.insurerDirectory = { disconnect: true };
    } else {
      const dir = await prisma.insurerDirectory.findUnique({
        where: { id: input.insurerDirectoryId },
        select: { id: true },
      });
      if (!dir) throw new Error("insurerDirectoryId not found");
      data.insurerDirectory = { connect: { id: dir.id } };
    }
  }
  if (input.integrationType !== undefined) {
    if (!TYPES.includes(input.integrationType)) {
      throw new Error(`integrationType must be one of ${TYPES.join(", ")}`);
    }
    data.integrationType = input.integrationType;
  }
  if (input.adapterKey !== undefined) {
    if (!adapterKeys().includes(input.adapterKey)) {
      throw new Error(`adapterKey must be one of ${adapterKeys().join(", ")}`);
    }
    data.adapterKey = input.adapterKey;
  }
  if (input.environment !== undefined) {
    if (!ENVIRONMENTS.includes(input.environment)) {
      throw new Error(`environment must be one of ${ENVIRONMENTS.join(", ")}`);
    }
    data.environment = input.environment;
  }
  if (input.capabilities !== undefined && input.capabilities !== null) {
    const caps: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(input.capabilities)) {
      if (!CAPABILITY_KEYS.includes(k as (typeof CAPABILITY_KEYS)[number])) {
        throw new Error(`unknown capability "${k}"`);
      }
      if (typeof v !== "boolean") throw new Error(`capability "${k}" must be a boolean`);
      caps[k] = v;
    }
    data.capabilities = { ...ALL_CAPABILITIES_OFF, ...caps } as object;
  }
  if (input.configuration !== undefined) {
    const sanitized = sanitizeConfiguration(input.configuration);
    data.configuration = sanitized === null
      ? Prisma.DbNull
      : (sanitized as Prisma.InputJsonValue);
  }

  if (Object.keys(data).length === 0) return existing;
  return prisma.insurerIntegration.update({ where: { id }, data });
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
