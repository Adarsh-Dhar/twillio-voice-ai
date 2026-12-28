import { describe, expect, it } from "vitest";
import { parseCallUpdate } from "../claimRecord";
import { WORKFLOW_EVENTS } from "../workflows/workflowEventTypes";

/**
 * Cashless milestones extracted from a call transcript are PROPOSALS stored
 * on the call-generated ClaimEvent. They must never reach the workflow
 * outbox without explicit policyholder confirmation (see
 * callWorkflowConfirmation.test.ts for the confirmation gating).
 */
describe("cashless call milestone proposals", () => {
  it("parses pre-authorization and treatment-completion proposals", () => {
    const update = parseCallUpdate(JSON.stringify({
      summary: "TPA confirmed pre-auth",
      cashlessMilestones: {
        preAuthorization: {
          status: "approved",
          reference: "PA-12345",
          sourceQuote: "Your pre-authorization PA-12345 is approved",
        },
        treatmentCompleted: {
          value: true,
          sourceQuote: "Patient was discharged yesterday",
        },
      },
    }));
    expect(update.cashlessMilestones?.preAuthorization).toEqual({
      status: "approved",
      reference: "PA-12345",
      sourceQuote: "Your pre-authorization PA-12345 is approved",
    });
    expect(update.cashlessMilestones?.treatmentCompleted).toEqual({
      value: true,
      sourceQuote: "Patient was discharged yesterday",
    });
  });

  it("drops invalid milestone shapes instead of trusting them", () => {
    const update = parseCallUpdate(JSON.stringify({
      summary: "ok",
      cashlessMilestones: {
        preAuthorization: { status: "definitely_approved", reference: 42 },
        treatmentCompleted: { value: "yes" },
      },
    }));
    // status is not an allowed enum → null; value not boolean → null
    expect(update.cashlessMilestones?.preAuthorization?.status).toBeNull();
    expect(update.cashlessMilestones?.treatmentCompleted?.value).toBeNull();
  });

  it("cashless workflow event types exist but AI output cannot emit them directly", () => {
    for (const t of ["preauth.received", "treatment.completed", "insurer.acknowledged", "insurer.decision", "settlement.received"]) {
      expect(WORKFLOW_EVENTS).toContain(t);
    }
    // parseCallUpdate never returns an event type or source — there is no
    // path from transcript text to the workflow outbox.
    const update = parseCallUpdate('{"summary":"x","eventType":"preauth.received","source":"integration"}');
    expect((update as Record<string, unknown>).eventType).toBeUndefined();
    expect((update as Record<string, unknown>).source).toBeUndefined();
  });
});
