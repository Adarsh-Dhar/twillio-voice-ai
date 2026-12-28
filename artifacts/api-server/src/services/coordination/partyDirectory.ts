import { prisma } from "@workspace/db-prisma";

/**
 * Party responsibility dashboard: for each party on a claim, what is
 * outstanding (open actions, evidence requirements, document requests).
 */

export interface PartyResponsibility {
  partyId: string;
  role: string;
  name: string;
  organization: string | null;
  outstanding: {
    actions: { id: string; title: string; dueAt: Date | null }[];
    evidence: { id: string; title: string; status: string; dueAt: Date | null }[];
    documentRequests: { id: string; title: string; status: string; dueAt: Date | null }[];
  };
  status: "action_required" | "awaiting" | "fulfilled";
}

export async function getPartyResponsibilities(claimId: string): Promise<PartyResponsibility[]> {
  const parties = await prisma.claimParty.findMany({
    where: { claimId },
    orderBy: [{ role: "asc" }, { createdAt: "asc" }],
  });
  const [actions, evidence, requests] = await Promise.all([
    prisma.claimAction.findMany({
      where: { claimId, status: { in: ["proposed", "active", "blocked"] }, responsiblePartyId: { not: null } },
      select: { id: true, title: true, dueAt: true, responsiblePartyId: true },
    }),
    prisma.claimEvidenceRequirement.findMany({
      where: { claimId, responsiblePartyId: { not: null }, status: { in: ["missing", "requested", "uploaded", "rejected"] } },
      select: { id: true, title: true, status: true, dueAt: true, responsiblePartyId: true },
    }),
    prisma.documentRequest.findMany({
      where: { claimId, status: { in: ["pending", "shared"] }, partyId: { not: null } },
      select: { id: true, title: true, status: true, dueAt: true, partyId: true },
    }),
  ]);

  return parties.map((p) => {
    const pActions = actions.filter((a) => a.responsiblePartyId === p.id)
      .map((a) => ({ id: a.id, title: a.title, dueAt: a.dueAt }));
    const pEvidence = evidence.filter((e) => e.responsiblePartyId === p.id)
      .map((e) => ({ id: e.id, title: e.title, status: e.status, dueAt: e.dueAt }));
    const pRequests = requests.filter((r) => r.partyId === p.id)
      .map((r) => ({ id: r.id, title: r.title, status: r.status, dueAt: r.dueAt }));
    const total = pActions.length + pEvidence.length + pRequests.length;
    const overdue = [...pActions, ...pEvidence, ...pRequests].some(
      (x) => x.dueAt && x.dueAt < new Date(),
    );
    return {
      partyId: p.id,
      role: p.role,
      name: p.name,
      organization: p.organization,
      outstanding: { actions: pActions, evidence: pEvidence, documentRequests: pRequests },
      status: total === 0 ? "fulfilled" : overdue ? "action_required" : "awaiting",
    };
  });
}
