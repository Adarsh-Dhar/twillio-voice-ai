import { prisma } from "@workspace/db-prisma";

export interface PolicyInput {
  insurerContactId: string;
  policyNumber?: string | null;
  policyType?: string | null;
  policyholderName?: string | null;
  effectiveFrom?: string | null;
  effectiveTo?: string | null;
  sumInsured?: string | null;
  currency?: string | null;
  status?: string | null;
}

const POLICY_TYPES = ["health", "life", "motor", "home", "travel", "other"];
const STATUSES = ["active", "expired", "lapsed", "pending"];

export function parsePolicyInput(body: any): { data: PolicyInput; error?: string } {
  const data: PolicyInput = { insurerContactId: String(body?.insurerContactId ?? "") };
  const str = (v: unknown, max = 300) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  data.policyNumber = str(body?.policyNumber, 100);
  data.policyType = str(body?.policyType, 50);
  data.policyholderName = str(body?.policyholderName, 200);
  data.currency = str(body?.currency, 10) ?? "INR";
  data.status = str(body?.status, 20);
  for (const k of ["effectiveFrom", "effectiveTo"] as const) {
    const v = str(body?.[k], 40);
    if (v) {
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) return { data, error: `${k} must be a valid date` };
      data[k] = d.toISOString();
    }
  }
  if (data.policyType && !POLICY_TYPES.includes(data.policyType)) {
    return { data, error: `policyType must be one of ${POLICY_TYPES.join(", ")}` };
  }
  if (data.status && !STATUSES.includes(data.status)) {
    return { data, error: `status must be one of ${STATUSES.join(", ")}` };
  }
  if (data.sumInsured !== undefined) {
    const raw = body?.sumInsured;
    if (raw !== null && raw !== undefined && raw !== "") {
      const n = Number(String(raw).replace(/[,\s]/g, ""));
      if (!Number.isFinite(n) || n < 0) return { data, error: "sumInsured must be a non-negative number" };
      data.sumInsured = n.toFixed(2);
    } else {
      data.sumInsured = null;
    }
  }
  return { data };
}

/** A policy is only visible to its owner; the insurer must be the owner's own service contact. */
export async function verifyPolicyAccess(ownerId: string, policyId: string) {
  const policy = await prisma.insurancePolicy.findFirst({ where: { id: policyId, ownerId } });
  if (!policy) return null;
  const insurer = await prisma.account.findFirst({
    where: { id: policy.insurerContactId, ownerId, isService: true },
    select: { id: true },
  });
  return insurer ? policy : null;
}

export async function createPolicy(ownerId: string, input: PolicyInput) {
  return prisma.insurancePolicy.create({
    data: {
      ownerId,
      insurerContactId: input.insurerContactId,
      policyNumber: input.policyNumber ?? null,
      policyType: input.policyType ?? null,
      policyholderName: input.policyholderName ?? null,
      effectiveFrom: input.effectiveFrom ? new Date(input.effectiveFrom) : null,
      effectiveTo: input.effectiveTo ? new Date(input.effectiveTo) : null,
      sumInsured: input.sumInsured ?? null,
      currency: input.currency ?? "INR",
      status: input.status ?? "active",
    },
  });
}

export async function updatePolicy(policyId: string, input: Partial<PolicyInput>) {
  return prisma.insurancePolicy.update({
    where: { id: policyId },
    data: {
      ...(input.policyNumber !== undefined ? { policyNumber: input.policyNumber } : {}),
      ...(input.policyType !== undefined ? { policyType: input.policyType } : {}),
      ...(input.policyholderName !== undefined ? { policyholderName: input.policyholderName } : {}),
      ...(input.effectiveFrom !== undefined ? { effectiveFrom: input.effectiveFrom ? new Date(input.effectiveFrom) : null } : {}),
      ...(input.effectiveTo !== undefined ? { effectiveTo: input.effectiveTo ? new Date(input.effectiveTo) : null } : {}),
      ...(input.sumInsured !== undefined ? { sumInsured: input.sumInsured } : {}),
      ...(input.currency ? { currency: input.currency } : {}),
      ...(input.status ? { status: input.status } : {}),
    },
  });
}
