import { prisma } from "@workspace/db-prisma";
import type { RequirementDef } from "./readinessRules";
import { requirementsForClaimType } from "./readinessRules";

/**
 * Readiness templates are configurable requirement sets. Insurer-specific or
 * product-specific templates in the DB override the built-in generic set.
 * A template's `requirements` JSON uses the same shape as RequirementDef.
 */

export interface SelectedTemplate {
  id: string | null;
  source: "database" | "builtin";
  name: string;
  requirements: RequirementDef[];
  version: number;
}

interface TemplateRow {
  id: string;
  claimType: string | null;
  jurisdiction: string | null;
  policyProduct: string | null;
  requirements: unknown;
  version: number;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  insurerDirectoryId: string | null;
}

export function parseRequirements(raw: unknown): RequirementDef[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r) => typeof r === "object" && r !== null)
    .map((r) => {
      const o = r as Record<string, unknown>;
      return {
        code: String(o.code ?? "").slice(0, 100),
        title: String(o.title ?? "").slice(0, 300),
        category: ["policy_eligibility", "documentation", "claim_information", "consistency", "submission_requirements"].includes(String(o.category))
          ? (o.category as RequirementDef["category"])
          : "documentation",
        severity: ["blocker", "warning", "info"].includes(String(o.severity))
          ? (o.severity as RequirementDef["severity"])
          : "warning",
        description: String(o.description ?? "").slice(0, 1000),
        responsibleRole: typeof o.responsibleRole === "string" ? o.responsibleRole : undefined,
        recommendedAction: typeof o.recommendedAction === "string" ? o.recommendedAction : undefined,
      };
    })
    .filter((r) => r.code && r.title);
}

function inWindow(t: TemplateRow, now: Date): boolean {
  if (t.effectiveFrom && now < t.effectiveFrom) return false;
  if (t.effectiveTo && now > t.effectiveTo) return false;
  return true;
}

/**
 * Select the most specific active template:
 * insurer+product > insurer > claimType+jurisdiction > claimType > generic.
 * Falls back to the built-in requirement set when nothing matches.
 */
export async function selectReadinessTemplate(opts: {
  claimType: string | null;
  jurisdiction: string | null;
  insurerDirectoryId: string | null;
  policyProduct: string | null;
}): Promise<SelectedTemplate> {
  const now = new Date();
  const templates = (await prisma.readinessTemplate.findMany({
    where: { status: "active" },
  })) as TemplateRow[];

  const active = templates.filter((t) => inWindow(t, now));
  const score = (t: TemplateRow) =>
    (t.insurerDirectoryId && t.insurerDirectoryId === opts.insurerDirectoryId ? 4 : 0) +
    (t.policyProduct && opts.policyProduct && t.policyProduct === opts.policyProduct ? 2 : 0) +
    (t.claimType && t.claimType === opts.claimType ? 2 : t.claimType === "generic" ? 1 : 0) +
    (t.jurisdiction && t.jurisdiction === opts.jurisdiction ? 1 : 0);

  const best = active
    .map((t) => ({ t, s: score(t) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || b.t.version - a.t.version)[0];

  if (best) {
    const reqs = parseRequirements(best.t.requirements);
    if (reqs.length > 0) {
      return {
        id: best.t.id,
        source: "database",
        name: `template:${best.t.claimType ?? "generic"}:${best.t.version}`,
        requirements: reqs,
        version: best.t.version,
      };
    }
  }

  // Built-in fallback — clearly identifiable as unverified/generic.
  return {
    id: null,
    source: "builtin",
    name: `builtin:${opts.claimType ?? "generic"}`,
    requirements: requirementsForClaimType(opts.claimType),
    version: 1,
  };
}

/** Seed a generic database template (idempotent by claimType=generic). */
export async function ensureGenericTemplate() {
  const existing = await prisma.readinessTemplate.findFirst({
    where: { claimType: "generic", insurerDirectoryId: null, policyProduct: null },
  });
  if (existing) return existing;
  return prisma.readinessTemplate.create({
    data: {
      claimType: "generic",
      requirements: requirementsForClaimType(null) as unknown as object,
      version: 1,
      status: "active",
    },
  });
}
