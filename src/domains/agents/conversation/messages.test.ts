import { describe, expect, it } from "vitest";

import { turnResultMessage } from "./messages";
import type { TurnRefusal, TurnResult } from "./ports";

const refused = (reason: TurnRefusal, extra: Partial<Extract<TurnResult, { kind: "refused" }>> = {}): TurnResult => ({ kind: "refused", reason, ...extra });
const counted = (reason: TurnRefusal, missingCapabilities?: string[]) =>
  refused(reason, { proposalKind: "count.commit", ...(missingCapabilities ? { missingCapabilities } : {}) });

/** The receiving sentences, byte for byte as they were before count refusals got their own words. */
const RECEIVING: [TurnRefusal, string][] = [
  ["capability_missing", "Receiving is not assigned to you here, so a delivery can’t be prepared."],
  ["intent_invalid", "That didn’t fit a delivery or a count, so nothing was prepared."],
  ["intent_identity_supplied", "That couldn’t be prepared. Ask again."],
  ["intent_ids_not_looked_up", "That wine wasn’t looked up for this message, so nothing was prepared. Ask again."],
  ["scope_mismatch", "That was for another venue, so nothing was prepared."],
  ["STOCK_PERMISSION_DENIED", "This action is not assigned to you here."],
];

describe("refusal sentences", () => {
  it.each(RECEIVING)("keeps the receiving sentence for %s unchanged", (reason, sentence) => {
    expect(turnResultMessage(refused(reason))).toBe(sentence);
  });

  it.each([
    [["can_count"], "Counting is not assigned to you here, so no count was prepared."],
    [["can_view_catalog"], "Looking up wines is not assigned to you here, so no count was prepared."],
    [["can_count", "can_view_catalog"], "Counting and looking up wines are not assigned to you here, so no count was prepared."],
    [undefined, "Something a count needs is not assigned to you here, so no count was prepared."],
    [["can_fly"], "Something a count needs is not assigned to you here, so no count was prepared."],
  ])("names the missing count permission %j truthfully, never receiving", (missing, sentence) => {
    const message = turnResultMessage(counted("capability_missing", missing));
    expect(message).toBe(sentence);
    expect(message).not.toMatch(/receiv/i);
  });

  it("speaks of counting for a count that did not fit or named an item it did not look up", () => {
    expect(turnResultMessage(counted("intent_invalid")))
      .toBe("That didn’t fit a count, so nothing was prepared.");
    expect(turnResultMessage(counted("intent_ids_not_looked_up")))
      .toBe("That bottle wasn’t looked up for this message, so no count was prepared. Ask again.");
  });

  it("uses the shared sentence for a count refusal with no count wording of its own", () => {
    expect(turnResultMessage(counted("scope_mismatch"))).toBe("That was for another venue, so nothing was prepared.");
    expect(turnResultMessage(counted("AGENT_COUNT_ITEM_UNAVAILABLE")))
      .toBe("One of these bottles can’t be counted here now. Look at stock again, then count again.");
  });

  it("never gives a count refusal a receiving sentence", () => {
    for (const [reason] of RECEIVING) {
      expect(turnResultMessage(counted(reason, ["can_count"])), reason).not.toMatch(/receiv/i);
    }
  });
});
