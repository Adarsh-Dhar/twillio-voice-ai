import { prisma } from "@workspace/db-prisma";
import { normalizeText } from "../documents/sourceVerifier";

/**
 * Clause retrieval: keyword overlap over clauseText/aiSummary.
 * Verified clauses rank ahead of unverified ones, and clauses containing the
 * exact query phrase rank ahead of general word matches.
 */
export async function searchPolicyClauses(policyId: string, query: string, limit = 10) {
  const terms = query.toLowerCase().split(/\s+/).filter((t) => t.length > 2);
  const normalizedQuery = normalizeText(query);
  const clauses = await prisma.policyClause.findMany({
    where: { policyId },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  const scored = clauses
    .map((c) => {
      const hay = `${c.title ?? ""} ${c.aiSummary ?? ""} ${c.clauseText}`.toLowerCase();
      const wordScore = terms.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0);
      const hayNormalized = normalizeText(`${c.title ?? ""} ${c.clauseText} ${c.sourceQuote ?? ""}`);
      const phraseScore = normalizedQuery && hayNormalized.includes(normalizedQuery) ? 5 : 0;
      const verifiedBoost = c.verificationStatus === "verified" || c.verificationStatus === "ocr_matched" ? 2 : 0;
      const score = wordScore + phraseScore + verifiedBoost;
      return { clause: c, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  return scored.map((s) => s.clause);
}
