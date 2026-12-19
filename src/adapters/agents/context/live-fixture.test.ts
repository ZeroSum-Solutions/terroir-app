import { describe, expect, it } from "vitest";

import type { PilotFreshFixture } from "@/test/fixtures/pilot-fresh";

import { withLedgerFixture } from "./live.test-helper";

function fakeFixture(outcome: "removed" | "retained" | Error) {
  const fixture = {
    cleanedUp: 0,
    async cleanup() {
      fixture.cleanedUp += 1;
      if (outcome instanceof Error) throw outcome;
      return { kind: outcome };
    },
  };
  return fixture;
}

const create = (fixture: ReturnType<typeof fakeFixture>) => async () => fixture as unknown as PilotFreshFixture;

describe("withLedgerFixture", () => {
  it("reports the body's failure, not the cleanup outcome it leads to", async () => {
    const fixture = fakeFixture("removed");
    await expect(withLedgerFixture(create(fixture), async () => { throw new Error("commit refused"); }))
      .rejects.toThrow("commit refused");
    expect(fixture.cleanedUp).toBe(1);
  });

  it("reports the body's failure even when cleanup also fails", async () => {
    const fixture = fakeFixture(new Error("cleanup failed"));
    await expect(withLedgerFixture(create(fixture), async () => { throw new Error("commit refused"); }))
      .rejects.toThrow("commit refused");
  });

  it("requires retained after a commit and removed without one", async () => {
    await expect(withLedgerFixture(create(fakeFixture("retained")), async (_seeded, committed) => committed()))
      .resolves.toBeUndefined();
    await expect(withLedgerFixture(create(fakeFixture("removed")), async () => undefined)).resolves.toBeUndefined();
    await expect(withLedgerFixture(create(fakeFixture("removed")), async (_seeded, committed) => committed()))
      .rejects.toThrow("expected retained, got removed");
    await expect(withLedgerFixture(create(fakeFixture("retained")), async () => undefined))
      .rejects.toThrow("expected removed, got retained");
  });
});
