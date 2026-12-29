import { prisma } from "@workspace/db-prisma";
import { isClaimTool, CONSEQUENTIAL_TOOLS, type ClaimToolName } from "./claimTools";
import { proposeClaimAction } from "../actions/actionService";
import { createAppealDraft } from "../disputes/appealVersioning";
import { computeSettlement } from "../disputes/settlementCalculator";
import { assessClaimCoverage } from "../policies/policyApplicability";
import { comparePolicyVersions } from "../policies/policyComparator";
import { getLatestAssessment, runReadinessAssessment } from "../readiness/readinessEngine";
import { getClaimCapabilities } from "../integrations/integrationManager";
import { getPartyResponsibilities } from "../coordination/partyDirectory";
import { getCoordinationTimeline } from "../coordination/coordinationTimeline";
import { listDocumentRequests, createDocumentRequest, shareDocumentRequest } from "../coordination/documentRequests";
import { executeCoordinationPlan } from "../coordination/coordinationExecutor";
import { placeFollowUpCall } from "../actions/autoCallService";
import { getWorkflowStatus, getWorkflowHistory } from "../workflows/workflowHistory";
import { findEscalations, prepareEscalations } from "../workflows/escalationEngine";
import { findBenchmarks } from "../valuation/benchmarkRetriever";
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

/**
 * Executes an allowlisted copilot tool. claimId/ownerId scoping is enforced by callers + queries.
 * Consequential tools additionally require `execution.pendingActionId` pointing at a
 * ClaimCopilotPendingAction that was approved by the owner — they can never run directly.
 */
