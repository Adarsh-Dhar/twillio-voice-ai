import type { ClaimAnalysis } from "../claimmate";

export type ActionCategory =
  | "document_submission"
  | "insurer_follow_up"
  | "hospital_follow_up"
  | "appeal"
  | "deadline"
  | "other";

export interface ProposedClaimAction {
  title: string;
  description?: string;
  category: ActionCategory;
  responsiblePartyRole?: string;
  dueAt?: string;
  sourceType: "document" | "call" | "user";
  sourceId?: string;
}

const CATEGORIES = new Set<ActionCategory>([
  "document_submission", "insurer_follow_up", "hospital_follow_up", "appeal", "deadline", "other",
]);

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Never invents deadlines: AI-provided date strings are kept as descriptions, not dueAt. */
export function extractProposedActions(analysis: ClaimAnalysis): ProposedClaimAction[] {
  const out: ProposedClaimAction[] = [];

  for (const doc of analysis.missingDocuments.slice(0, 25)) {
    const title = str(doc);
    if (!title) continue;
    out.push({
      title: `Submit: ${title}`.slice(0, 300),
      description: `Missing document identified during analysis: ${title}`,
      category: "document_submission",
      responsiblePartyRole: "policyholder",
      sourceType: "document",
    });
  }

  for (const step of analysis.nextSteps.slice(0, 25)) {
    const title = str(step);
    if (!title) continue;
    const lower = title.toLowerCase();
    const category: ActionCategory =
      /appeal|grievance/.test(lower) ? "appeal"
      : /insurer|claim\s*status|follow.?up|call/.test(lower) ? "insurer_follow_up"
      : /hospital|doctor|medical/.test(lower) ? "hospital_follow_up"
      : /submit|document|upload|send/.test(lower) ? "document_submission"
      : "other";
    out.push({ title: title.slice(0, 300), category, sourceType: "document" });
  }

  for (const q of analysis.questionsForInsurer.slice(0, 10)) {
    const title = str(q);
    if (!title) continue;
    out.push({
      title: `Ask insurer: ${title}`.slice(0, 300),
      category: "insurer_follow_up",
      responsiblePartyRole: "insurer",
      sourceType: "document",
    });
  }

  if (analysis.rejectionReason || analysis.appealDraft) {
    out.push({
      title: "Review rejection and prepare appeal",
      description: analysis.rejectionReason ?? undefined,
      category: "appeal",
      sourceType: "document",
    });
  }

  // Deadlines stay as descriptions; dueAt is only set when the model gave an ISO date we can parse.
  for (const d of analysis.deadlines.slice(0, 10)) {
    const title = str(d);
    if (!title) continue;
    const iso = /\d{4}-\d{2}-\d{2}/.exec(title)?.[0];
    const dueAt = iso && !Number.isNaN(new Date(iso).getTime()) ? iso : undefined;
    out.push({
      title: `Deadline: ${title}`.slice(0, 300),
      description: title,
      category: "deadline",
      dueAt,
      sourceType: "document",
    });
  }

  return out.filter((a) => CATEGORIES.has(a.category) && a.title.length > 0);
}
