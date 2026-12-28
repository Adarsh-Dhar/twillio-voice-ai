import { prisma } from "@workspace/db-prisma";

export interface InsurerDirectoryInput {
  legalName: string;
  displayName?: string | null;
  jurisdiction?: string | null;
  organizationCode?: string | null;
  website?: string | null;
}

const STATUSES = ["active", "inactive", "merged"];

export async function listInsurers(jurisdiction?: string) {
  return prisma.insurerDirectory.findMany({
    where: {
      status: "active",
      ...(jurisdiction ? { jurisdiction } : {}),
    },
    orderBy: { displayName: "asc" },
  });
}

export async function getInsurer(id: string) {
  return prisma.insurerDirectory.findUnique({ where: { id } });
}

export async function createInsurer(input: InsurerDirectoryInput) {
  return prisma.insurerDirectory.create({
    data: {
      legalName: input.legalName.trim().slice(0, 300),
      displayName: input.displayName?.trim().slice(0, 300) || null,
      jurisdiction: input.jurisdiction?.trim().slice(0, 100) || null,
      organizationCode: input.organizationCode?.trim().slice(0, 100) || null,
      website: input.website?.trim().slice(0, 500) || null,
    },
  });
}

export async function updateInsurer(id: string, input: Partial<InsurerDirectoryInput & { status: string }>) {
  if (input.status && !STATUSES.includes(input.status)) {
    throw new Error(`status must be one of ${STATUSES.join(", ")}`);
  }
  return prisma.insurerDirectory.update({
    where: { id },
    data: {
      ...(input.legalName !== undefined ? { legalName: input.legalName.trim().slice(0, 300) } : {}),
      ...(input.displayName !== undefined ? { displayName: input.displayName?.trim().slice(0, 300) || null } : {}),
      ...(input.jurisdiction !== undefined ? { jurisdiction: input.jurisdiction?.trim().slice(0, 100) || null } : {}),
      ...(input.organizationCode !== undefined ? { organizationCode: input.organizationCode?.trim().slice(0, 100) || null } : {}),
      ...(input.website !== undefined ? { website: input.website?.trim().slice(0, 500) || null } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    },
  });
}

/**
 * Find or create a directory entry matching an insurer service contact.
 * Used to canonicalize insurer identity across a user's policies.
 */
export async function resolveInsurerDirectory(opts: {
  name?: string | null;
  business?: string | null;
  jurisdiction?: string | null;
}) {
  const label = (opts.business || opts.name || "").trim();
  if (!label) return null;
  const existing = await prisma.insurerDirectory.findFirst({
    where: {
      OR: [
        { displayName: { equals: label, mode: "insensitive" } },
        { legalName: { equals: label, mode: "insensitive" } },
      ],
    },
  });
  if (existing) return existing;
  return prisma.insurerDirectory.create({
    data: {
      legalName: label.slice(0, 300),
      displayName: label.slice(0, 300),
      jurisdiction: opts.jurisdiction?.slice(0, 100) || null,
    },
  });
}
