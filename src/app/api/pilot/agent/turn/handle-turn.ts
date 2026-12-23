import { ConversationStoreFault, createConversationStore } from "@/adapters/agents/conversation-store";
import type { VenueScope } from "@/domains/agents";
import {
  ADMISSION_REFUSALS, FAILED_TURN, RELOAD_TURN_LIMIT, TURN_UNSURE_TEXT, canonicalId, historyFromTurns, requestHash, resolveConversationClaim,
  runTurn, snapshotTurnContext, turnCompletion, turnResultMessage, type BeginResult, type ConversationOwner, type ConversationStore,
  type TurnContext, type TurnResult,
} from "@/domains/agents/conversation";
import { endedTurn } from "@/domains/agents/conversation/ports";
import { unlessStopped } from "@/domains/agents/conversation/stop";
import { outcomeOf, startTurnTrace, type TurnOutcomeCode, type TurnTrace } from "@/domains/agents/conversation/turn-trace";
import { noteFailure } from "@/lib/observability/note-failure";
import { proposalJson, withProposalScope, type ProposalRequestContext } from "@/lib/pilot/agent-proposal-http";
import { readPilotJson } from "@/lib/pilot/request-body";
import { pilotJson } from "@/lib/pilot/scope-context";

import {
  ASSISTANT_UNAVAILABLE, CONVERSATION_UNAVAILABLE, conversationErrorResponse, storedTurnJson,
} from "../conversations/conversation-http";
import { resolveTurnAssistant, type TurnAssistant } from "./assistant";
import { earlierProposal } from "./earlier-proposal";
import { LOOKUP_LIMIT_MS, STORE_LIMIT_MS, TURN_DEADLINE_MS, WRITE_LIMIT_MS, startDeadline, within } from "./turn-deadline";
import { createTurnLimiter, limitedResponse, type TurnLimiter } from "./turn-limits";
import { turnRequestSchema, type TurnRequest } from "./turn-request";
import { logTraceSink, newTraceId, writeTrace, type TurnTraceSink } from "./turn-trace-sink";
import { lazyTurnWriter, type OpenWriter, type TurnWriter } from "./turn-writer";

/** Test seams. The route passes none, so every request shares one limiter. */
export type TurnHandlerOptions = Readonly<{
  limiter?: TurnLimiter;
  trace?: TurnTraceSink;
  /** Overrides of the time limits, in milliseconds. */
  deadlineMs?: number;
  writeMs?: number;
}>;

const sharedLimiter = createTurnLimiter();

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

/** One conversation-store call that no turn deadline covers. One that hangs is a fault like any other. */
const stored = <T>(call: () => Promise<T>): Promise<T> => within(STORE_LIMIT_MS, call,
  () => new ConversationStoreFault("timeout", { cause: Object.assign(new Error("timeout"), { name: "TimeoutError" }) }));

/** Marks an admitted turn failed after an error; the original error is what the caller sees. */
async function failQuietly(store: ConversationStore, scope: Readonly<VenueScope>, key: TurnKey): Promise<void> {
  try {
    await stored(() => store.complete(scope, { ...key, ...FAILED_TURN }));
  } catch {
    // The turn stays pending and may be admitted again after STALE_PENDING_MS.
  }
}

async function begin(store: ConversationStore, scope: Readonly<VenueScope>, body: TurnRequest, key: TurnKey):
  Promise<BeginResult | Response> {
  try {
    return await stored(() => store.begin(scope, { ...key, startKey: body.startKey ?? null, personText: body.message }));
  } catch (error) {
    return conversationErrorResponse(error);
  }
}

/** Whether this turn already has its outcome. Beginning it again can then only return that outcome, so no limit applies. */
async function isFinished(store: ConversationStore, scope: Readonly<VenueScope>, key: TurnKey): Promise<boolean> {
  try {
    const conversation = await stored(() => store.read(scope, key.conversationId, RELOAD_TURN_LIMIT));
    return conversation?.turns.some((turn) => turn.turn === key.turn && turn.status !== "pending") === true;
  } catch {
    return false;
  }
}

/** Everything one admitted turn works with, resolved before it began. */
type Turn = Readonly<{
  request: ProposalRequestContext; owner: ConversationOwner; expected: Expected; key: TurnKey; body: TurnRequest;
  store: ConversationStore; assistant: TurnAssistant; signal: AbortSignal; openWriter: OpenWriter; writeMs: number; trace: TurnTrace;
}>;

/** The proposal this turn may have made, or "unknown" when it can't be found out in time. */
const lookUpProposal = ({ request, owner, key }: Turn) => within(LOOKUP_LIMIT_MS, () => earlierProposal(request.client, owner, key),
  () => new Error("proposal_lookup_timeout")).catch(() => "unknown" as const);

