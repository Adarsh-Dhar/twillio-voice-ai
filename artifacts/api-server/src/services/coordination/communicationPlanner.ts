import type { PartyResponsibility } from "./partyDirectory";

/**
 * Recommends the next coordination step per party — deterministic rules,
 * no AI. Returns suggested actions the policyholder can approve.
 */

export interface CoordinationSuggestion {
  partyId: string;
  partyName: string;
  suggestion: string;
  priority: "high" | "medium" | "low";
}

export function planCoordination(responsibilities: PartyResponsibility[]): CoordinationSuggestion[] {
  const out: CoordinationSuggestion[] = [];
  for (const p of responsibilities) {
    const overdue = [...p.outstanding.actions, ...p.outstanding.evidence, ...p.outstanding.documentRequests]
      .some((x) => x.dueAt && x.dueAt < new Date());
    if (p.status === "fulfilled") continue;
    if (p.role === "hospital" || p.role === "doctor") {
      out.push({
        partyId: p.partyId,
        partyName: p.name,
        suggestion: p.outstanding.documentRequests.length > 0
          ? `Send a secure upload link for: ${p.outstanding.documentRequests.map((r) => r.title).join(", ")}`
          : "Request outstanding documents via a secure share link.",
        priority: overdue ? "high" : "medium",
      });
    } else if (p.role === "insurer" || p.role === "tpa") {
      out.push({
        partyId: p.partyId,
        partyName: p.name,
        suggestion: overdue
          ? "Follow up on overdue insurer response — prepare an escalation for approval."
          : "Check claim status and confirm outstanding requirements.",
        priority: overdue ? "high" : "medium",
      });
    } else {
      out.push({
        partyId: p.partyId,
        partyName: p.name,
        suggestion: "Review outstanding responsibilities assigned to this party.",
        priority: "low",
      });
    }
  }
  return out.sort((a, b) => (a.priority === b.priority ? 0 : a.priority === "high" ? -1 : 1));
}
