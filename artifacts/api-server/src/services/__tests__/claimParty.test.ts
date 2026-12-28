import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@workspace/db-prisma";
import { parsePartyInput, createParty, updateParty, deleteParty, listParties } from "../parties/partyService";
import { resolveCallTarget } from "../parties/partyResolution";
import { canContactParty } from "../parties/partyPermissions";

const runId = `t-party-${Date.now()}`;
const created = { accounts: [] as string[], claims: [] as string[] };
let seq = 0;

async function fixture() {
  const id = `${runId}-${++seq}`;
  const owner = await prisma.account.create({ data: { email: `${id}-o@example.com`, name: "Owner" } });
  const insurer = await prisma.account.create({
    data: { email: `${id}-i@example.com`, name: "Insurer", isService: true, ownerId: owner.id, phone: "+14155550111" },
  });
  const other = await prisma.account.create({ data: { email: `${id}-x@example.com`, name: "Other", ownerId: owner.id } });
  const stranger = await prisma.account.create({ data: { email: `${id}-s@example.com`, name: "Stranger" } });
  const claim = await prisma.claim.create({ data: { ownerId: owner.id, contactId: insurer.id } });
  created.accounts.push(owner.id, insurer.id, other.id, stranger.id);
  created.claims.push(claim.id);
  return { owner, insurer, other, stranger, claim };
}

afterAll(async () => {
  await prisma.claimParty.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimEvent.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claim.deleteMany({ where: { id: { in: created.claims } } });
  await prisma.account.deleteMany({ where: { id: { in: created.accounts } } });
});

describe("claim parties", () => {
  it("creates and lists parties with validated roles", async () => {
    const { owner, claim } = await fixture();
    const bad = parsePartyInput({ role: "alien", name: "X" });
    expect(bad.error).toBeTruthy();
    const good = parsePartyInput({ role: "hospital", name: "City Hospital", phone: "+14155550123" });
    expect(good.error).toBeUndefined();
    const party = await createParty(claim.id, owner.id, good.data);
    expect("error" in party).toBe(false);
    const list = await listParties(claim.id);
    expect(list.some((p) => p.name === "City Hospital")).toBe(true);
  });

  it("rejects contactIds not owned by the policyholder", async () => {
    const { owner, claim, stranger } = await fixture();
    const result = await createParty(claim.id, owner.id, {
      role: "tpa", name: "TPA", contactId: stranger.id,
    });
    expect("error" in result).toBe(true);
  });

  it("resolveCallTarget enforces party ownership, contact ownership and communication flag", async () => {
    const { owner, claim, insurer } = await fixture();
    const party = await createParty(claim.id, owner.id, {
      role: "insurer", name: "Insurer", contactId: insurer.id, communicationAllowed: true,
    });
    if ("error" in party) throw new Error("setup failed");

    const ok = await resolveCallTarget(claim.id, owner.id, party.id);
    expect(ok.target?.phone).toBe("+14155550111");
    expect(ok.target?.contactId).toBe(insurer.id);

    // Wrong claim -> 404
    const { claim: otherClaim } = await fixture();
    const wrong = await resolveCallTarget(otherClaim.id, owner.id, party.id);
    expect(wrong.status).toBe(404);

    // Communication not allowed -> 400
    await prisma.claimParty.update({ where: { id: party.id }, data: { communicationAllowed: false } });
    const denied = await resolveCallTarget(claim.id, owner.id, party.id);
    expect(denied.status).toBe(400);
    expect(canContactParty({ communicationAllowed: false, phone: "+14155550111", contact: null }).ok).toBe(false);
  });

  it("updates and deletes parties", async () => {
    const { owner, claim } = await fixture();
    const party = await createParty(claim.id, owner.id, { role: "doctor", name: "Dr A" });
    if ("error" in party) throw new Error("setup failed");
    const updated = await updateParty(party.id, claim.id, owner.id, { name: "Dr B", communicationAllowed: true });
    expect(updated && !("error" in updated) && updated.name).toBe("Dr B");
    expect(await deleteParty(party.id, claim.id)).toBe(true);
    expect(await deleteParty(party.id, claim.id)).toBe(false);
  });
});
