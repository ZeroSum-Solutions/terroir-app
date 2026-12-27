import { deriveConversationId, type ConversationOwner, type TurnContext } from "@/domains/agents/conversation";
import { turnContext } from "@/domains/agents/conversation/turn-fakes.test-helper";
import { FAKE_ACTOR, FAKE_BUSINESS_A, FAKE_USER, FAKE_VENUE_A1 } from "@/test/fixtures/pilot-scope-client";

/**
 * The person `fakeScopeClient()` resolves to, as a conversation owner: the
 * signed-in user, the ledger actor its venue grant names, and venue A1.
 */
export const OWNER: ConversationOwner = { userId: FAKE_USER, actorId: FAKE_ACTOR, businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 };

/** The browser's key for one new conversation (synthetic). */
export const START_KEY = "5a000000-0000-4000-8000-000000000001";

/** The id the server derives for OWNER and START_KEY. */
export const ISSUED = await deriveConversationId(OWNER, START_KEY);

/** A first turn. */
export const FIRST_TURN = { startKey: START_KEY, turn: 1, message: "Receive six bottles of Sample Reserve.", screen: { route: "/pilot/today" } };

/** The wine it names, as the live question gate reads it. */
export const readSampleNames = async () => ({ wines: [{ producer: "Sample Estate", name: "Sample Reserve" }], places: ["Cellar"] });

/** A context the real builder would produce for OWNER in the derived conversation. */
export function placedContext(turn = 1): TurnContext {
  const base = turnContext();
  return { ...base, actor: { ...base.actor, userId: FAKE_USER, memberId: FAKE_ACTOR },
    place: { businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1, timezone: "UTC" }, conversation: { id: ISSUED, turn } };
}
