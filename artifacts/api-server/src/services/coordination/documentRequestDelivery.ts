import { prisma } from "@workspace/db-prisma";
import { logger } from "../../lib/logger";
import { normalizePhone } from "../twilioCall";
import { recordClaimEvent } from "../events/claimEvents";

/**
 * External delivery of document-request secure upload links over email (Resend)
 * and SMS (Twilio Messaging). Delivery is OFF unless CLAIM_DOCUMENT_DELIVERY_ENABLED=true.
 *
 * Safety properties:
 * - Channel-specific party consent is required (emailAllowed / smsAllowed).
 * - The raw share token is never stored or logged — only masked recipients and
 *   provider message ids are persisted.
 * - One delivery row per (request, channel, share) via a unique idempotency key,
 *   so retries cannot double-send for the same link.
 * - Provider acceptance ≠ delivery: only a provider 2xx marks "sent";
 *   "delivered" is reserved for explicit provider delivery receipts.
 */

export type DeliveryChannel = "email" | "sms";

export function documentDeliveryEnabled(): boolean {
  return process.env.CLAIM_DOCUMENT_DELIVERY_ENABLED === "true";
}

export interface DocumentDeliveryInput {
  requestId: string;
  claimId: string;
  partyId: string;
  /** Absolute https URL containing the secure share token. Never persisted. */
  shareUrl: string;
  /** ExternalShare id — used for idempotency, never the raw token. */
  shareId: string;
  channel: DeliveryChannel;
  ownerId?: string;
}

export interface DeliveryResult {
  ok: boolean;
  deliveryId?: string;
  status?: string;
  reason?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function maskEmail(email: string): string {
  const [user, domain] = email.split("@");
  if (!domain) return "***";
  return `${user.slice(0, 1)}***@${domain}`;
}

function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits.length > 4 ? `***${digits.slice(-4)}` : "***";
}

function absoluteShareUrl(shareUrl: string): string | null {
  if (/^https:\/\//i.test(shareUrl)) return shareUrl;
  const base = process.env.PUBLIC_BASE_URL?.replace(/\/$/, "");
  if (!base) return null;
  return `${base}${shareUrl.startsWith("/") ? "" : "/"}${shareUrl}`;
}

function buildMessage(requestTitle: string, shareUrl: string): string {
  return [
    `ClaimMate document request: ${requestTitle}`,
    `Please upload the requested document using this secure link (it expires automatically and only allows uploading this document):`,
    shareUrl,
  ].join("\n");
}

interface ProviderOutcome {
  ok: boolean;
  messageId?: string;
  error?: string;
  ambiguous?: boolean;
}

async function sendViaTwilioSms(to: string, body: string): Promise<ProviderOutcome> {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const auth = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_SMS_FROM_NUMBER;
  if (!sid || !auth || !from) return { ok: false, error: "Twilio SMS is not configured (TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN/TWILIO_SMS_FROM_NUMBER)" };
  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: { Authorization: `Basic ${Buffer.from(`${sid}:${auth}`).toString("base64")}` },
      body: new URLSearchParams({ To: to, From: from, Body: body.slice(0, 1500) }),
    });
    const data = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
    if (!res.ok) return { ok: false, error: data.message ?? `Twilio SMS error ${res.status}` };
    return { ok: true, messageId: data.sid };
  } catch (err) {
    // Network-level failure: Twilio may or may not have accepted the message.
    return { ok: false, ambiguous: true, error: err instanceof Error ? err.message : "SMS request failed" };
  }
}

async function sendViaResend(to: string, subject: string, text: string): Promise<ProviderOutcome> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  if (!apiKey || !from) return { ok: false, error: "Email is not configured (RESEND_API_KEY/RESEND_FROM_EMAIL)" };
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, text }),
    });
    const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
    if (!res.ok) return { ok: false, error: data.message ?? data.name ?? `Resend error ${res.status}` };
    return { ok: true, messageId: data.id };
  } catch (err) {
    return { ok: false, ambiguous: true, error: err instanceof Error ? err.message : "email request failed" };
  }
}

/**
 * Delivers a document-request secure link on one channel. The caller must have
 * already created the share — this function never generates or stores tokens.
 */
