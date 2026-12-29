import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@workspace/db-prisma";
import {
  deliverDocumentRequest,
  deliverOnPermittedChannels,
  documentDeliveryEnabled,
  listRequestDeliveries,
} from "../coordination/documentRequestDelivery";
import { createExternalShare } from "../coordination/secureSharing";
import { createDocumentRequest } from "../coordination/documentRequests";

const runId = `t-delivery-${Date.now()}`;
const created = { accounts: [] as string[], claims: [] as string[] };
let seq = 0;
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  "CLAIM_DOCUMENT_DELIVERY_ENABLED",
  "PUBLIC_BASE_URL",
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_SMS_FROM_NUMBER",
  "RESEND_API_KEY",
  "RESEND_FROM_EMAIL",
];

const fetchMock = vi.fn();

async function fixture(opts: { emailAllowed?: boolean; smsAllowed?: boolean } = {}) {
  const id = `${runId}-${++seq}`;
  const owner = await prisma.account.create({ data: { email: `${id}-o@example.com`, name: "Owner" } });
  const insurer = await prisma.account.create({
    data: { email: `${id}-i@example.com`, name: "Insurer", isService: true, ownerId: owner.id },
  });
  const claim = await prisma.claim.create({ data: { ownerId: owner.id, contactId: insurer.id } });
  const party = await prisma.claimParty.create({
    data: {
      claimId: claim.id,
      name: "Hospital Billing",
      role: "provider",
      email: `${id}-billing@hospital.example.com`,
      phone: "+15557654321",
      communicationAllowed: true,
      emailAllowed: opts.emailAllowed ?? true,
      smsAllowed: opts.smsAllowed ?? true,
    },
  });
  const request = await createDocumentRequest({
    claimId: claim.id, partyId: party.id, title: "Itemized bill", documentType: "bill", requestedBy: owner.id,
  });
  const share = await createExternalShare({
    claimId: claim.id, partyId: party.id, resourceType: "document_request", resourceId: request.id,
    permissions: "upload", createdBy: owner.id,
  });
  created.accounts.push(owner.id, insurer.id);
  created.claims.push(claim.id);
  return { owner, claim, party, request, share };
}

function okResponse(body: Record<string, unknown>) {
  return { ok: true, status: 200, json: async () => body } as Response;
}

beforeAll(() => {
  vi.stubGlobal("fetch", fetchMock);
});

beforeEach(() => {
  for (const k of ENV_KEYS) {
    if (!(k in savedEnv)) savedEnv[k] = process.env[k];
    delete process.env[k];
  }
  process.env.CLAIM_DOCUMENT_DELIVERY_ENABLED = "true";
  process.env.PUBLIC_BASE_URL = "https://claimmate.example.com";
  process.env.TWILIO_ACCOUNT_SID = "ACtest";
  process.env.TWILIO_AUTH_TOKEN = "test-token";
  process.env.TWILIO_SMS_FROM_NUMBER = "+15550001111";
  process.env.RESEND_API_KEY = "re_test";
  process.env.RESEND_FROM_EMAIL = "claims@claimmate.example.com";
  fetchMock.mockReset();
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await prisma.documentRequestDelivery.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.externalShare.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.documentRequest.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimParty.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claimEvent.deleteMany({ where: { claimId: { in: created.claims } } });
  await prisma.claim.deleteMany({ where: { id: { in: created.claims } } });
  await prisma.account.deleteMany({ where: { id: { in: created.accounts } } });
});

describe("document delivery feature flag", () => {
  it("is disabled unless CLAIM_DOCUMENT_DELIVERY_ENABLED=true", () => {
    delete process.env.CLAIM_DOCUMENT_DELIVERY_ENABLED;
    expect(documentDeliveryEnabled()).toBe(false);
    process.env.CLAIM_DOCUMENT_DELIVERY_ENABLED = "true";
    expect(documentDeliveryEnabled()).toBe(true);
  });
});

