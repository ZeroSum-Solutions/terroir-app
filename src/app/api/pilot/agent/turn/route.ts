import { createConversationStore } from "@/adapters/agents/conversation-store";
import { createProposalOnlyWriter } from "@/adapters/agents/proposal-only-client";
import type { CountProposalWriter, ProposalWriter, VenueScope } from "@/domains/agents";
import {
  ADMISSION_REFUSALS, FAILED_TURN, TURN_UNSURE_TEXT, TurnStopped, canonicalId, historyFromTurns, requestHash, resolveConversationClaim, runTurn,
  snapshotTurnContext, turnCompletion, turnResultMessage, type BeginResult, type ConversationStore, type TurnContext,
} from "@/domains/agents/conversation";
import { proposalJson, withProposalScope } from "@/lib/pilot/agent-proposal-http";
import { readPilotJson } from "@/lib/pilot/request-body";
import { pilotJson } from "@/lib/pilot/scope-context";

import {
  ASSISTANT_UNAVAILABLE, CONVERSATION_UNAVAILABLE, conversationErrorResponse, storedTurnJson,
} from "../conversations/conversation-http";
import { resolveTurnAssistant } from "./assistant";
import { earlierProposal } from "./earlier-proposal";
import { turnRequestSchema, type TurnRequest } from "./turn-request";
import { noteFailure } from "@/lib/observability/note-failure";

/**
 * Built only when the turn proposes (a receipt or an exact count), on the person's session with a propose-only
 * transport. Building it takes a moment, so Stop is looked at once more before anything is sent. `sent()` says
 * whether a proposal went out, since then it may exist whatever came back.
 */
function lazyProposalOnlyWriter(signal: AbortSignal): ProposalWriter & CountProposalWriter & { sent(): boolean } {
  let sent = false;
  const ready = async () => {
    const writer = await createProposalOnlyWriter();
    if (signal.aborted) throw new TurnStopped();
    sent = true;
    return writer;
  };
  return {
    sent: () => sent,
    propose: async (scope, draft) => (await ready()).propose(scope, draft),
    proposeCount: async (scope, intent, agentRole) => (await ready()).proposeCount(scope, intent, agentRole),
  };
}

type Expected = Readonly<{
  scope: Readonly<VenueScope>; actorUserId: string; actorId: string; conversationId: string; turn: number;
}>;

/**
 * The built context must name exactly the resolved place, the signed-in user,
 * the ledger actor (`memberId`) and the verified conversation turn.
 */
function contextMatches(context: Readonly<TurnContext>, expected: Expected): boolean {
  return context.place.businessId === expected.scope.businessId && context.place.venueId === expected.scope.venueId
    && context.actor.userId === expected.actorUserId && context.actor.memberId === expected.actorId
    && context.conversation.id === expected.conversationId && context.conversation.turn === expected.turn;
}

type TurnKey = Readonly<{ conversationId: string; turn: number; requestHash: string }>;

/** Marks an admitted turn failed after an error; the original error is what the caller sees. */
async function failQuietly(store: ConversationStore, scope: Readonly<VenueScope>, key: TurnKey): Promise<void> {
  try {
    await store.complete(scope, { ...key, ...FAILED_TURN });
  } catch {
    // The turn stays pending and may be admitted again after STALE_PENDING_MS.
  }
}

async function begin(store: ConversationStore, scope: Readonly<VenueScope>, body: TurnRequest, key: TurnKey):
  Promise<BeginResult | Response> {
  try {
    return await store.begin(scope, { ...key, startKey: body.startKey ?? null, personText: body.message });
  } catch (error) {
    return conversationErrorResponse(error);
  }
}

/**
 * One assistant turn for the selected venue. The answer is text or at most one
 * proposal (a receive or an exact count); a person confirms, rejects or undoes it on the existing
 * proposal routes. Nothing here changes stock.
 *
 * Conversations are derived and owner-bound (see conversation-id.ts), and the
 * server keeps their state (migration 0171): a first turn sends a `startKey`
 * and gets the derived id back in `conversation`; a later turn sends that id.
 * The turn is begun in the store BEFORE context is built or the model is
 * called. Only an admitted turn does work; the same request again returns the
 * stored outcome without calling the model or the proposal writer; a changed,
 * skipped, stale or still-running turn is refused (409). Model history comes
 * from the stored answered turns, never from the request. A person's Stop
 * aborts the request: seen before the turn begins it leaves no turn, seen
 * before the proposal write is sent it stores the turn as failed, and after
 * that the outcome is finished and stored. A turn admitted again after its first
 * attempt was lost first looks for the proposal that attempt may have made, and
 * so does a turn whose own proposal was sent but not answered. A refused turn
 * carries its admission outcome as `code`, so the sheet can tell a question that
 * is still running from one that was changed. The route stays closed behind the proxy.
 */
