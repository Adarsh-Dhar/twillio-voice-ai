import { describe, expect, it } from "vitest";
import { canTransition, reachableStatuses } from "../workflows/workflowTransitions";

describe("claim status state machine", () => {
  it("rejects unknown target statuses", () => {
    expect(canTransition("draft", "not_a_status", "user").allowed).toBe(false);
  });

  it("rejects impossible jumps", () => {
    expect(canTransition("draft", "approved", "user").allowed).toBe(false);
    expect(canTransition("closed", "submitted", "user").allowed).toBe(false);
  });

  it("consequential insurer outcomes require verified, user or trusted integration sources", () => {
    // 'system' may not approve a claim — only verified evidence, explicit
    // user action, or the trusted backend integration may decide.
    expect(canTransition("under_review", "approved", "system").allowed).toBe(false);
    expect(canTransition("under_review", "approved", "verified").allowed).toBe(true);
    expect(canTransition("under_review", "approved", "user").allowed).toBe(true);
    expect(canTransition("under_review", "approved", "integration").allowed).toBe(true);
    expect(canTransition("under_review", "rejected", "integration").allowed).toBe(true);
    expect(canTransition("under_review", "rejected", "verified").allowed).toBe(true);
    expect(canTransition("under_review", "rejected", "attacker").allowed).toBe(false);
  });

  it("submission requires user, verified or integration source", () => {
    expect(canTransition("ready_for_submission", "submitted", "system").allowed).toBe(false);
    expect(canTransition("ready_for_submission", "submitted", "user").allowed).toBe(true);
    expect(canTransition("ready_for_submission", "submitted", "integration").allowed).toBe(true);
  });

  it("closure is user-only", () => {
    expect(canTransition("resolved", "closed", "user").allowed).toBe(true);
    expect(canTransition("resolved", "closed", "system").allowed).toBe(false);
    expect(canTransition("resolved", "closed", "verified").allowed).toBe(false);
  });

  it("reachableStatuses filters by source", () => {
    const userReachable = reachableStatuses("under_review", "user");
    expect(userReachable).toContain("approved");
    expect(userReachable).not.toContain("additional_info_requested");
    const verifiedReachable = reachableStatuses("under_review", "verified");
    expect(verifiedReachable).toEqual(expect.arrayContaining(["approved", "partially_approved", "rejected", "additional_info_requested"]));
  });
});
