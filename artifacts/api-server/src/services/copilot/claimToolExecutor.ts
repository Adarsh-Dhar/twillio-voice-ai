import { prisma } from "@workspace/db-prisma";
import { isClaimTool, type ClaimToolName } from "./claimTools";
import { proposeClaimAction } from "../actions/actionService";
import { createAppealDraft } from "../disputes/appealVersioning";
import { computeSettlement } from "../disputes/settlementCalculator";
import { assessClaimCoverage } from "../policies/policyApplicability";
import { comparePolicyVersions } from "../policies/policyComparator";
import { getLatestAssessment, runReadinessAssessment } from "../readiness/readinessEngine";
import { getClaimCapabilities } from "../integrations/integrationManager";
import { getPartyResponsibilities } from "../coordination/partyDirectory";
import { getWorkflowStatus } from "../workflows/workflowHistory";
import { findEscalations } from "../workflows/escalationEngine";
import type { ClaimContext } from "./claimContext";

export interface Citation {
  type: "document" | "fact" | "action" | "party" | "dispute" | "event" | "policy" | "call" | "evidence";
  id: string;
  label: string;
  fileId?: string | null;
  page?: number | null;
}

export interface ToolResult {
  ok: boolean;
  data?: unknown;
  citations: Citation[];
  error?: string;
}

const CATEGORIES = ["document_submission", "insurer_follow_up", "hospital_follow_up", "appeal", "deadline", "other"];

function clipText(s: string, n = 500): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

async function searchDocuments(
  claimId: string,
  ownerId: string,
  query: string
): Promise<ToolResult> {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term.length > 2)
    .slice(0, 8);

  if (terms.length === 0) {
    return {
      ok: true,
      data: [],
      citations: [],
    };
  }

  // First verify claim ownership and retrieve its linked policy.
  const claim = await prisma.claim.findFirst({
    where: {
      id: claimId,
      ownerId,
    },
    select: {
      id: true,
      policyId: true,
    },
  });

  if (!claim) {
    return {
      ok: false,
      citations: [],
      error: "Claim not found",
    };
  }

  // Include documents belonging directly to the claim,
  // plus documents attached to its linked insurance policy.
  const fileScope = [
    { claimId: claim.id },
    ...(claim.policyId
      ? [{ policyId: claim.policyId }]
      : []),
  ];

  const pages = await prisma.documentPage.findMany({
    where: {
      file: {
        is: {
          ownerId,
          OR: fileScope,
        },
      },
    },

    select: {
      id: true,
      fileId: true,
      pageNumber: true,
      textContent: true,

      file: {
        select: {
          filename: true,
          documentType: true,
          policyId: true,
          claimId: true,
        },
      },
    },

    take: 400,
  });

  const hits = pages
    .map((page) => {
      const haystack = page.textContent.toLowerCase();

      const score = terms.reduce(
        (total, term) =>
          total + (haystack.includes(term) ? 1 : 0),
        0
      );

      return {
        page,
        score,
      };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);

  return {
    ok: true,

    data: hits.map(({ page }) => ({
      file: page.file.filename,
      documentType: page.file.documentType,
      fileId: page.fileId,
      page: page.pageNumber,
      sourceType: page.file.policyId
        ? "policy"
        : "claim",

      snippet: clipText(
        page.textContent.replace(/\s+/g, " ").trim(),
        300
      ),
    })),

    citations: hits.map(({ page }) => ({
      type: "document" as const,
      id: page.id,
      label: `${page.file.filename} p.${page.pageNumber}`,
      fileId: page.fileId,
      page: page.pageNumber,
    })),
  };
}

