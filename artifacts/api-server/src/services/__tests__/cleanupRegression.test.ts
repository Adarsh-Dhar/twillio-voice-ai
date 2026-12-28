/**
 * Regression tests for the ClaimMate cleanup:
 * - the legacy task scheduler and Resend/WhatsApp outbound services are gone
 * - a call blocked by a business closure returns BUSINESS_CLOSED and creates
 *   no Call row (and there is no Task model left to create)
 * - a claim call passes its claimId through to Twilio and lands on the claim timeline
 * - insurer contacts can still be created/updated/deleted with email + phone
 * - web push still delivers to stored subscriptions
 * - Google sign-in redirect still works
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { dialContactMock, sendNotificationMock } = vi.hoisted(() => ({
  dialContactMock: vi.fn(async (_userId: string, _contactId: string, _to: string, _claimId?: string, _opts?: unknown) => 'CA_cleanup_test'),
  sendNotificationMock: vi.fn(async () => ({})),
}));
vi.mock('../twilioCall', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../twilioCall')>();
  return { ...actual, dialContact: dialContactMock };
});
vi.mock('web-push', () => ({
  default: {
    setVapidDetails: vi.fn(),
    sendNotification: sendNotificationMock,
  },
}));

import { prisma } from '@workspace/db-prisma';
import { signToken } from '../../lib/jwt';
import app from '../../app';
import { sendPushToAccount } from '../push';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(here, '..', '..');
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let server: ReturnType<typeof app.listen>;
let baseUrl = '';
const created = { accounts: [] as string[], claims: [] as string[] };
let userId = '';
let token = '';

const api = (p: string, init?: RequestInit) =>
  fetch(`${baseUrl}${p}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init?.headers ?? {}) },
  });

beforeAll(async () => {
  const user = await prisma.account.create({
    data: { googleId: `t-cl-${runId}`, email: `t-cl-${runId}@example.com`, name: 'Cleanup User', isService: false },
  });
  userId = user.id;
  created.accounts.push(user.id);
  token = signToken({ userId: user.id, email: user.email ?? '' });

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/api`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await prisma.pushSubscription.deleteMany({ where: { accountId: { in: created.accounts } } });
  await prisma.businessClosure.deleteMany({ where: { business: { ownerId: userId } } });
  await prisma.claimEvent.deleteMany({ where: { claim: { ownerId: userId } } });
  await prisma.claim.deleteMany({ where: { ownerId: userId } });
  await prisma.message.deleteMany({ where: { conversation: { contact: { ownerId: userId } } } });
  await prisma.call.deleteMany({ where: { contact: { ownerId: userId } } });
  await prisma.query.deleteMany({ where: { contact: { ownerId: userId } } });
  await prisma.conversation.deleteMany({ where: { contact: { ownerId: userId } } });
  await prisma.contactKnowledge.deleteMany({ where: { contact: { ownerId: userId } } });
  await prisma.account.deleteMany({ where: { OR: [{ id: { in: created.accounts } }, { ownerId: userId }] } });
});

describe('scheduler and outbound messaging are removed', () => {
  it('does not start a call scheduler at server startup', () => {
    expect(fs.existsSync(path.join(srcRoot, 'services', 'callScheduler.ts'))).toBe(false);
    const indexSrc = fs.readFileSync(path.join(srcRoot, 'index.ts'), 'utf8');
    expect(indexSrc).not.toMatch(/startCallScheduler|callScheduler/);
  });

  it('has no Resend or WhatsApp provider code left to invoke', () => {
    expect(fs.existsSync(path.join(srcRoot, 'services', 'outbound'))).toBe(false);
    for (const file of ['routes/index.ts', 'services/callLifecycle.ts', 'services/callSignaling.ts']) {
      const src = fs.readFileSync(path.join(srcRoot, file), 'utf8');
      expect(src).not.toMatch(/notifyOwnerFallback|sendWhatsApp|sendEmail|resend/i);
    }
  });
});

describe('blocked call creates no Call and no Task', () => {
  it('returns 409 BUSINESS_CLOSED for a contact whose business blocks calls', async () => {
    const biz = await prisma.account.create({
      data: { googleId: `t-biz-${runId}`, email: `t-biz-${runId}@example.com`, name: 'Closed Biz', isService: true, ownerId: userId },
    });
    created.accounts.push(biz.id);
    const contact = await prisma.account.create({
      data: {
        googleId: `t-ct-${runId}`, email: `t-ct-${runId}@example.com`, name: 'Closed Insurer',
        isService: true, ownerId: userId, linkedAccountId: biz.id, phone: '+14155550123',
      },
    });
    created.accounts.push(contact.id);
    await prisma.businessClosure.create({
      data: {
        businessId: biz.id, kind: 'emergency', blockCalls: true,
        startsAt: new Date(Date.now() - 3600_000), endsAt: new Date(Date.now() + 3600_000),
      },
    });

    const before = await prisma.call.count({ where: { contactId: contact.id } });
    const res = await api('/calls/dial', { method: 'POST', body: JSON.stringify({ contactId: contact.id }) });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe('BUSINESS_CLOSED');
    // No call row was created; the legacy Task table no longer exists at all.
    expect(await prisma.call.count({ where: { contactId: contact.id } })).toBe(before);
    expect(dialContactMock).not.toHaveBeenCalled();
  });
});

describe('claim calls', () => {
  it('POST /claims/:id/calls dials with the claimId and records the call on the claim', async () => {
    const contact = await prisma.account.create({
      data: {
        googleId: `t-ins-${runId}`, email: `t-ins-${runId}@example.com`, name: 'Acme Insurance',
        isService: true, ownerId: userId, phone: '+14155550123',
      },
    });
    created.accounts.push(contact.id);
    const claim = await prisma.claim.create({ data: { ownerId: userId, contactId: contact.id } });
    created.claims.push(claim.id);

    dialContactMock.mockClear();
    const res = await api(`/claims/${claim.id}/calls`, {
      method: 'POST',
      body: JSON.stringify({ phone: '+14155550123' }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sid: 'CA_cleanup_test' });

    expect(dialContactMock).toHaveBeenCalledTimes(1);
    expect(dialContactMock.mock.calls[0][3]).toBe(claim.id);

    const event = await prisma.claimEvent.findFirst({ where: { claimId: claim.id, providerSid: 'CA_cleanup_test' } });
    expect(event).not.toBeNull();
    expect(event!.type).toBe('call');
  });
});

describe('insurer contacts', () => {
  it('creates, updates and deletes a contact with email and phone', async () => {
    const created_res = await api('/contacts', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Beta Insurance', business: 'Beta Insurance Co', phone: '+14155550199',
        contactEmail: 'claims@beta-insurance.example.com',
      }),
    });
    expect(created_res.status).toBe(201);
    const contact = await created_res.json();
    created.accounts.push(contact.id);
    expect(contact.contactEmail).toBe('claims@beta-insurance.example.com');
    expect(contact.phone).toBe('+14155550199');

    const updated = await api(`/contacts/${contact.id}`, {
      method: 'PUT',
      body: JSON.stringify({ contactEmail: 'new@beta-insurance.example.com' }),
    });
    expect(updated.status).toBe(200);
    expect((await updated.json()).contactEmail).toBe('new@beta-insurance.example.com');

    const deleted = await api(`/contacts/${contact.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
  });
});

describe('web push', () => {
  it('sendPushToAccount delivers to a stored subscription', async () => {
    const account = await prisma.account.create({
      data: { googleId: `t-push-${runId}`, email: `t-push-${runId}@example.com`, name: 'Push User', isService: false },
    });
    created.accounts.push(account.id);
    await prisma.pushSubscription.create({
      data: { accountId: account.id, endpoint: `https://push.example.com/${runId}`, p256dh: 'p', auth: 'a' },
    });

    sendNotificationMock.mockClear();
    const ok = await sendPushToAccount(account.id, { title: 'Question', body: 'Need your input' });
    expect(ok).toBe(true);
    expect(sendNotificationMock).toHaveBeenCalledTimes(1);
  });
});

describe('Google sign-in', () => {
  it('redirects to the Google consent screen', async () => {
    const res = await fetch(`${baseUrl}/auth/google/login`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('accounts.google.com');
  });
});
