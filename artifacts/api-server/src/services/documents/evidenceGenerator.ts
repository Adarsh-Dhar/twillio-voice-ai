import { prisma } from "@workspace/db-prisma";
import { createHash } from "crypto";

/**
 * Turns AI-proposed missing-document strings into ClaimEvidenceRequirement rows.
 * Idempotent via a deterministic code derived from the requirement text.
 */
export async function generateEvidenceRequirements(opts: {
  claimId: string;
  missingDocuments: string[];
}): Promise<number> {
  let created = 0;
  for (const item of opts.missingDocuments.slice(0, 50)) {
    const title = item.trim().slice(0, 300);
    if (!title) continue;
    const hash = createHash("sha1").update(title.toLowerCase()).digest("hex").slice(0, 12);
    const code = `ai_missing_${hash}`;
    const existing = await prisma.claimEvidenceRequirement.findFirst({
      where: { claimId: opts.claimId, code },
    });
    if (existing) continue;
    await prisma.claimEvidenceRequirement.create({
      data: {
        claimId: opts.claimId,
        code,
        title,
        status: "missing",
        source: "ai_proposed",
      },
    });
    created++;
  }
  return created;
}
