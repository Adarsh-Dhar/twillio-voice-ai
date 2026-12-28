import { describe, it, expect, afterAll, vi } from 'vitest';

vi.mock('../presence', () => ({ sendToAccount: vi.fn().mockReturnValue(true) }));
vi.mock('../push', () => ({ sendPushToAccount: vi.fn().mockResolvedValue(undefined) }));

import { prisma } from '@workspace/db-prisma';
import { handleQueryAnswered } from '../../routes/questions';
import { askUserDuringCall } from '../liveEscalation';

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const created = { accounts: [] as string[], conversations: [] as string[], claims: [] as string[] };

async function seed(callStatus: 'completed' | 'in-progress', withClaim: boolean) {
  const n = created.accounts.length;
  const contact = await prisma.account.create({
    data: { googleId: `t-live-${runId}-${n}`, email: `t-live-${runId}-${n}@example.com`, name: 'Test Contact', isService: true },
  });
  created.accounts.push(contact.id);
  const conversation = await prisma.conversation.create({ data: { contactId: contact.id } });
  created.conversations.push(conversation.id);

  let claimId: string | null = null;
  if (withClaim) {
    const claim = await prisma.claim.create({
      data: { ownerId: `t-owner-${runId}`, contactId: contact.id },
    });
    claimId = claim.id;
    created.claims.push(claim.id);
  }

  const call = await prisma.call.create({
    data: {
      status: callStatus,
      contactId: contact.id,
      conversationId: conversation.id,
      claimId,
      from: '+11234567890',
      to: '+10987654321',
      startedAt: new Date(),
      endedAt: callStatus === 'completed' ? new Date() : null,
    },
  });
  return { contact, conversation, call, claimId };
}

describe('handleQueryAnswered with a real DB', () => {
  afterAll(async () => {
    // Only rows created by this run.
    const where = { conversationId: { in: created.conversations } };
    await prisma.contactKnowledge.deleteMany({ where: { contactId: { in: created.accounts } } });
    await prisma.query.deleteMany({ where });
    await prisma.message.deleteMany({ where });
    await prisma.call.deleteMany({ where });
    await prisma.claimEvent.deleteMany({ where: { claimId: { in: created.claims } } });
    await prisma.claim.deleteMany({ where: { id: { in: created.claims } } });
    await prisma.conversation.deleteMany({ where: { id: { in: created.conversations } } });
    await prisma.account.deleteMany({ where: { id: { in: created.accounts } } });
  });

  it('after a claim call ended: records the answer as a ClaimEvent (no task is created)', async () => {
    const { contact, conversation, call, claimId } = await seed('completed', true);
    const query = await prisma.query.create({
      data: {
        question: 'What is the price?', status: 'pending', conversationId: conversation.id, contactId: contact.id,
        callId: call.id, isKnowledgeGap: true, urgent: true, knowledgeKey: 'price', knowledgeCategory: 'fact',
      },
    });

    await handleQueryAnswered(query, '$50');

    const events = await prisma.claimEvent.findMany({ where: { claimId: claimId! } });
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('answer');
    expect(events[0].summary).toContain('What is the price?');
    expect((events[0].data as any)?.answer).toBe('$50');
  });

  it('after a non-claim call ended: the saved answer stands alone, no ClaimEvent', async () => {
    const { contact, conversation, call } = await seed('completed', false);
    const query = await prisma.query.create({
      data: {
        question: 'What is the price?', status: 'pending', conversationId: conversation.id, contactId: contact.id,
        callId: call.id, isKnowledgeGap: true, urgent: true,
      },
    });

    const before = await prisma.claimEvent.count();
    await handleQueryAnswered(query, '$50');

    expect(await prisma.claimEvent.count()).toBe(before);
  });

  it('during the call: the waiting ask_user gets the answer and no ClaimEvent is written', async () => {
    const { contact, conversation, call, claimId } = await seed('in-progress', true);

    const asked = askUserDuringCall({
      callId: call.id, conversationId: conversation.id, contactId: contact.id, ownerId: contact.id,
      question: 'What is the availability?', knowledgeKey: 'availability', knowledgeCategory: 'fact',
    });

    const query = await vi.waitFor(async () => {
      const q = await prisma.query.findFirst({ where: { callId: call.id } });
      expect(q).not.toBeNull();
      return q!;
    });

    await handleQueryAnswered(query, '9am-5pm');

    expect(await asked).toBe('9am-5pm');
    expect(await prisma.claimEvent.count({ where: { claimId: claimId! } })).toBe(0);
  });
});
