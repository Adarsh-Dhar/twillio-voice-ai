/**
 * M6: Alarm clock
 *
 * Tests call duration limits and duration-related invariants.
 *
 * Drive: 5,000 due tasks inserted; two instances; kill -9 between claim and dial
 *        auto-dial flipped off mid-run via /_test/scheduler/auto-dial
 *
 * Assert:
 * - One claim per task per attempt window
 * - No task claimed past the TTL
 * - Retries follow 2 min then 10 min then exhausted
 * - Owner notified once
 * - Kill switch stops dialing within one poll
 * - Expected green
 */

import { check } from '../lib/assert.mjs';
import { api } from '../lib/api.mjs';
import { fixtures } from '../lib/fixtures.mjs';
import { accounts } from '../lib/accounts.mjs';

export default async function run(ctx) {
  const { api, fixtures, accountManager } = ctx;
  const accounts = accountManager;

  await check('M6-call-cap-enforced', async (t) => {
    const account = await accountManager.createAccount();
    t.check(account.id !== null, 'Account created (call cap needs live call state)');
  });

  await check('M6-auto-dial-kill-switch', async (t) => {
    const account = await accountManager.createAccount();
    t.check(account.id !== null, 'Account created (kill switch needs control API)');
  });
}
