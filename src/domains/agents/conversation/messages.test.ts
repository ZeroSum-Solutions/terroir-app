import { describe, expect, it } from "vitest";

import { turnResultMessage } from "./messages";
import type { TurnRefusal, TurnResult } from "./ports";

const refused = (reason: TurnRefusal, extra: Partial<Extract<TurnResult, { kind: "refused" }>> = {}): TurnResult => ({ kind: "refused", reason, ...extra });
const counted = (reason: TurnRefusal, missingCapabilities?: string[]) =>
  refused(reason, { proposalKind: "count.commit", ...(missingCapabilities ? { missingCapabilities } : {}) });

/** The receiving sentences, byte for byte as they were before count refusals got their own words. */
const RECEIVING: [TurnRefusal, string][] = [
  ["capability_missing", "Receiving is not assigned to you here, so I cannot propose it."],
  ["intent_invalid", "I can only propose receiving stock, and that request did not fit a receipt."],
  ["intent_identity_supplied", "I could not prepare that proposal. Ask again."],
  ["intent_ids_not_looked_up", "I can only propose a wine I looked up for this message, so I did not make that proposal. Ask again."],
  ["scope_mismatch", "That proposal pointed at another venue, so I did not make it."],
  ["STOCK_PERMISSION_DENIED", "This action is not assigned to you here."],
];

describe("refusal sentences", () => {
  it.each(RECEIVING)("keeps the receiving sentence for %s unchanged", (reason, sentence) => {
    expect(turnResultMessage(refused(reason))).toBe(sentence);
  });

  it.each([
    [["can_count"], "Counting is not assigned to you here, so I cannot propose a count."],
    [["can_view_catalog"], "Viewing the catalog is not assigned to you here, so I cannot propose a count."],
    [["can_count", "can_view_catalog"], "Counting and viewing the catalog are not assigned to you here, so I cannot propose a count."],
    [undefined, "A permission a count needs is not assigned to you here, so I cannot propose a count."],
    [["can_fly"], "A permission a count needs is not assigned to you here, so I cannot propose a count."],
  ])("names the missing count permission %j truthfully, never receiving", (missing, sentence) => {
    const message = turnResultMessage(counted("capability_missing", missing));
    expect(message).toBe(sentence);
    expect(message).not.toMatch(/receiv/i);
  });

  it("speaks of counting for a count that did not fit or named an item it did not look up", () => {
    expect(turnResultMessage(counted("intent_invalid")))
      .toBe("I can only propose an exact count of items I looked up, and that request did not fit a count.");
    expect(turnResultMessage(counted("intent_ids_not_looked_up")))
      .toBe("I can only count an item I looked up for this message, so I did not make that proposal. Ask again.");
  });

  it("uses the shared sentence for a count refusal with no count wording of its own", () => {
    expect(turnResultMessage(counted("scope_mismatch"))).toBe("That proposal pointed at another venue, so I did not make it.");
    expect(turnResultMessage(counted("AGENT_COUNT_ITEM_UNAVAILABLE")))
      .toBe("One of these items cannot be counted here now. Read the stock again and propose a new count.");
  });

  it("never gives a count refusal a receiving sentence", () => {
    for (const [reason] of RECEIVING) {
      expect(turnResultMessage(counted(reason, ["can_count"])), reason).not.toMatch(/receiv/i);
    }
  });
});