/** Executes an allowlisted copilot tool. claimId/ownerId scoping is enforced by callers + queries. */
export async function executeClaimTool(
  tool: string,
  args: Record<string, unknown>,
  ctx: ClaimContext,
  ownerId: string,
): Promise<ToolResult> {
  if (!isClaimTool(tool)) return { ok: false, citations: [], error: `Unknown tool: ${tool}` };
  const name = tool as ClaimToolName;
  const claimId = ctx.claim.id;

  switch (name) {
    case "get_claim_overview":
      return {
        ok: true,
        data: {
          claim: ctx.claim,
          counts: {
            actions: ctx.actions.length,
            missingEvidence: ctx.evidence.filter((e) => e.status === "missing" || e.status === "requested").length,
            parties: ctx.parties.length,
            disputes: ctx.disputes.length,
            documents: ctx.documents.length,
          },
        },
        citations: [{ type: "event", id: claimId, label: `Claim ${ctx.claim.claimNumber ?? claimId}` }],
      };

    case "get_policy_coverage":
      if (!ctx.policy) return { ok: true, data: { policy: null, note: "No policy linked to this claim" }, citations: [] };
      return {
        ok: true,
        data: ctx.policy,
        citations: ctx.policy.clauses.slice(0, 10).map((c) => ({
          type: "policy" as const, id: c.id, label: c.title ?? `Clause p.${c.page ?? "?"}`,
          fileId: c.fileId ?? null, page: c.page ?? null,
        })),
      };

    case "search_claim_documents":
      return searchDocuments(
        claimId,
        ownerId,
        String(args.query ?? args.q ?? "")
      );

    case "get_missing_evidence":
      return {
        ok: true,
        data: ctx.evidence.filter((e) => ["missing", "requested", "rejected"].includes(e.status)),
        citations: ctx.evidence
          .filter((e) => ["missing", "requested", "rejected"].includes(e.status))
          .map((e) => ({ type: "evidence" as const, id: e.id, label: e.title, fileId: e.sourceFileId ?? null, page: null })),
      };

    case "list_claim_actions":
      return { ok: true, data: ctx.actions, citations: ctx.actions.slice(0, 10).map((a) => ({ type: "action" as const, id: a.id, label: a.title })) };

    case "get_party_information":
      return { ok: true, data: ctx.parties, citations: ctx.parties.map((p) => ({ type: "party" as const, id: p.id, label: `${p.role}: ${p.name}` })) };

    case "compare_settlement": {
      const disputeId = typeof args.disputeId === "string" ? args.disputeId : null;
      const dispute = disputeId
        ? await prisma.claimDispute.findFirst({ where: { id: disputeId, claimId }, include: { lineItems: { where: { isCurrent: true } } } })
        : await prisma.claimDispute.findFirst({ where: { claimId }, orderBy: { createdAt: "desc" }, include: { lineItems: { where: { isCurrent: true } } } });
      if (!dispute) return { ok: true, data: { dispute: null, note: "No dispute recorded" }, citations: [] };
      const computation = dispute.lineItems.length
        ? computeSettlement(
            dispute.lineItems.map((i) => ({
              description: i.description,
              claimedAmount: i.claimedAmount.toString(),
              approvedAmount: i.approvedAmount.toString(),
              deductionReason: i.deductionReason ?? undefined,
              quantity: i.quantity?.toString() ?? null,
            })),
            { claimedAmount: dispute.claimedAmount?.toString(), offeredAmount: dispute.offeredAmount?.toString(), currency: dispute.currency },
          )
        : null;
      return {
        ok: true,
        data: { dispute: { id: dispute.id, type: dispute.type, status: dispute.status, insurerReason: dispute.insurerReason, claimedAmount: dispute.claimedAmount?.toString(), offeredAmount: dispute.offeredAmount?.toString(), disputedAmount: dispute.disputedAmount?.toString() }, computation },
        citations: [{ type: "dispute" as const, id: dispute.id, label: `Dispute ${dispute.type}` }],
      };
    }

    case "prepare_insurer_call": {
      const party = ctx.parties.find((p) => p.role === "insurer") ?? ctx.parties[0];
      const briefing = {
        party: party ? { id: party.id, role: party.role, name: party.name, organization: party.organization, phone: party.phone, communicationAllowed: party.communicationAllowed } : null,
        claim: { claimNumber: ctx.claim.claimNumber, status: ctx.claim.status, claimAmount: ctx.claim.claimAmount, settlementAmount: ctx.claim.settlementAmount },
        questions: ctx.disputes[0]?.insurerReason
          ? [`Insurer stated: ${clipText(ctx.disputes[0].insurerReason, 300)}`, "Request claim reference number and expected resolution date"]
          : ["Request current claim status", "Request claim reference number", "Ask about outstanding documents"],
        note: "This prepares a briefing only. A call requires explicit user authorization via the call endpoint.",
      };
      return { ok: true, data: briefing, citations: party ? [{ type: "party" as const, id: party.id, label: `${party.role}: ${party.name}` }] : [] };
    }

    case "propose_claim_action": {
      const title = String(args.title ?? "").trim();
      if (!title) return { ok: false, citations: [], error: "title is required" };
      const category = CATEGORIES.includes(String(args.category)) ? String(args.category) : "other";
      const dueAt = typeof args.dueAt === "string" && !Number.isNaN(new Date(args.dueAt).getTime()) ? args.dueAt : null;
      const { action, created } = await proposeClaimAction({
        claimId,
        title: title.slice(0, 300),
        description: typeof args.description === "string" ? args.description.slice(0, 2000) : null,
        category,
        dueAt,
        requiresApproval: true,
        sourceType: "user",
        actorId: ownerId,
      });
      await prisma.claimEvent.create({
        data: { claimId, type: "edit", summary: `Copilot proposed action: ${action.title}`, data: { source: "copilot", actionId: action.id } },
      });
      return {
        ok: true,
        data: { actionId: action.id, title: action.title, status: action.status, created, note: "Action was proposed for your approval." },
        citations: [{ type: "action" as const, id: action.id, label: action.title }],
      };
    }

    case "evaluate_policy_coverage": {
      const versionId = typeof args.versionId === "string" ? args.versionId : undefined;
      const result = await assessClaimCoverage({ claimId, versionId, persist: true });
      if (!result) {
        return { ok: true, data: { assessment: null, note: "No policy linked or no policy version available. Run policy analysis first." }, citations: [] };
      }
      return {
        ok: true,
        data: result,
        citations: result.sources.slice(0, 10).map((s, i) => ({
          type: "policy" as const,
          id: `rule-src-${i}`,
          label: `Policy source${s.clause ? ` (${s.clause})` : ""}${s.page ? ` p.${s.page}` : ""}`,
          fileId: s.documentId ?? null,
          page: s.page ?? null,
        })),
      };
    }

    case "assess_claim_readiness": {
      const run = args.run === true;
      const latest = await getLatestAssessment(claimId);
      if (!run && latest) {
        return {
          ok: true,
          data: { assessment: latest, note: "Latest stored assessment. Pass {\"run\": true} to re-evaluate now." },
          citations: [{ type: "event" as const, id: latest.id, label: `Readiness v${latest.assessmentVersion}: ${latest.readinessStatus}` }],
        };
      }
      const result = await runReadinessAssessment({ claimId, triggerEvent: "copilot" });
      if (!result) return { ok: false, citations: [], error: "Readiness assessment failed" };
      return {
        ok: true,
        data: result.report,
        citations: [{ type: "event" as const, id: result.assessmentId, label: `Readiness v${result.assessmentVersion}: ${result.readinessStatus} (${result.readinessScore}/100)` }],
      };
    }

    case "compare_policy_versions": {
      const a = typeof args.a === "string" ? args.a : "";
      const b = typeof args.b === "string" ? args.b : "";
      if (!a || !b) return { ok: false, citations: [], error: "a and b (policy version ids) are required" };
      const comparison = await comparePolicyVersions(a, b);
      if (!comparison) return { ok: false, citations: [], error: "Versions not found or belong to different policies" };
      return {
        ok: true,
        data: comparison,
        citations: [
          { type: "policy" as const, id: a, label: `Policy v${comparison.fromVersion}` },
          { type: "policy" as const, id: b, label: `Policy v${comparison.toVersion}` },
        ],
      };
    }

    case "get_insurer_capabilities": {
      const caps = await getClaimCapabilities(claimId);
      const integrations = caps?.integrations ?? [];
      return {
        ok: true,
        data: caps ?? { integrations: [], note: "No insurer integration configured" },
        citations: integrations.slice(0, 5).map((i) => ({ type: "party" as const, id: i.integrationId, label: `Integration: ${i.insurerName ?? i.adapterKey}` })),
      };
    }

    case "get_workflow_status": {
      const status = await getWorkflowStatus(claimId);
      return { ok: true, data: status ?? { status: "no_workflow", note: "No active workflow instance — one starts automatically on claim events" }, citations: [{ type: "event" as const, id: claimId, label: "Workflow status" }] };
    }

    case "get_escalation_recommendations": {
      const escalations = await findEscalations(claimId);
      return { ok: true, data: { escalations, note: "These are recommendations only — approving them creates actions; external contact still needs your authorization." }, citations: [{ type: "event" as const, id: claimId, label: `${escalations.length} escalation candidate(s)` }] };
    }

    case "draft_claim_appeal": {
      const disputeId = typeof args.disputeId === "string" ? args.disputeId : null;
      if (disputeId) {
        const dispute = await prisma.claimDispute.findFirst({ where: { id: disputeId, claimId } });
        if (!dispute) return { ok: false, citations: [], error: "Dispute not found on this claim" };
      }
      const content = String(args.content ?? "").trim();
      if (!content) return { ok: false, citations: [], error: "content is required" };
      const draft = await createAppealDraft({ claimId, disputeId, content, createdBy: "user" });
      return {
        ok: true,
        data: { draftId: draft.id, version: draft.version, note: "Appeal draft saved for your review. It is never submitted automatically." },
        citations: [{ type: "dispute" as const, id: disputeId ?? claimId, label: `Appeal draft v${draft.version}` }],
      };
    }
  }
}