export async function executeClaimTool(
  tool: string,
  args: Record<string, unknown>,
  ctx: ClaimContext,
  ownerId: string,
  execution?: { pendingActionId?: string | null },
): Promise<ToolResult> {
  if (!isClaimTool(tool)) return { ok: false, citations: [], error: `Unknown tool: ${tool}` };
  const name = tool as ClaimToolName;
  const claimId = ctx.claim.id;

  if (CONSEQUENTIAL_TOOLS.has(name)) {
    const pendingActionId = execution?.pendingActionId;
    const approved = pendingActionId
      ? await prisma.claimCopilotPendingAction.findFirst({
          where: {
            id: pendingActionId,
            claimId,
            ownerId,
            toolName: name,
            status: { in: ["approved", "executing"] },
          },
          select: { id: true },
        })
      : null;
    if (!approved) {
      return {
        ok: false,
        citations: [],
        error: `Tool ${name} performs a real-world action and requires an approved pending action`,
      };
    }
  }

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

    case "get_external_claim_status": {
      const refs = await prisma.externalClaimReference.findMany({
        where: { claimId },
        include: { integration: { select: { id: true, adapterKey: true, integrationType: true, status: true } } },
        orderBy: { updatedAt: "desc" },
      });
      return {
        ok: true,
        data: refs.length ? refs : { references: [], note: "No external claim references — the claim has not been synchronized with an insurer integration" },
        citations: refs.slice(0, 5).map((r) => ({ type: "party" as const, id: r.id, label: `External ref ${r.externalClaimId} (${r.externalStatus ?? "unknown"})` })),
      };
    }

    case "get_workflow_history": {
      const history = await getWorkflowHistory(claimId);
      return {
        ok: true,
        data: history,
        citations: [{ type: "event" as const, id: claimId, label: `${history.instances.length} workflow instance(s)` }],
      };
    }

    case "get_sla_deadlines": {
      const clocks = await prisma.sLAClock.findMany({
        where: { claimId, status: { in: ["running", "paused", "breached"] } },
        orderBy: { dueAt: "asc" },
        take: 50,
      });
      return {
        ok: true,
        data: clocks,
        citations: clocks.slice(0, 10).map((c) => ({ type: "event" as const, id: c.id, label: `SLA: ${c.label ?? "step"} — ${c.status} (due ${c.dueAt.toISOString()})` })),
      };
    }

    case "recommend_next_action": {
      // Deterministic recommendation from actual claim state — read-only.
      const [latest, escalations, overdue, requests] = await Promise.all([
        getLatestAssessment(claimId),
        findEscalations(claimId),
        prisma.claimAction.findMany({
          where: { claimId, status: { in: ["proposed", "active", "blocked"] }, OR: [{ dueAt: { lt: new Date() } }, { dueAt: null }] },
          orderBy: { dueAt: "asc" },
          take: 10,
        }),
        prisma.documentRequest.findMany({
          where: { claimId, status: { in: ["pending", "shared"] } },
          orderBy: { dueAt: "asc" },
          take: 10,
        }),
      ]);
      const suggestions: { action: string; reason: string; source: string }[] = [];
      if (latest && latest.blockerCount > 0) {
        suggestions.push({ action: "resolve_readiness_blockers", reason: `${latest.blockerCount} readiness blocker(s) on assessment v${latest.assessmentVersion}`, source: `assessment:${latest.id}` });
      }
      for (const e of escalations.slice(0, 3)) {
        suggestions.push({ action: e.kind === "sla_breach" ? "escalate_sla_breach" : "follow_up_deadline", reason: e.title, source: "escalation_engine" });
      }
      if (overdue.length > 0) {
        suggestions.push({ action: "complete_overdue_actions", reason: `${overdue.length} open action(s) past due or undated`, source: "claim_actions" });
      }
      if (requests.length > 0) {
        suggestions.push({ action: "chase_document_requests", reason: `${requests.length} document request(s) still awaiting external upload`, source: "document_requests" });
      }
      if (suggestions.length === 0) {
        suggestions.push({ action: "none", reason: "No blockers, breaches or overdue items detected — the claim is on track.", source: "claim_state" });
      }
      return {
        ok: true,
        data: { suggestions, readinessStatus: latest?.readinessStatus ?? null },
        citations: [
          ...(latest ? [{ type: "event" as const, id: latest.id, label: `Readiness v${latest.assessmentVersion}` }] : []),
          ...overdue.slice(0, 3).map((a) => ({ type: "action" as const, id: a.id, label: a.title })),
        ],
      };
    }

    case "get_valuation_benchmarks": {
      const procedureCode = typeof args.procedureCode === "string" ? args.procedureCode : null;
      if (procedureCode) {
        const benchmarks = await findBenchmarks({ procedureCode });
        return {
          ok: true,
          data: { procedureCode, benchmarks, note: "Only approved, in-date authoritative datasets are returned." },
          citations: benchmarks.slice(0, 5).map((b, i) => ({ type: "policy" as const, id: `bench-${i}`, label: `Benchmark ${b.procedureCode} — ${b.source} (${b.sourceReliability})` })),
        };
      }
      const run = await prisma.valuationRun.findFirst({
        where: { claimId, status: "completed" },
        orderBy: { createdAt: "desc" },
      });
      const result = (run?.result ?? null) as { items?: { benchmarks?: unknown[] }[] } | null;
      const benchmarks = (result?.items ?? []).flatMap((i) => i.benchmarks ?? []);
      return {
        ok: true,
        data: {
          valuationRunId: run?.id ?? null,
          benchmarks: benchmarks.slice(0, 20),
          note: run ? "Benchmarks attached to the latest valuation run." : "No completed valuation run yet — pass {\"procedureCode\": \"...\"} to query benchmarks directly.",
        },
        citations: run ? [{ type: "event" as const, id: run.id, label: "Latest valuation run" }] : [],
      };
    }

    case "get_party_responsibilities": {
      const responsibilities = await getPartyResponsibilities(claimId);
      return {
        ok: true,
        data: responsibilities,
        citations: responsibilities.slice(0, 10).map((p) => ({ type: "party" as const, id: p.partyId, label: `${p.role}: ${p.name}` })),
      };
    }

    case "list_document_requests":
    case "get_document_requests": {
      const requests = await listDocumentRequests(claimId);
      return {
        ok: true,
        data: requests,
        citations: requests.slice(0, 10).map((r) => ({ type: "evidence" as const, id: r.id, label: `Request: ${r.title} (${r.status})` })),
      };
    }

    case "get_coordination_status": {
      const [timeline, responsibilities, requests] = await Promise.all([
        getCoordinationTimeline(claimId, 25),
        getPartyResponsibilities(claimId),
        listDocumentRequests(claimId),
      ]);
      return {
        ok: true,
        data: { timeline, responsibilities, openRequests: requests.filter((r) => ["pending", "shared"].includes(r.status)) },
        citations: timeline.slice(0, 10).map((t) => ({ type: "event" as const, id: t.id, label: t.label })),
      };
    }

    case "prepare_escalation": {
      const result = await prepareEscalations(claimId, ownerId);
      return {
        ok: true,
        data: { proposed: result.proposed, candidates: result.candidates, note: "Escalation actions were proposed for your approval — nothing was sent externally." },
        citations: [{ type: "event" as const, id: claimId, label: `${result.proposed} escalation action(s) proposed` }],
      };
    }

    case "prepare_document_request": {
      const title = String(args.title ?? "").trim();
      if (!title) return { ok: false, citations: [], error: "title is required" };
      const partyId = typeof args.partyId === "string" ? args.partyId : null;
      if (partyId) {
        const party = await prisma.claimParty.findFirst({ where: { id: partyId, claimId } });
        if (!party) return { ok: false, citations: [], error: "Party not found on this claim" };
      }
      const dueAt = typeof args.dueAt === "string" && !Number.isNaN(new Date(args.dueAt).getTime()) ? new Date(args.dueAt) : null;
      const request = await createDocumentRequest({
        claimId,
        partyId,
        title: title.slice(0, 300),
        description: typeof args.description === "string" ? args.description.slice(0, 5000) : null,
        documentType: typeof args.documentType === "string" ? args.documentType : null,
        dueAt,
        requestedBy: ownerId,
      });
      return {
        ok: true,
        data: { requestId: request.id, status: request.status, note: "Document request created. Generate a secure share link from the Coordination tab to send it." },
        citations: [{ type: "evidence" as const, id: request.id, label: `Request: ${request.title}` }],
      };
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

    case "initiate_claim_call": {
      const partyId = typeof args.partyId === "string" ? args.partyId : null;
      if (partyId) {
        const party = await prisma.claimParty.findFirst({ where: { id: partyId, claimId }, select: { id: true } });
        if (!party) return { ok: false, citations: [], error: "Party not found on this claim" };
      }
      const result = await placeFollowUpCall({
        claimId,
        ownerId,
        partyId,
        source: "copilot",
        ivr: typeof args.ivr === "string" ? args.ivr : undefined,
        language: typeof args.language === "string" ? args.language : undefined,
        idempotencyKey: execution?.pendingActionId ? `copilot-pending:${execution.pendingActionId}` : undefined,
      });
      if (!result.ok) {
        // A call that was not placed is a FAILED action, not a success — the
        // pending-action record must never show "executed" for a skipped dial
        // (auto calls disabled, quiet hours, budget exhausted, party denied).
        return {
          ok: false,
          error: `Call not placed: ${result.reason ?? "unknown reason"}`,
          citations: [],
        };
      }
      return {
        ok: true,
        data: {
          callPlaced: true,
          callSid: result.sid,
          note: "Call placed through the consent-first Twilio flow. The transcript and outcome will appear on the claim timeline.",
        },
        citations: [{ type: "event" as const, id: claimId, label: "Follow-up call placed" }],
      };
    }

    case "send_document_request": {
      const title = String(args.title ?? "").trim();
      if (!title) return { ok: false, citations: [], error: "title is required" };
      const partyId = typeof args.partyId === "string" ? args.partyId : null;
      if (partyId) {
        const party = await prisma.claimParty.findFirst({ where: { id: partyId, claimId } });
        if (!party) return { ok: false, citations: [], error: "Party not found on this claim" };
      }
      const dueAt = typeof args.dueAt === "string" && !Number.isNaN(new Date(args.dueAt).getTime()) ? new Date(args.dueAt) : null;
      const trimmedTitle = title.slice(0, 300);

      // Reuse an identical open request instead of duplicating it.
      let request = await prisma.documentRequest.findFirst({
        where: { claimId, title: trimmedTitle, partyId, status: { in: ["pending", "shared"] } },
      });
      if (!request) {
        request = await createDocumentRequest({
          claimId,
          partyId,
          title: trimmedTitle,
          description: typeof args.description === "string" ? args.description.slice(0, 5000) : null,
          documentType: typeof args.documentType === "string" ? args.documentType : null,
          dueAt,
          requestedBy: ownerId,
        });
      }

      if (request.status !== "pending") {
        return {
          ok: true,
          data: { requestId: request.id, status: request.status, note: "An open request already exists for this item." },
          citations: [{ type: "evidence" as const, id: request.id, label: `Request: ${request.title} (${request.status})` }],
        };
      }

      const shared = await shareDocumentRequest({ claimId, requestId: request.id }).catch(() => null);
      if (!shared) {
        return {
          ok: true,
          data: { requestId: request.id, status: request.status, note: "Request created, but the secure link could not be generated. Create it from the Coordination tab." },
          citations: [{ type: "evidence" as const, id: request.id, label: `Request: ${request.title}` }],
        };
      }

      // Attempt external delivery on channels the party explicitly permits.
      // The raw share token is only placed in the outbound message — never stored.
      const { deliverOnPermittedChannels } = await import("../coordination/documentRequestDelivery");
      const deliveries = request.partyId
        ? await deliverOnPermittedChannels({
            requestId: request.id,
            claimId,
            partyId: request.partyId,
            shareUrl: shared.url,
            shareId: shared.share.id,
            ownerId,
          })
        : [];
      const delivered = deliveries.filter((d) => d.ok);
      const permitted = deliveries.filter((d) => !d.reason?.includes("not authorized"));

      await prisma.claimEvent.create({
        data: {
          claimId,
          type: "system",
          summary: `Secure upload link created for: ${request.title}`,
          data: { source: "copilot", documentRequestId: request.id, partyId: request.partyId, shareId: shared.share.id },
        },
      }).catch(() => {});
      return {
        ok: true,
        data: {
          requestId: request.id,
          status: "shared",
          shareUrl: shared.url,
          deliveries,
          note: delivered.length
            ? `Secure upload link created and sent via ${delivered.map((d) => d.channel).join(" and ")} to the party.`
            : permitted.length
              ? "Secure upload link created. Delivery was attempted but did not succeed — share the link manually."
              : "Secure upload link created, but the party has not authorized email or SMS contact. Share the link manually — it grants upload access to this request only and expires automatically.",
        },
        citations: [{ type: "evidence" as const, id: request.id, label: `Request: ${request.title} (link created)` }],
      };
    }

    case "schedule_claim_follow_up": {
      const partyId = typeof args.partyId === "string" ? args.partyId : null;
      if (partyId) {
        const party = await prisma.claimParty.findFirst({ where: { id: partyId, claimId }, select: { id: true } });
        if (!party) return { ok: false, citations: [], error: "Party not found on this claim" };
      }
      const dueAt =
        typeof args.dueAt === "string" && !Number.isNaN(new Date(args.dueAt).getTime())
          ? new Date(args.dueAt)
          : new Date(Date.now() + 24 * 3600_000);
      const title = (typeof args.title === "string" && args.title.trim() ? args.title.trim() : `Follow up on claim ${ctx.claim.claimNumber ?? claimId}`).slice(0, 300);

      let responsiblePartyId = partyId;
      if (!responsiblePartyId) {
        const party = await prisma.claimParty.findFirst({
          where: { claimId, role: { in: ["insurer", "tpa"] } },
          orderBy: { createdAt: "asc" },
          select: { id: true },
        });
        responsiblePartyId = party?.id ?? null;
      }

      const { action, created } = await proposeClaimAction({
        claimId,
        title,
        description: typeof args.description === "string" ? args.description.slice(0, 2000) : null,
        category: "insurer_follow_up",
        responsiblePartyId,
        dueAt,
        requiresApproval: false,
        sourceType: "system",
        sourceId: `followup:${dueAt.toISOString().slice(0, 10)}`,
        actorId: ownerId,
      });
      return {
        ok: true,
        data: {
          actionId: action.id,
          status: action.status,
          created,
          note: created
            ? "Follow-up scheduled. At the next reminder the system will attempt an automatic call to the responsible party within configured limits (consent, allowlist, daily budgets, quiet hours)."
            : "An identical follow-up already exists for this claim.",
        },
        citations: [{ type: "action" as const, id: action.id, label: action.title }],
      };
    }

    case "coordinate_claim": {
      // The approved pendingActionId is passed through so an individually
      // approved copilot action can run its one-time plan even when the
      // background auto-coordination flag is off. executeCoordinationPlan
      // re-validates the approval and reports `blocked` if it does not hold.
      const result = await executeCoordinationPlan(claimId, {
        minRequestAgeMinutes: 0,
        approvedAction: execution?.pendingActionId
          ? { pendingActionId: execution.pendingActionId, ownerId }
          : undefined,
      });
      if (result.blocked) {
        return { ok: false, citations: [], error: result.blocked };
      }
      return {
        ok: true,
        data: {
          ...result,
          note: "Executed the coordination plan within configured limits. Secure links are recorded on the claim timeline; follow-up calls still respect call budgets and quiet hours.",
        },
        citations: [
          ...result.shared.slice(0, 5).map((s) => ({ type: "evidence" as const, id: s.requestId, label: `Shared: ${s.title}` })),
          ...result.followUpsScheduled.slice(0, 5).map((f) => ({ type: "action" as const, id: f.actionId, label: f.title })),
        ],
      };
    }
  }
}
