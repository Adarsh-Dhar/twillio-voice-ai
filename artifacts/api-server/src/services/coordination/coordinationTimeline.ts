import { prisma } from "@workspace/db-prisma";

/**
 * Coordination timeline: merges claim events, calls, document requests,
 * external shares and integration events into one chronological feed.
 */

export async function getCoordinationTimeline(claimId: string, limit = 100) {
  const [events, calls, requests, shares] = await Promise.all([
    prisma.claimEvent.findMany({
      where: { claimId },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { id: true, type: true, summary: true, createdAt: true },
    }),
    prisma.call.findMany({
      where: { claimId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, status: true, direction: true, createdAt: true, outcome: true, claimPartyId: true },
    }),
    prisma.documentRequest.findMany({
      where: { claimId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, title: true, status: true, createdAt: true, fulfilledAt: true, partyId: true },
    }),
    prisma.externalShare.findMany({
      where: { claimId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, resourceType: true, permissions: true, createdAt: true, usedAt: true, revokedAt: true, expiresAt: true },
    }),
  ]);

  const items = [
    ...events.map((e) => ({ kind: "event" as const, at: e.createdAt, id: e.id, label: e.summary, detail: e.type })),
    ...calls.map((c) => ({ kind: "call" as const, at: c.createdAt, id: c.id, label: `Call ${c.direction} (${c.status})`, detail: c.outcome ?? null })),
    ...requests.map((r) => ({ kind: "document_request" as const, at: r.createdAt, id: r.id, label: `Document request: ${r.title}`, detail: r.status })),
    ...shares.map((s) => ({ kind: "share" as const, at: s.createdAt, id: s.id, label: `Secure share (${s.resourceType}, ${s.permissions})`, detail: s.usedAt ? "used" : s.revokedAt ? "revoked" : "active" })),
  ];

  return items.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit);
}