describe("deliverDocumentRequest", () => {
  it("sends an email via Resend and records provider id + masked recipient", async () => {
    const { owner, claim, party, request, share } = await fixture();
    fetchMock.mockResolvedValue(okResponse({ id: "re_msg_123" }));

    const res = await deliverDocumentRequest({
      requestId: request.id, claimId: claim.id, partyId: party.id,
      shareUrl: share.url, shareId: share.share.id, channel: "email", ownerId: owner.id,
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe("sent");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    const body = JSON.parse(String(init.body));
    expect(body.to).toEqual([party.email]);
    expect(String(body.text)).toContain("https://claimmate.example.com/share/");
    // The raw token never appears in stored delivery rows.
    const row = await prisma.documentRequestDelivery.findUnique({ where: { id: res.deliveryId! } });
    expect(row?.providerMessageId).toBe("re_msg_123");
    expect(row?.status).toBe("sent");
    expect(row?.recipientMasked).not.toContain(party.email);
    expect(JSON.stringify(row)).not.toContain(share.token);
  });

  it("sends an SMS via Twilio Messaging", async () => {
    const { owner, claim, party, request, share } = await fixture();
    fetchMock.mockResolvedValue(okResponse({ sid: "SM_test_123" }));

    const res = await deliverDocumentRequest({
      requestId: request.id, claimId: claim.id, partyId: party.id,
      shareUrl: share.url, shareId: share.share.id, channel: "sms", ownerId: owner.id,
    });
    expect(res.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("api.twilio.com");
    expect(String(init.body)).toContain("To=%2B15557654321");
    const row = await prisma.documentRequestDelivery.findUnique({ where: { id: res.deliveryId! } });
    expect(row?.providerMessageId).toBe("SM_test_123");
    expect(row?.channel).toBe("sms");
  });

  it("denies delivery when the party has not authorized the channel", async () => {
    const { claim, party, request, share } = await fixture({ emailAllowed: false, smsAllowed: false });
    const email = await deliverDocumentRequest({
      requestId: request.id, claimId: claim.id, partyId: party.id,
      shareUrl: share.url, shareId: share.share.id, channel: "email",
    });
    expect(email.ok).toBe(false);
    expect(email.reason).toMatch(/not authorized/);
    const sms = await deliverDocumentRequest({
      requestId: request.id, claimId: claim.id, partyId: party.id,
      shareUrl: share.url, shareId: share.share.id, channel: "sms",
    });
    expect(sms.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await prisma.documentRequestDelivery.count({ where: { requestId: request.id } })).toBe(0);
  });

  it("returns disabled without provider credentials configured", async () => {
    delete process.env.CLAIM_DOCUMENT_DELIVERY_ENABLED;
    const { claim, party, request, share } = await fixture();
    const res = await deliverDocumentRequest({
      requestId: request.id, claimId: claim.id, partyId: party.id,
      shareUrl: share.url, shareId: share.share.id, channel: "email",
    });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/disabled/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails cleanly on missing provider credentials", async () => {
    delete process.env.RESEND_API_KEY;
    const { claim, party, request, share } = await fixture();
    const res = await deliverDocumentRequest({
      requestId: request.id, claimId: claim.id, partyId: party.id,
      shareUrl: share.url, shareId: share.share.id, channel: "email",
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe("failed");
    const row = await prisma.documentRequestDelivery.findUnique({ where: { id: res.deliveryId! } });
    expect(row?.lastError).toMatch(/not configured/);
  });

  it("rejects an invalid destination address", async () => {
    const { claim, party, request, share } = await fixture();
    await prisma.claimParty.update({ where: { id: party.id }, data: { email: "not-an-email" } });
    const res = await deliverDocumentRequest({
      requestId: request.id, claimId: claim.id, partyId: party.id,
      shareUrl: share.url, shareId: share.share.id, channel: "email",
    });
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/valid email/);
  });

  it("does not send twice for the same link (idempotent)", async () => {
    const { owner, claim, party, request, share } = await fixture();
    fetchMock.mockResolvedValue(okResponse({ id: "re_msg_dedupe" }));
    const input = {
      requestId: request.id, claimId: claim.id, partyId: party.id,
      shareUrl: share.url, shareId: share.share.id, channel: "email" as const, ownerId: owner.id,
    };
    const first = await deliverDocumentRequest(input);
    const second = await deliverDocumentRequest(input);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await prisma.documentRequestDelivery.count({ where: { requestId: request.id, channel: "email" } })).toBe(1);
  });

  it("records provider rejection as failed", async () => {
    const { claim, party, request, share } = await fixture();
    fetchMock.mockResolvedValue({ ok: false, status: 422, json: async () => ({ message: "invalid recipient" }) } as Response);
    const res = await deliverDocumentRequest({
      requestId: request.id, claimId: claim.id, partyId: party.id,
      shareUrl: share.url, shareId: share.share.id, channel: "email",
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe("failed");
    const row = await prisma.documentRequestDelivery.findUnique({ where: { id: res.deliveryId! } });
    expect(row?.status).toBe("failed");
    expect(row?.lastError).toContain("invalid recipient");
  });

  it("marks ambiguous network failures unknown and does not blindly resend", async () => {
    const { owner, claim, party, request, share } = await fixture();
    fetchMock.mockRejectedValue(new Error("socket hangup"));
    const input = {
      requestId: request.id, claimId: claim.id, partyId: party.id,
      shareUrl: share.url, shareId: share.share.id, channel: "sms" as const, ownerId: owner.id,
    };
    const first = await deliverDocumentRequest(input);
    expect(first.ok).toBe(false);
    expect(first.status).toBe("unknown");
    const second = await deliverDocumentRequest(input);
    expect(second.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1); // no blind retry
  });

  it("scopes deliveries to permitted channels only", async () => {
    const { owner, claim, party, request, share } = await fixture({ emailAllowed: true, smsAllowed: false });
    fetchMock.mockResolvedValue(okResponse({ id: "re_msg_x" }));
    const results = await deliverOnPermittedChannels({
      requestId: request.id, claimId: claim.id, partyId: party.id,
      shareUrl: share.url, shareId: share.share.id, ownerId: owner.id,
    });
    const byChannel = Object.fromEntries(results.map((r) => [r.channel, r]));
    expect(byChannel.email.ok).toBe(true);
    expect(byChannel.sms.ok).toBe(false);
    expect(byChannel.sms.reason).toMatch(/not authorized/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const deliveries = await listRequestDeliveries(request.id);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].channel).toBe("email");
  });
});
