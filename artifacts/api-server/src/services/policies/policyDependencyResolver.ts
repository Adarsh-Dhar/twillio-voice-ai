import { prisma } from "@workspace/db-prisma";

const REF_PATTERN = /(?:clause|section|para|article|schedule)\s*([0-9]+(?:\.[0-9]+){0,3})/gi;
const DEPENDENCY_WORDS: Record<string, string> = {
  depends_on: "depends on",
  modifies: "modifies",
  limits: "limits",
  overrides: "overrides",
  cross_reference: "cross-references",
};

/**
 * Resolve clause dependencies deterministically: when clause A's text
 * references clause B's number, record a dependency edge. Conditional rules
 * that cite another clause (e.g. "subject to Clause 4.2") are also captured.
 */
export async function resolvePolicyDependencies(versionId: string): Promise<{ created: number }> {
  const version = await prisma.policyVersion.findUnique({
    where: { id: versionId },
    include: { policy: { select: { id: true } } },
  });
  if (!version) return { created: 0 };

  const clauses = await prisma.policyClause.findMany({
    where: { policyId: version.policyId },
    select: { id: true, clauseNumber: true, clauseText: true, aiSummary: true, title: true },
  });
  if (clauses.length === 0) return { created: 0 };

  // Index clauses by their number and by the number extracted from their text.
  const byNumber = new Map<string, string[]>(); // normalized number -> clause ids
  const addRef = (num: string, id: string) => {
    const key = num.trim().toLowerCase();
    if (!key) return;
    const list = byNumber.get(key) ?? [];
    if (!list.includes(id)) list.push(id);
    byNumber.set(key, list);
  };
  for (const c of clauses) {
    if (c.clauseNumber) addRef(c.clauseNumber, c.id);
    // Also index leading "4.2 Title" style numbers inside text/title.
    const m = /^(\d+(?:\.\d+){0,3})\b/.exec((c.title ?? "") + " " + (c.clauseText ?? "").slice(0, 120));
    if (m) addRef(m[1], c.id);
  }

  const edges: { sourceClauseId: string; dependentClauseId: string; relationshipType: string }[] = [];
  const seen = new Set<string>();

  for (const source of clauses) {
    const text = `${source.title ?? ""} ${source.aiSummary ?? ""} ${source.clauseText ?? ""}`;
    REF_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = REF_PATTERN.exec(text)) !== null) {
      const ref = match[1];
      const targets = byNumber.get(ref.toLowerCase()) ?? [];
      for (const targetId of targets) {
        if (targetId === source.id) continue;
        const rel = /subject to|as per|in accordance with|read with|pursuant to/i.test(text)
          ? "depends_on"
          : /limit|cap|maximum|not exceed/i.test(text)
            ? "limits"
            : "cross_reference";
        const key = `${source.id}|${targetId}|${rel}`;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ sourceClauseId: source.id, dependentClauseId: targetId, relationshipType: rel });
      }
    }

    // Coverage rules can also create dependencies via their condition text.
    const rules = await prisma.coverageRule.findMany({
      where: { policyVersionId: versionId, clauseId: source.id },
      select: { condition: true, applicability: true },
    });
    for (const rule of rules) {
      const condText = `${JSON.stringify(rule.condition ?? "")} ${rule.applicability ?? ""}`;
      REF_PATTERN.lastIndex = 0;
      let m2: RegExpExecArray | null;
      while ((m2 = REF_PATTERN.exec(condText)) !== null) {
        const targets = byNumber.get(m2[1].toLowerCase()) ?? [];
        for (const targetId of targets) {
          if (targetId === source.id) continue;
          const key = `${source.id}|${targetId}|depends_on`;
          if (seen.has(key)) continue;
          seen.add(key);
          edges.push({ sourceClauseId: source.id, dependentClauseId: targetId, relationshipType: "depends_on" });
        }
      }
    }
  }

  let created = 0;
  for (const edge of edges) {
    try {
      await prisma.policyDependency.upsert({
        where: {
          policyVersionId_sourceClauseId_dependentClauseId_relationshipType: {
            policyVersionId: versionId,
            sourceClauseId: edge.sourceClauseId,
            dependentClauseId: edge.dependentClauseId,
            relationshipType: edge.relationshipType,
          },
        },
        create: { policyVersionId: versionId, ...edge },
        update: {},
      });
      created++;
    } catch { /* ignore duplicates/constraint races */ }
  }
  return { created };
}

export async function getClauseDependencies(versionId: string, clauseId: string) {
  return prisma.policyDependency.findMany({
    where: {
      policyVersionId: versionId,
      OR: [{ sourceClauseId: clauseId }, { dependentClauseId: clauseId }],
    },
    include: {
      sourceClause: { select: { id: true, clauseNumber: true, title: true } },
      dependentClause: { select: { id: true, clauseNumber: true, title: true } },
    },
  });
}

export { DEPENDENCY_WORDS };
