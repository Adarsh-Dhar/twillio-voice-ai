import { prisma } from "@workspace/db-prisma";

export const CLAIM_PARTY_ROLES = [
  "policyholder",
  "insurer",
  "tpa",
  "hospital",
  "doctor",
  "adjuster",
  "other",
] as const;
export type ClaimPartyRole = (typeof CLAIM_PARTY_ROLES)[number];

export interface PartyInput {
  role: string;
  name: string;
  organization?: string | null;
  contactId?: string | null;
  phone?: string | null;
  email?: string | null;
  communicationAllowed?: boolean;
  emailAllowed?: boolean;
  smsAllowed?: boolean;
  notes?: string | null;
}

const str = (v: unknown, max = 300) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

export function parsePartyInput(body: any): { data: PartyInput; error?: string } {
  const role = str(body?.role, 50);
  const name = str(body?.name, 200);
  if (!role || !CLAIM_PARTY_ROLES.includes(role as ClaimPartyRole)) {
    return { data: {} as PartyInput, error: `role must be one of ${CLAIM_PARTY_ROLES.join(", ")}` };
  }
  if (!name) return { data: {} as PartyInput, error: "name is required" };
  return {
    data: {
      role,
      name,
      organization: str(body?.organization),
      contactId: str(body?.contactId, 100),
      phone: str(body?.phone, 40),
      email: str(body?.email, 200),
      communicationAllowed: body?.communicationAllowed === true,
      emailAllowed: body?.emailAllowed === true,
      smsAllowed: body?.smsAllowed === true,
      notes: str(body?.notes, 2000),
    },
  };
}

export async function listParties(claimId: string) {
  return prisma.claimParty.findMany({
    where: { claimId },
    orderBy: [{ role: "asc" }, { createdAt: "asc" }],
    include: {
      contact: { select: { id: true, name: true, business: true, phone: true } },
      _count: { select: { actions: true, evidenceRequirements: true, calls: true } },
    },
  });
}

/** contactId must reference an account owned by the same policyholder. */
async function verifyContactOwner(ownerId: string, contactId: string | null | undefined) {
  if (!contactId) return null;
  const contact = await prisma.account.findFirst({
    where: { id: contactId, ownerId },
    select: { id: true },
  });
  return contact?.id ?? null;
}

/**
 * Creates a ClaimParty. When no contactId is supplied, an internal service
 * contact (owned by the same policyholder) is created in the same transaction
 * so the party is always callable once communication is authorized.
 */
export async function createParty(claimId: string, ownerId: string, input: PartyInput) {
  if (input.contactId) {
    const contactId = await verifyContactOwner(ownerId, input.contactId);
    if (!contactId) return { error: "contactId not found" as const };
  }
  return prisma.$transaction(async (tx) => {
    let contactId = input.contactId ?? null;
    if (!contactId) {
      const contact = await tx.account.create({
        data: {
          ownerId,
          isService: true,
          name: input.name,
          business: input.organization ?? input.name,
          category: input.role,
          phone: input.phone ?? null,
          contactEmail: input.email ?? null,
        },
        select: { id: true },
      });
      contactId = contact.id;
    }
    return tx.claimParty.create({
      data: {
        claimId,
        role: input.role,
        name: input.name,
        organization: input.organization ?? null,
        contactId,
        phone: input.phone ?? null,
        email: input.email ?? null,
        communicationAllowed: input.communicationAllowed ?? false,
        emailAllowed: input.emailAllowed ?? false,
        smsAllowed: input.smsAllowed ?? false,
        notes: input.notes ?? null,
      },
    });
  });
}

/** Fields that, when changed, should be mirrored onto the party's internal contact. */
const SYNC_CONTACT_FIELDS = ["name", "organization", "phone", "email"] as const;

export async function updateParty(partyId: string, claimId: string, ownerId: string, input: Partial<PartyInput>) {
  const party = await prisma.claimParty.findFirst({ where: { id: partyId, claimId } });
  if (!party) return null;
  const data: Record<string, unknown> = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.organization !== undefined) data.organization = input.organization;
  if (input.phone !== undefined) data.phone = input.phone;
  if (input.email !== undefined) data.email = input.email;
  if (input.notes !== undefined) data.notes = input.notes;
  if (input.communicationAllowed !== undefined) data.communicationAllowed = input.communicationAllowed;
  if (input.emailAllowed !== undefined) data.emailAllowed = input.emailAllowed;
  if (input.smsAllowed !== undefined) data.smsAllowed = input.smsAllowed;
  if (input.role !== undefined && CLAIM_PARTY_ROLES.includes(input.role as ClaimPartyRole)) data.role = input.role;
  if (input.contactId !== undefined) {
    const contactId = await verifyContactOwner(ownerId, input.contactId);
    if (input.contactId && !contactId) return { error: "contactId not found" as const };
    data.contactId = contactId;
  }

  const syncContact = SYNC_CONTACT_FIELDS.some((f) => input[f] !== undefined);
  return prisma.$transaction(async (tx) => {
    const updated = await tx.claimParty.update({ where: { id: party.id }, data });
    // Keep the auto-created internal contact in sync. Only contacts that are not
    // referenced as a claim's insurer contact or a policy's insurer are internal —
    // shared insurer contacts must never be renamed through a party edit.
    if (syncContact && party.contactId) {
      const contactData: Record<string, unknown> = {};
      if (input.name !== undefined) contactData.name = input.name;
      if (input.organization !== undefined) contactData.business = input.organization ?? input.name ?? null;
      if (input.phone !== undefined) contactData.phone = input.phone;
      if (input.email !== undefined) contactData.contactEmail = input.email;
      await tx.account.updateMany({
        where: {
          id: party.contactId,
          ownerId,
          isService: true,
          claims: { none: {} },
          insurerPolicies: { none: {} },
        },
        data: contactData,
      });
    }
    return updated;
  });
}

export async function deleteParty(partyId: string, claimId: string) {
  const party = await prisma.claimParty.findFirst({ where: { id: partyId, claimId }, select: { id: true } });
  if (!party) return false;
  await prisma.claimParty.delete({ where: { id: party.id } });
  return true;
}
