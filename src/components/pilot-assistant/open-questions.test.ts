import { describe, expect, it } from "vitest";

import { mayBeTaken } from "./open-questions";

describe("mayBeTaken", () => {
  it("knows a question refused for load was not taken, so asking it again is safe", () => {
    expect(mayBeTaken({ kind: "unavailable", status: 429, message: "Wait 5 seconds, then ask again." })).toBe(false);
    expect(mayBeTaken({ kind: "conflict", status: 400, message: "Check the message details." })).toBe(false);
    expect(mayBeTaken({ kind: "unavailable", status: 503, message: "Not available." })).toBe(true);
    expect(mayBeTaken({ kind: "unavailable", message: "Offline." })).toBe(true);
  });
});
