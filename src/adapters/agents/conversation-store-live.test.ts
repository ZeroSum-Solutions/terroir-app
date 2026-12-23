// @vitest-environment node
//
// Live proof of the 0171 conversation store on the local synthetic stack: the
// begin, complete, history, read and forget calls over ordinary signed-in
// clients, against the real functions, tables and row-level security.
//
// ENVIRONMENT: runs only through `pnpm verify:phase <this file>`, which holds the
// stack lock, verifies the local stack and hands over RUN_PILOT_FRESH_LIVE_TESTS=1,
// FRESH_CANDIDATE_* and its verification marker (see src/adapters/agents/context/live.test-helper.ts). Live
// variables handed over any other way fail the file at load; with none the suite
// is skipped, and a skip is not a pass.
//
// ADMINISTRATIVE ACCESS: the fixture's administrative client only provisions and
// cleans up the synthetic Auth users. Every store call runs on a signed-in
// client. The suite writes no ledger row, so cleanup removes everything, and
// the fixture's venue and actor deletes cascade to the conversations.
import { randomUUID } from "node:crypto";

import { describe, expect, test } from "vitest";

import { ConversationRefusal, type BeginTurn, type ConversationScope } from "@/domains/agents/conversation/conversation-state";
import { ProposalError } from "@/domains/agents/proposal";
import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";

import { runLive, signIn, withLedgerFixture } from "./context/live.test-helper";
import { createConversationStore } from "./conversation-store";

const hash = (n: number) => n.toString(16).padStart(64, "0");

describe.skipIf(!runLive).sequential("agent conversation store (live)", () => {
  test("admission, replay, history, owner isolation and forget hold against 0171", async () => {
    await withLedgerFixture(createPilotFreshFixture, async (seeded) => {
      const scope: ConversationScope = { businessId: seeded.ids.businesses.a, venueId: seeded.ids.venues.a1 };
      const owner = createConversationStore(await signIn(seeded, "a1"));
      const id = randomUUID();
      const startKey = randomUUID();
      const first: BeginTurn = { conversationId: id, startKey, turn: 1, requestHash: hash(1), personText: "Synthetic message one." };

      // Two concurrent begins of the same first turn: exactly one is admitted, the other sees it running.
      const raced = await Promise.all(Array.from({ length: 4 }, () => owner.begin(scope, first)));
      expect(raced.filter((result) => result.outcome === "admitted")).toHaveLength(1);
      expect(raced.filter((result) => result.outcome === "in_progress")).toHaveLength(3);

      await owner.complete(scope, { conversationId: id, turn: 1, requestHash: hash(1), status: "answered",
        replyText: "Synthetic reply one.", resultKind: "answer", proposalId: null });
      await expect(owner.complete(scope, { conversationId: id, turn: 1, requestHash: hash(1), status: "failed",
        replyText: null, resultKind: null, proposalId: null })).rejects.toMatchObject({ code: "turn_closed" });

      // The admission table.
      expect(await owner.begin(scope, first)).toEqual({ outcome: "replay", stored: { turn: 1, status: "answered",
        personText: "Synthetic message one.", replyText: "Synthetic reply one.", resultKind: "answer", proposalId: null } });
      expect(await owner.begin(scope, { ...first, requestHash: hash(9) })).toEqual({ outcome: "changed" });
      const later = { conversationId: id, startKey: null, requestHash: hash(2), personText: "Synthetic message two." };
      expect(await owner.begin(scope, { ...later, turn: 3 })).toEqual({ outcome: "skipped" });
      expect(await owner.begin(scope, { ...later, turn: 2 })).toEqual({ outcome: "admitted", readmitted: false, lastTurn: 2 });
      expect(await owner.begin(scope, { ...later, turn: 2 })).toEqual({ outcome: "in_progress" });

      // History holds only answered turns before the current one; a reload shows every turn.
      expect((await owner.history(scope, id, 2)).map((turn) => turn.turn)).toEqual([1]);
      const reloaded = await owner.read(scope, id, 50);
      expect(reloaded).toMatchObject({ id, lastTurn: 2 });
      expect(reloaded!.turns.map((turn) => [turn.turn, turn.status])).toEqual([[1, "answered"], [2, "pending"]]);

      // The list holds the owner's own chats here, newest first, each with its first question.
      expect(await owner.list(scope, 20)).toEqual([expect.objectContaining({ id, startKey, lastTurn: 2, firstQuestion: "Synthetic message one." })]);

      // Another person in the same venue: the conversation does not exist for them.
      const sameVenue = createConversationStore(await signIn(seeded, "a1Cost"));
      await expect(sameVenue.begin(scope, { ...later, turn: 3, requestHash: hash(3) })).rejects.toBeInstanceOf(ConversationRefusal);
      await expect(sameVenue.begin(scope, first)).rejects.toMatchObject({ code: "unavailable" });
      expect(await sameVenue.read(scope, id, 50)).toBeNull();
      expect(await sameVenue.history(scope, id, 3)).toEqual([]);
      expect(await sameVenue.list(scope, 20)).toEqual([]);
      expect(await sameVenue.forget(scope, id)).toBe(false);

      // A person with no grant in this venue is refused by scope before the conversation is looked up.
      const elsewhere = createConversationStore(await signIn(seeded, "b1"));
      await expect(elsewhere.begin(scope, { ...later, turn: 3, requestHash: hash(3) })).rejects.toBeInstanceOf(ProposalError);
      expect(await elsewhere.read(scope, id, 50)).toBeNull();
      expect(await elsewhere.list(scope, 20)).toEqual([]);

      // The owner in another venue: the same id is not theirs there.
      const otherVenue = { businessId: seeded.ids.businesses.a, venueId: seeded.ids.venues.a2 };
      await expect(owner.begin(otherVenue, { ...later, turn: 3, requestHash: hash(3) })).rejects.toBeInstanceOf(Error);
      expect(await owner.read(otherVenue, id, 50)).toBeNull();
      expect(await owner.history(otherVenue, id, 3)).toEqual([]);
      expect(await owner.list(otherVenue, 20)).toEqual([]);

      // Direct table writes are refused for a signed-in person.
      const client = await signIn(seeded, "a1");
      expect((await client.from("agent_conversations").update({ last_turn: 9 }).eq("id", id)).error).not.toBeNull();
      expect((await client.from("agent_conversation_turns").delete().eq("conversation_id", id)).error).not.toBeNull();

      // Forget removes the conversation and its turns, once.
      expect(await owner.forget(scope, id)).toBe(true);
      expect(await owner.read(scope, id, 50)).toBeNull();
      expect(await owner.list(scope, 20)).toEqual([]);
      expect(await owner.forget(scope, id)).toBe(false);
    });
  });
});
