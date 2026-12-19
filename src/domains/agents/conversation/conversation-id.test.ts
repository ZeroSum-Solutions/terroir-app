import { describe, expect, it } from "vitest";

import { issueConversationId, resolveConversationClaim, verifyConversationId, type ConversationOwner } from "./conversation-id";
import { deriveTurnIdentity } from "./ids";
import { turnContext } from "./turn-fakes.test-helper";

const OWNER: ConversationOwner = {
  userId: "50000000-0000-4000-8000-000000000001", actorId: "50000000-0000-4000-8000-0000000000a1",
  businessId: "10000000-0000-4000-8000-000000000001", venueId: "20000000-0000-4000-8000-000000000001",
};
const OTHER = "90000000-0000-4000-8000-000000000009";
const START = "5a000000-0000-4000-8000-000000000001";

describe("server-issued conversation ids", () => {
  it("issues a version 8 UUID that the same start key always reproduces", async () => {
    const id = await issueConversationId(OWNER, START);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await issueConversationId(OWNER, START)).toBe(id);
    expect(await issueConversationId(OWNER, START.toUpperCase())).toBe(id);
    expect(await issueConversationId(OWNER, "5a000000-0000-4000-8000-000000000002")).not.toBe(id);
  });

  it("verifies only for the owner it was issued to", async () => {
    const id = await issueConversationId(OWNER, START);
    expect(await verifyConversationId(OWNER, id)).toBe(true);
    expect(await verifyConversationId(OWNER, id.toUpperCase())).toBe(true);
    for (const key of ["userId", "actorId", "businessId", "venueId"] as const) {
      expect(await verifyConversationId({ ...OWNER, [key]: OTHER }, id)).toBe(false);
    }
  });

  it("refuses ids it never issued, and anything that is not a UUID", async () => {
    const id = await issueConversationId(OWNER, START);
    const flipped = `${id.slice(0, 35)}${id[35] === "0" ? "1" : "0"}`;
    for (const value of [flipped, "c0000000-0000-0000-0000-000000000001", crypto.randomUUID(), "", "chat-1", `${id} `]) {
      expect(await verifyConversationId(OWNER, value)).toBe(false);
    }
  });

  it("starts at turn 1 and keeps the caller's turn on a verified id", async () => {
    const id = await issueConversationId(OWNER, START);
    expect(await resolveConversationClaim(OWNER, { startKey: START, turn: 1 })).toEqual({ id, turn: 1 });
    expect(await resolveConversationClaim(OWNER, { conversationId: id.toUpperCase(), turn: 1 })).toEqual({ id, turn: 1 });
    expect(await resolveConversationClaim(OWNER, { conversationId: id, turn: 7 })).toEqual({ id, turn: 7 });
  });

  it("refuses a start key after turn 1, a foreign id and a turn below 1, never issuing a fresh id instead", async () => {
    const id = await issueConversationId(OWNER, START);
    expect(await resolveConversationClaim(OWNER, { startKey: START, turn: 2 })).toBeNull();
    expect(await resolveConversationClaim({ ...OWNER, venueId: OTHER }, { conversationId: id, turn: 2 })).toBeNull();
    expect(await resolveConversationClaim(OWNER, { conversationId: id, turn: 0 })).toBeNull();
    expect(await resolveConversationClaim(OWNER, { startKey: START, conversationId: id, turn: 1 } as never)).toBeNull();
  });

  it("gives a retried first turn the same proposal identity", async () => {
    const first = await resolveConversationClaim(OWNER, { startKey: START, turn: 1 });
    const retry = await resolveConversationClaim(OWNER, { startKey: START, turn: 1 });
    const context = (conversation: { id: string; turn: number }) => ({ ...turnContext(),
      actor: { ...turnContext().actor, userId: OWNER.userId, memberId: OWNER.actorId },
      place: { businessId: OWNER.businessId, venueId: OWNER.venueId, timezone: "UTC" }, conversation });
    expect(await deriveTurnIdentity(context(retry!))).toEqual(await deriveTurnIdentity(context(first!)));
  });
});