export async function POST(request: Request): Promise<Response> {
  return withProposalScope(request, async ({ client, scope, actorUserId, actorId, pilot }) => {
    const parsed = turnRequestSchema.safeParse(await readPilotJson(request));
    if (!parsed.success) return pilotJson("Check the message details.", 400);
    const assistant = resolveTurnAssistant(client);
    if (!assistant) { noteFailure(null, "ASSISTANT_NOT_CONFIGURED"); return pilotJson("The assistant is not configured.", 503); }
    const body: TurnRequest = parsed.data;
    const owner = { userId: canonicalId(actorUserId), actorId: canonicalId(actorId),
      businessId: canonicalId(scope.businessId), venueId: canonicalId(scope.venueId) };
    const claim = body.startKey !== undefined ? { startKey: body.startKey, turn: body.turn }
      : { conversationId: body.conversationId!, turn: body.turn };
    const conversation = await resolveConversationClaim(owner, claim);
    if (!conversation) return pilotJson(CONVERSATION_UNAVAILABLE, 409);
    // Kept apart from anything the builder receives, so the builder cannot move what it is checked against.
    const expected: Expected = Object.freeze({
      scope: Object.freeze({ businessId: owner.businessId, venueId: owner.venueId }),
      actorUserId: owner.userId, actorId: owner.actorId, conversationId: conversation.id, turn: conversation.turn,
    });
    const reply = { scope: expected.scope, conversation: { id: expected.conversationId, turn: expected.turn } };
    const store = createConversationStore(client);
    const key: TurnKey = Object.freeze({
      conversationId: expected.conversationId, turn: expected.turn, requestHash: await requestHash(body),
    });
    if (request.signal.aborted) return pilotJson("This was stopped before it started.", 409);
    const begun = await begin(store, expected.scope, body, key);
    if (begun instanceof Response) return begun;
    if (begun.outcome === "replay") {
      return proposalJson({ ...reply, replay: true, turn: storedTurnJson(begun.stored),
        message: begun.stored.replyText ?? ASSISTANT_UNAVAILABLE });
    }
    if (begun.outcome !== "admitted") return proposalJson({ code: begun.outcome, message: ADMISSION_REFUSALS[begun.outcome] }, 409);

    let completion: ReturnType<typeof turnCompletion>;
    let answer: Response;
    // A turn run again may have prepared something before its first attempt was lost. Then that is its outcome.
    const earlier = begun.readmitted ? await earlierProposal(client, owner, key) : null;
    if (earlier && earlier !== "unknown") {
      const message = turnResultMessage(earlier);
      try {
        await store.complete(expected.scope, { ...key, ...turnCompletion(earlier, message) });
      } catch (error) {
        return conversationErrorResponse(error);
      }
      return proposalJson({ ...reply, result: earlier, message });
    }
    try {
      const history = historyFromTurns(await store.history(expected.scope, key.conversationId, key.turn), key.turn);
      const built = await assistant.buildContext({
        pilot: structuredClone(pilot), conversation: { ...conversation }, screen: structuredClone(body.screen),
      });
      if (built instanceof Response) {
        await failQuietly(store, expected.scope, key);
        return built;
      }
      const context = snapshotTurnContext(built);
      if (!context || !contextMatches(context, expected)) {
        await failQuietly(store, expected.scope, key);
        noteFailure(null, "ASSISTANT_CONTEXT_MISMATCH");
        return pilotJson(ASSISTANT_UNAVAILABLE, 503);
      }
      const writer = lazyProposalOnlyWriter(request.signal);
      const ran = await runTurn({
        context, message: body.message, history, model: assistant.model, tools: assistant.tools, writer, signal: request.signal,
      });
      // The database may have saved a proposal whose reply was lost. Asking again would prepare a second one.
      const lost = ran.kind === "failed" && ran.reason === "proposal_unavailable" && writer.sent()
        ? await earlierProposal(client, owner, key) : null;
      const result = lost && lost !== "unknown" ? lost : ran;
      const unsure = lost === "unknown" || (earlier === "unknown" && (result.kind === "failed" || result.kind === "refused"));
      const message = unsure ? TURN_UNSURE_TEXT : turnResultMessage(result);
      completion = turnCompletion(result, message);
      answer = proposalJson({ ...reply, result, message });
    } catch (error) {
      noteFailure(error); // Before the clean-up call, which would hide the call that failed.
      await failQuietly(store, expected.scope, key);
      throw error;
    }
    try {
      await store.complete(expected.scope, { ...key, ...completion });
    } catch (error) {
      return conversationErrorResponse(error);
    }
    return answer;
  });
}
