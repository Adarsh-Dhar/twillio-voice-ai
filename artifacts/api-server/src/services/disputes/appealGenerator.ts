import { GoogleGenAI } from "@google/genai";
import { prisma } from "@workspace/db-prisma";
import { createAppealDraft } from "./appealVersioning";

const PROMPT = `Draft an insurance claim appeal letter for a policyholder to review and edit.
Rules: use only the facts provided; mark unknowns with [brackets]; be factual and respectful;
never claim the insurer acted unlawfully and never promise the appeal will succeed.
Return plain text only (no JSON, no markdown headers beyond a simple letter layout).`;

/** Generates an AI appeal draft as a new AppealDraft version. Never auto-submits. */
export async function generateAppealDraft(opts: {
  claimId: string;
  disputeId?: string | null;
  analysis: { reason?: string; statedPolicyClause?: string; supportingEvidence?: string[]; missingEvidence?: string[]; possibleResponse?: string[] };
  claim: { claimNumber?: string | null; policyNumber?: string | null; claimAmount?: string | null; settlementAmount?: string | null };
}): Promise<{ id: string; version: number; content: string }> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");

  const context = [
    `Claim number: ${opts.claim.claimNumber ?? "unknown"}`,
    `Policy number: ${opts.claim.policyNumber ?? "unknown"}`,
    `Amount claimed: ${opts.claim.claimAmount ?? "unknown"}`,
    `Amount offered/settled: ${opts.claim.settlementAmount ?? "unknown"}`,
    `Rejection/issue reason: ${opts.analysis.reason ?? "not stated"}`,
    `Insurer's stated policy clause: ${opts.analysis.statedPolicyClause ?? "not stated"}`,
    `Supporting evidence available: ${(opts.analysis.supportingEvidence ?? []).join("; ") || "none listed"}`,
    `Missing evidence: ${(opts.analysis.missingEvidence ?? []).join("; ") || "none listed"}`,
    `Possible response points: ${(opts.analysis.possibleResponse ?? []).join("; ") || "none listed"}`,
  ].join("\n");

  const res = await new GoogleGenAI({ apiKey }).models.generateContent({
    model: process.env.GEMINI_ANALYSIS_MODEL ?? "gemini-flash-latest",
    contents: [`Write the appeal draft.\n\n${context}`],
    config: { systemInstruction: PROMPT, temperature: 0.2 },
  });
  const content = (res.text ?? "").trim();
  if (!content) throw new Error("Appeal draft generation returned empty content");

  let disputeId: string | null = null;
  if (opts.disputeId) {
    const dispute = await prisma.claimDispute.findFirst({
      where: { id: opts.disputeId, claimId: opts.claimId },
      select: { id: true },
    });
    if (!dispute) throw new Error("Dispute not found on this claim");
    disputeId = dispute.id;
  }
  const draft = await createAppealDraft({
    claimId: opts.claimId,
    disputeId,
    content,
    createdBy: "ai",
    sourceReferences: { disputeId: opts.disputeId ?? null },
  });
  await prisma.claimEvent.create({
    data: {
      claimId: opts.claimId,
      type: "edit",
      summary: `Appeal draft v${draft.version} generated`,
      data: { source: "ai", draftId: draft.id, disputeId },
    },
  });
  return { ...draft, content };
}
