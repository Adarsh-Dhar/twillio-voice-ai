import { describe, it, expect, beforeEach } from 'vitest';
import { prisma } from '@workspace/db-prisma';
import { isAgentModeOn, agentWillAutoAnswer } from '../callSignaling';

async function makeAccount(isService: boolean, agentMode = false) {
  return prisma.account.create({
    data: {
      email: `${Math.random().toString(36).slice(2)}@agent-mode.test`,
      name: isService ? 'Biz' : 'Indy',
      isService,
      agentMode,
    },
  });
}

describe('agent mode', () => {
  beforeEach(async () => {
    await prisma.account.deleteMany({ where: { email: { endsWith: '@agent-mode.test' } } });
  });

  it('is on only for an individual who enabled it', async () => {
    const on = await makeAccount(false, true);
    const off = await makeAccount(false, false);
    const biz = await makeAccount(true, true); // a business can never have it
    expect(await isAgentModeOn(on.id)).toBe(true);
    expect(await isAgentModeOn(off.id)).toBe(false);
    expect(await isAgentModeOn(biz.id)).toBe(false);
    expect(await agentWillAutoAnswer(on.id)).toBe(true);
    expect(await agentWillAutoAnswer(off.id)).toBe(false);
  });
});
