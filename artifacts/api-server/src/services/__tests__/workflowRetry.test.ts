import { describe, expect, it } from "vitest";
import { getWorkflowRetryDecision } from "../workflows/workflowEventWorker";

/**
 * claimBatch() increments `attempts` when a row is claimed, so the value
 * passed to the retry decision is the attempt that JUST failed.
 * MAX_ATTEMPTS = 8 → exactly eight processing attempts, then 'dead'.
 */
describe("workflow event retry decision", () => {
  it("attempt 1 is retryable after ~30s", () => {
    const d = getWorkflowRetryDecision(1);
    expect(d.exhausted).toBe(false);
    expect(d.backoffMs).toBe(30_000);
  });

  it("backoff doubles per attempt", () => {
    expect(getWorkflowRetryDecision(2).backoffMs).toBe(60_000);
    expect(getWorkflowRetryDecision(3).backoffMs).toBe(120_000);
    expect(getWorkflowRetryDecision(4).backoffMs).toBe(240_000);
    expect(getWorkflowRetryDecision(5).backoffMs).toBe(480_000);
    expect(getWorkflowRetryDecision(6).backoffMs).toBe(960_000);
  });

  it("attempt 7 is still retryable, capped at 30 minutes", () => {
    const d = getWorkflowRetryDecision(7);
    expect(d.exhausted).toBe(false);
    expect(d.backoffMs).toBe(30 * 60_000); // 1920s would exceed the cap
  });

  it("attempt 8 moves the event to dead — no ninth attempt", () => {
    expect(getWorkflowRetryDecision(8).exhausted).toBe(true);
    expect(getWorkflowRetryDecision(9).exhausted).toBe(true);
  });

  it("uses the already-incremented attempt count (no off-by-one)", () => {
    // If markFailed added +1 again, attempt 7 would already be dead.
    // With the fix, the row.attempts value IS the failed attempt number.
    for (let a = 1; a < 8; a++) {
      expect(getWorkflowRetryDecision(a).exhausted).toBe(false);
    }
    expect(getWorkflowRetryDecision(8).exhausted).toBe(true);
  });
});