export async function deliverDocumentRequest(input: DocumentDeliveryInput): Promise<DeliveryResult> {
  if (!documentDeliveryEnabled()) {
    return { ok: false, reason: "document delivery is disabled (CLAIM_DOCUMENT_DELIVERY_ENABLED)" };
  }

  const request = await prisma.documentRequest.findFirst({
    where: { id: input.requestId, claimId: input.claimId },
    include: { party: { select: { id: true, name: true, email: true, phone: true, emailAllowed: true, smsAllowed: true } } },
  });
  if (!request) return { ok: false, reason: "document request not found" };
  if (request.status === "fulfilled" || request.status === "cancelled") {
    return { ok: false, reason: `request is ${request.status}` };
  }
  const party = request.partyId ? request.party : null;
  if (!party || party.id !== input.partyId) {
    return { ok: false, reason: "party does not match this request" };
  }

  const url = absoluteShareUrl(input.shareUrl);
  if (!url) return { ok: false, reason: "PUBLIC_BASE_URL is not configured for external delivery" };

  // Channel-specific consent — a stored address is not permission to contact.
  let destination: string;
  let masked: string;
  if (input.channel === "email") {
    if (!party.emailAllowed) return { ok: false, reason: "party has not authorized email contact" };
    const email = party.email?.trim() ?? "";
    if (!EMAIL_RE.test(email)) return { ok: false, reason: "party has no valid email address" };
    destination = email;
    masked = maskEmail(email);
  } else {
    if (!party.smsAllowed) return { ok: false, reason: "party has not authorized SMS contact" };
    const phone = normalizePhone(party.phone);
    if (!phone) return { ok: false, reason: "party has no valid phone number" };
    destination = phone;
    masked = maskPhone(phone);
  }

  const provider = input.channel === "email" ? "resend" : "twilio";
  const idempotencyKey = `docreq-delivery:${request.id}:${input.channel}:${input.shareId}`;

  // Claim the delivery slot atomically — a duplicate send for the same link
  // loses the unique-key race and returns the existing row.
  let delivery;
  try {
    delivery = await prisma.documentRequestDelivery.create({
      data: {
        requestId: request.id,
        claimId: input.claimId,
        partyId: party.id,
        channel: input.channel,
        provider,
        status: "queued",
        recipientMasked: masked,
        idempotencyKey,
      },
    });
  } catch {
    const existing = await prisma.documentRequestDelivery.findUnique({ where: { idempotencyKey } });
    if (existing) return { ok: existing.status === "sent" || existing.status === "delivered", deliveryId: existing.id, status: existing.status, reason: "already delivered for this link" };
    return { ok: false, reason: "could not record delivery" };
  }

  const body = buildMessage(request.title, url);
  const subject = `Document request: ${request.title}`.slice(0, 200);
  const outcome = input.channel === "email"
    ? await sendViaResend(destination, subject, body)
    : await sendViaTwilioSms(destination, body);

  const now = new Date();
  await prisma.documentRequestDelivery.update({
    where: { id: delivery.id },
    data: {
      attempts: { increment: 1 },
      status: outcome.ok ? "sent" : outcome.ambiguous ? "unknown" : "failed",
      providerMessageId: outcome.messageId ?? null,
      sentAt: outcome.ok ? now : null,
      lastError: outcome.ok ? null : (outcome.error ?? "delivery failed").slice(0, 2000),
    },
  });

  await recordClaimEvent({
    claimId: input.claimId,
    type: "system",
    summary: outcome.ok
      ? `Document request "${request.title}" sent via ${input.channel} to ${masked}`
      : `Document request "${request.title}" ${input.channel} delivery ${outcome.ambiguous ? "outcome unknown" : "failed"}`,
    data: {
      source: "document_delivery",
      documentRequestId: request.id,
      partyId: party.id,
      channel: input.channel,
      deliveryId: delivery.id,
      status: outcome.ok ? "sent" : outcome.ambiguous ? "unknown" : "failed",
    },
  }).catch((err) => logger.error({ err, deliveryId: delivery.id }, "failed to record delivery event"));

  return {
    ok: outcome.ok,
    deliveryId: delivery.id,
    status: outcome.ok ? "sent" : outcome.ambiguous ? "unknown" : "failed",
    reason: outcome.ok ? undefined : outcome.error,
  };
}

/**
 * Delivers a freshly created share link on every channel the party permits.
 * Returns per-channel outcomes; callers decide how to surface them.
 */
export async function deliverOnPermittedChannels(opts: {
  requestId: string;
  claimId: string;
  partyId: string | null;
  shareUrl: string;
  shareId: string;
  ownerId?: string;
}): Promise<{ channel: DeliveryChannel; ok: boolean; reason?: string }[]> {
  if (!opts.partyId) return [];
  const party = await prisma.claimParty.findFirst({
    where: { id: opts.partyId, claimId: opts.claimId },
    select: { emailAllowed: true, smsAllowed: true },
  });
  if (!party) return [];
  const results: { channel: DeliveryChannel; ok: boolean; reason?: string }[] = [];
  for (const channel of ["email", "sms"] as const) {
    const permitted = channel === "email" ? party.emailAllowed : party.smsAllowed;
    if (!permitted) {
      results.push({ channel, ok: false, reason: `party has not authorized ${channel} contact` });
      continue;
    }
    const res = await deliverDocumentRequest({
      requestId: opts.requestId,
      claimId: opts.claimId,
      partyId: opts.partyId,
      shareUrl: opts.shareUrl,
      shareId: opts.shareId,
      channel,
      ownerId: opts.ownerId,
    });
    results.push({ channel, ok: res.ok, reason: res.reason });
  }
  return results;
}

export async function listRequestDeliveries(requestId: string) {
  return prisma.documentRequestDelivery.findMany({
    where: { requestId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true, channel: true, provider: true, status: true,
      recipientMasked: true, providerMessageId: true,
      attempts: true, lastError: true, sentAt: true, deliveredAt: true, createdAt: true,
    },
  });
}
