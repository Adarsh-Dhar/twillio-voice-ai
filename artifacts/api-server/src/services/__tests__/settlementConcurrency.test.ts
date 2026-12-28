import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@workspace/db-prisma";
import { saveSettlementLineItems } from "../disputes/disputeService";

const runId = `t-settle-${Date.now()}`;
const created = { accounts: [] as string[], claims: [] as string[], disputes: [] as string[] };
let seq = 0;

async function fixture() {
  const id = `${runId}-${++seq}`;
  const owner = await prisma.account.create({ data: { email: `${id}-o@example.com`, name: "Owner" } });
  const insurer = await prisma.account.create({
    data: { email: `${id}-i@example.com`, name: "Insurer", isService: true, ownerId: owner.id },
  });
  const claim = await prisma.claim.create({
    data: { ownerId: owner.id, contactId: insurer.id, claimAmount: "12000.00", settlementAmount: "9000.00" },
  });
  created.accounts.push(owner.id, insurer.id);
  created.claims.push(claim.id);
  return { owner, insurer, claim };
}

afterAll(async () => {
  await prisma.settlementLineItem.deleteMany({ where: { disputeId: { in: created.disputes } } });
  await prisma.claimDispute.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimEvent.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claim.deleteMany({ where: { id: { in: created.claims } } });
  await prisma.account.deleteMany({ where: { id: { in: created.accounts } } });
});

describe("settlement version concurrency", () => {
  it("creates different comparison versions concurrently", async () => {
    const { claim } = await fixture();

    const dispute = await prisma.claimDispute.create({
      data: {
        claimId: claim.id,
        type: "partial_settlement",
        status: "open",
      },
    });
    created.disputes.push(dispute.id);

    const firstItems = [
      {
        description: "Hospital charges",
        claimedAmount: "10000.00",
        approvedAmount: "8000.00",
      },
      {
        description: "Medicines",
        claimedAmount: "2000.00",
        approvedAmount: "1000.00",
      },
    ];

    const secondItems = [
      {
        description: "Hospital charges",
        claimedAmount: "10000.00",
        approvedAmount: "9000.00",
      },
    ];

    await Promise.all([
      saveSettlementLineItems(dispute.id, claim.id, firstItems),
      saveSettlementLineItems(dispute.id, claim.id, secondItems),
    ]);

    const rows = await prisma.settlementLineItem.findMany({
      where: { disputeId: dispute.id },
      orderBy: [
        { comparisonVersion: "asc" },
        { createdAt: "asc" },
      ],
    });

    // Which save wins the latest version is nondeterministic; assert on the
    // set of versions and per-version row counts instead of commit order.
    const versions = [
      ...new Set(rows.map((r) => r.comparisonVersion)),
    ].sort();

    expect(versions).toEqual([1, 2]);
    expect(rows).toHaveLength(3);

    const countsByVersion = versions
      .map((v) => rows.filter((r) => r.comparisonVersion === v).length)
      .sort();

    expect(countsByVersion).toEqual([1, 2]);

    // Exactly one version is current, and all of its rows are flagged current.
    const currentVersions = [
      ...new Set(rows.filter((r) => r.isCurrent).map((r) => r.comparisonVersion)),
    ];

    expect(currentVersions).toHaveLength(1);
    expect(
      rows.filter((r) => r.isCurrent).length
    ).toBe(rows.filter((r) => r.comparisonVersion === currentVersions[0]).length);
  });
});
