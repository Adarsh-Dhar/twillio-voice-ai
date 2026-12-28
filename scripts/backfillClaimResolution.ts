/**
 * Backfill script for the claim resolution engine.
 *
 * Converts legacy Claim fields into the new structured models:
 *  1. Claim.nextAction / nextActionDate -> ClaimAction
 *  2. Claim.missingDocuments (and analysis.missingDocuments) -> ClaimEvidenceRequirement
 *  3. Insurer contact -> ClaimParty (role "insurer")
 *  4. Shared (ownerId, contactId, policyNumber) -> InsurancePolicy, linked on Claim.policyId
 *  5. analysis.appealDraft / appealDraftAi -> AppealDraft version 1
 *
 * Idempotent: safe to run multiple times. Never deletes or modifies legacy fields.
 *
 * Usage: npx tsx scripts/backfillClaimResolution.ts
 */

import "dotenv/config";
import { prisma } from "@workspace/db-prisma";

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Split unstructured missing-document text conservatively: only on explicit line/bullet boundaries. */
function splitMissingDocuments(raw: string): string[] {
  const lines = raw
    .split(/\r?\n+/)
    .map((l) => l.replace(/^[-*•\d.)\s]+/, "").trim())
    .filter((l) => l.length > 0 && l.length <= 200);
  // Only treat as a list when every line is short and there is more than one.
  if (lines.length > 1 && lines.every((l) => l.length <= 120)) return lines;
  return [raw.trim()].filter(Boolean);
}

async function main() {
  console.log("Starting claim resolution backfill...");

  const claims = await prisma.claim.findMany({
    include: { contact: { select: { id: true, name: true, business: true } } },
  });
  console.log(`Found ${claims.length} claims`);

  let actions = 0;
  let evidence = 0;
  let parties = 0;
  let policies = 0;
  let appeals = 0;

  for (const claim of claims) {
    // 1. Legacy next action -> ClaimAction
    const nextAction = typeof claim.nextAction === "string" ? claim.nextAction.trim() : "";
    if (nextAction) {
      const dedupeKey = `backfill:nextaction:${claim.id}`;
      const existing = await prisma.claimAction.findUnique({ where: { dedupeKey } });
      if (!existing) {
        const dueAt = parseDate(claim.nextActionDate);
        await prisma.claimAction.create({
          data: {
            claimId: claim.id,
            category: "other",
            title: nextAction.slice(0, 500),
            status: claim.archivedAt ? "completed" : "active",
            requiresApproval: false,
            approvedAt: new Date(),
            dueAt,
            dedupeKey,
            description: "Backfilled from legacy Claim.nextAction",
          },
        });
        actions++;
      }
    }

    // 2. Missing documents -> ClaimEvidenceRequirement
    const analysis = (claim.analysis ?? {}) as Record<string, unknown>;
    const analysisMissing = Array.isArray(analysis.missingDocuments)
      ? (analysis.missingDocuments as unknown[]).filter((m): m is string => typeof m === "string" && m.trim().length > 0)
      : [];
    const missingItems =
      analysisMissing.length > 0
        ? analysisMissing.map((m) => m.trim())
        : typeof claim.missingDocuments === "string" && claim.missingDocuments.trim()
          ? splitMissingDocuments(claim.missingDocuments)
          : [];

    for (let i = 0; i < missingItems.length; i++) {
      const code = `legacy_missing_${i}`;
      const existing = await prisma.claimEvidenceRequirement.findFirst({
        where: { claimId: claim.id, code },
      });
      if (existing) continue;
      const title = missingItems[i].slice(0, 300);
      await prisma.claimEvidenceRequirement.create({
        data: {
          claimId: claim.id,
          code,
          title,
          description: missingItems[i] === title ? null : missingItems[i],
          status: "missing",
          source: "backfill",
        },
      });
      evidence++;
    }

    // 3. Insurer ClaimParty from the claim's insurer contact
    const insurerParty = await prisma.claimParty.findFirst({
      where: { claimId: claim.id, role: "insurer", contactId: claim.contactId },
    });
    if (!insurerParty) {
      await prisma.claimParty.create({
        data: {
          claimId: claim.id,
          role: "insurer",
          name: claim.contact.business ?? claim.contact.name ?? "Insurance company",
          organization: claim.contact.business ?? null,
          contactId: claim.contactId,
          phone: claim.representative ?? null,
          communicationAllowed: true,
        },
      });
      parties++;
    }

    // 4. InsurancePolicy for claims sharing owner + insurer contact + policy number
    const policyNumber = typeof claim.policyNumber === "string" ? claim.policyNumber.trim() : "";
    if (policyNumber && !claim.policyId) {
      let policy = await prisma.insurancePolicy.findFirst({
        where: { ownerId: claim.ownerId, insurerContactId: claim.contactId, policyNumber },
      });
      if (!policy) {
        try {
          policy = await prisma.insurancePolicy.create({
            data: {
              ownerId: claim.ownerId,
              insurerContactId: claim.contactId,
              policyNumber,
              policyholderName: claim.policyholder ?? null,
              status: "active",
            },
          });
          policies++;
        } catch {
          // Unique race or invalid owner/insurer reference — skip this claim.
          policy = await prisma.insurancePolicy.findFirst({
            where: { ownerId: claim.ownerId, insurerContactId: claim.contactId, policyNumber },
          });
        }
      }
      if (policy) {
        await prisma.claim.update({ where: { id: claim.id }, data: { policyId: policy.id } });
      }
    }

    // 5. Existing appeal draft -> AppealDraft v1
    const hasAppealDraft =
      typeof analysis.appealDraft === "string" && analysis.appealDraft.trim().length > 0;
    const hasAppealAi =
      typeof analysis.appealDraftAi === "string" && analysis.appealDraftAi.trim().length > 0;
    if (hasAppealDraft || hasAppealAi) {
      const existingDraft = await prisma.appealDraft.findFirst({
        where: { claimId: claim.id, disputeId: null },
        orderBy: { version: "desc" },
      });
      if (!existingDraft) {
        const content =
          (typeof analysis.appealDraft === "string" && analysis.appealDraft.trim()) ||
          (analysis.appealDraftAi as string);
        await prisma.appealDraft.create({
          data: {
            claimId: claim.id,
            disputeId: null,
            version: 1,
            content: content.slice(0, 50000),
            createdBy: analysis.appealDraftEdited === true ? "user" : "ai",
            status: "draft",
          },
        });
        appeals++;
      }
    }
  }

  console.log(
    `Backfill complete: ${actions} actions, ${evidence} evidence requirements, ` +
      `${parties} parties, ${policies} policies, ${appeals} appeal drafts`
  );
}

main()
  .catch((err) => {
    console.error("Backfill failed:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
