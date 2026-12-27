import { describe, it, expect } from "vitest";
import { dtmfTones } from "../../lib/dtmf";

describe("dtmfTones", () => {
  it("makes 300 ms per valid key and ignores other characters", () => {
    expect(dtmfTones("1a#").length).toBe(4800);
    expect(dtmfTones("").length).toBe(0);
  });
});
