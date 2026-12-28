import { prisma } from "@workspace/db-prisma";

/** Simple clause retrieval: keyword overlap over clauseText/aiSummary. */
export async function searchPolicyClauses(policyId: string, query: string, limit = 10) {
  const terms = query.toLowerCase().split(/\s+/).filter((t) => t.length > 2);
  const clauses = await prisma.policyClause.findMany({
    where: { policyId },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  const scored = clauses
    .map((c) => {
      const hay = `${c.title ?? ""} ${c.aiSummary ?? ""} ${c.clauseText}`.toLowerCase();
      const score = terms.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0);
      return { clause: c, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  return scored.map((s) => s.clause);
}
