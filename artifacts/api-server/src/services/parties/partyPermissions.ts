import { normalizePhone } from "../twilioCall";

/** Whether the policyholder may initiate contact with this party. */
export function canContactParty(party: {
  communicationAllowed: boolean;
  phone: string | null;
  contact?: { phone: string | null } | null;
}): { ok: boolean; reason?: string } {
  if (!party.communicationAllowed) {
    return { ok: false, reason: "Communication with this party is not allowed" };
  }
  const phone = party.phone ?? party.contact?.phone ?? null;
  if (!normalizePhone(phone)) {
    return { ok: false, reason: "Party has no valid phone number" };
  }
  return { ok: true };
}