/** History, context and the model loop, or the response to send when no context could be built. The signal ends any of them. */
async function answerFrom(turn: Turn, writer: TurnWriter): Promise<TurnResult | Response> {
  const { request, expected, key, body, store, assistant, signal, trace } = turn;
  try {
    const history = historyFromTurns(await unlessStopped(signal, () => store.history(expected.scope, key.conversationId, key.turn)), key.turn);
    const built = await unlessStopped(signal, () => assistant.buildContext({
      pilot: structuredClone(request.pilot), conversation: { id: key.conversationId, turn: key.turn }, screen: structuredClone(body.screen),
    }));
    if (built instanceof Response) return built;
    const context = snapshotTurnContext(built);
    if (!context || !contextMatches(context, expected)) {
      noteFailure(null, "ASSISTANT_CONTEXT_MISMATCH");
      return pilotJson(ASSISTANT_UNAVAILABLE, 503);
    }
    return await runTurn({ context, message: body.message, history, model: trace.model(assistant.model), tools: trace.tools(assistant.tools), writer, signal });
  } catch (error) {
    if (signal.aborted) return endedTurn(signal);
    throw error;
  }
}

/** Runs an admitted turn, stores its outcome, and says how it ended for the trace. */
async function runAdmitted(turn: Turn, readmitted: boolean): Promise<{ response: Response; outcome: TurnOutcomeCode }> {
  const { expected, key, store } = turn;
  const reply = { scope: expected.scope, conversation: { id: expected.conversationId, turn: expected.turn } };
  const finish = async (result: TurnResult, message: string, outcome: TurnOutcomeCode) => {
    try {
      await stored(() => store.complete(expected.scope, { ...key, ...turnCompletion(result, message) }));
    } catch (error) {
      return { response: conversationErrorResponse(error), outcome: "error" as const };
    }
    return { response: proposalJson({ ...reply, result, message }), outcome };
  };
  // A turn run again may have prepared something before its first attempt was lost. Then that is its outcome.
  const earlier = readmitted ? await lookUpProposal(turn) : null;
  if (earlier && earlier !== "unknown") return finish(earlier, turnResultMessage(earlier), "earlier_proposal");

  let result: TurnResult;
  let message: string;
  let outcome: TurnOutcomeCode;
  try {
    const writer = lazyTurnWriter(turn.openWriter, turn.signal, turn.writeMs);
    const ran = await answerFrom(turn, writer);
    if (ran instanceof Response) {
      await failQuietly(store, expected.scope, key);
      return { response: ran, outcome: "no_context" };
    }
    // The database may have saved a proposal whose reply was lost. Asking again would prepare a second one.
    const lost = ran.kind === "failed" && ran.reason === "proposal_unavailable" && writer.sent()
      ? await lookUpProposal(turn) ?? (writer.gaveUp() ? "unknown" as const : null) : null;
    result = lost && lost !== "unknown" ? lost : ran;
    outcome = outcomeOf(result);
    const unsure = lost === "unknown" || (earlier === "unknown" && (result.kind === "failed" || result.kind === "refused"));
    message = unsure ? TURN_UNSURE_TEXT : turnResultMessage(result);
  } catch (error) {
    noteFailure(error); // Before the clean-up call, which would hide the call that failed.
    await failQuietly(store, expected.scope, key);
    throw error;
  }
  return finish(result, message, outcome);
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
 *
 * Under load a turn is refused with 429 before it is begun, so it leaves nothing
 * behind and the same question can be asked again (turn-limits.ts). A finished
 * turn asked for again is still given its outcome. A turn that runs out of time
 * is stored as failed (turn-deadline.ts). Each admitted turn leaves one line with
 * no words or ids in it (turn-trace.ts).
 */
export async function handleTurn(request: Request, openWriter: OpenWriter, options: TurnHandlerOptions = {}): Promise<Response> {
  return withProposalScope(request, async (resolved) => {
    const { client, scope, actorUserId, actorId } = resolved;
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
    const store = createConversationStore(client);
    const key: TurnKey = Object.freeze({
      conversationId: expected.conversationId, turn: expected.turn, requestHash: await requestHash(body),
    });
    if (request.signal.aborted) return pilotJson("This was stopped before it started.", 409);
    const place = (options.limiter ?? sharedLimiter).admit(owner);
    if (!place.ok && !(await isFinished(store, expected.scope, key))) return limitedResponse(place);
    // Started before the turn is begun, so it always ends well before the turn could be begun again.
    const deadline = startDeadline(request.signal, options.deadlineMs ?? TURN_DEADLINE_MS);
    try {
      const begun = await begin(store, expected.scope, body, key);
      if (begun instanceof Response) return begun;
      if (begun.outcome === "replay") {
        return proposalJson({ scope: expected.scope, conversation: { id: expected.conversationId, turn: expected.turn }, replay: true,
          turn: storedTurnJson(begun.stored), message: begun.stored.replyText ?? ASSISTANT_UNAVAILABLE });
      }
      if (begun.outcome !== "admitted") return proposalJson({ code: begun.outcome, message: ADMISSION_REFUSALS[begun.outcome] }, 409);

      const trace = startTurnTrace(newTraceId());
      let outcome: TurnOutcomeCode = "error";
      try {
        const ran = await runAdmitted({ request: resolved, owner, expected, key, body, store, assistant, signal: deadline.signal,
          openWriter, writeMs: options.writeMs ?? WRITE_LIMIT_MS, trace }, begun.readmitted);
        outcome = ran.outcome;
        return ran.response;
      } finally {
        writeTrace(options.trace ?? logTraceSink, () => trace.record(outcome));
      }
    } finally {
      deadline.clear();
      if (place.ok) place.release();
    }
  });
}
