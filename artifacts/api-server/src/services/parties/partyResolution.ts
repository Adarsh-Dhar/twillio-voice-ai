import { prisma } from "@workspace/db-prisma";
import { normalizePhone } from "../twilioCall";
import { canContactParty } from "./partyPermissions";

export interface CallTarget {
  partyId: string;
  contactId: string;
  phone: string;
}

/**
 * Resolves a ClaimParty into a dialable target for a claim call.
 * The claim must belong to the user (checked by the caller's claim lookup),
 * the party must belong to that claim, and the linked contact must be owned
 * by the same policyholder.
 */
export async function resolveCallTarget(
  claimId: string,
  ownerId: string,
  partyId: string,
): Promise<{ target?: CallTarget; error?: string; status?: number }> {
  const party = await prisma.claimParty.findFirst({
    where: { id: partyId, claimId },
    include: { contact: { select: { id: true, ownerId: true, phone: true } } },
  });
  if (!party) return { error: "Party not found on this claim", status: 404 };

  if (party.contactId) {
    if (!party.contact || party.contact.ownerId !== ownerId) {
      return { error: "Linked contact is not owned by you", status: 403 };
    }
  }

  const perm = canContactParty(party);
  if (!perm.ok) return { error: perm.reason, status: 400 };

  const phone = normalizePhone(party.phone) ?? normalizePhone(party.contact?.phone);
  if (!phone) return { error: "Party has no valid phone number", status: 400 };

  const contactId = party.contactId ?? party.contact?.id;
  if (!contactId) return { error: "Party has no linked contact to call through", status: 400 };

  return { target: { partyId: party.id, contactId, phone } };
}
