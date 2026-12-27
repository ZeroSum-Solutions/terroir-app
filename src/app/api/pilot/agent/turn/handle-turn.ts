import { createConversationStore } from "@/adapters/agents/conversation-store";
import type { VenueScope } from "@/domains/agents";
import {
  ADMISSION_REFUSALS, FAILED_TURN, RELOAD_TURN_LIMIT, TURN_UNSURE_TEXT, canonicalId, historyFromTurns, requestHash, resolveConversationClaim,
  runTurn, snapshotTurnContext, turnCompletion, turnResultMessage, type BeginResult, type ConversationOwner, type ConversationStore,
  type StoredTurn, type TurnContext, type TurnResult,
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
import { lookUpProposal } from "./earlier-proposal";
import { recoverTurn } from "./recover-turn";
import { stored } from "./store-call";
import { TURN_DEADLINE_MS, WRITE_LIMIT_MS, startDeadline } from "./turn-deadline";
import { createTurnLimiter, limitedResponse, type TurnLimiter, type TurnPlace } from "./turn-limits";
import { recoverRequestSchema, turnRequestSchema, type TurnRequest } from "./turn-request";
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

/** Marks an admitted turn failed after an error; the original error is what the caller sees. */
async function failQuietly(store: ConversationStore, scope: Readonly<VenueScope>, key: TurnKey): Promise<void> {
  try {
    await stored(() => store.complete(scope, { ...key, ...FAILED_TURN }));
  } catch {
    // The turn stays pending and may be admitted again after STALE_PENDING_MS.
  }
}

/**
 * Undoes a begun turn that got no place, so nothing is left of a question said
 * not to be sent. A first turn's chat is the one its begin just made again after
 * the person forgot it, and holds nothing else. Any other turn is marked failed.
 */
async function takeBack(store: ConversationStore, scope: Readonly<VenueScope>, key: TurnKey): Promise<void> {
  const gone = key.turn === 1 && await stored(() => store.forget(scope, key.conversationId)).catch(() => false);
  if (!gone) await failQuietly(store, scope, key);
}

async function begin(store: ConversationStore, scope: Readonly<VenueScope>, body: TurnRequest, key: TurnKey):
  Promise<BeginResult | Response> {
  try {
    return await stored(() => store.begin(scope, { ...key, startKey: body.startKey ?? null, personText: body.message }));
  } catch (error) {
    return conversationErrorResponse(error);
  }
}

const refusedAdmission = (code: keyof typeof ADMISSION_REFUSALS) => proposalJson({ code, message: ADMISSION_REFUSALS[code] }, 409);

/**
 * A place for a turn, or the response to send. A turn that already has its
 * outcome takes none (null): asking for it again does no work, so no limit
 * applies. When no place is free, a turn that is still running is said to be
 * running, because "wasn't sent" would be false and would invite a second one.
 */
async function takePlace(limiter: TurnLimiter, owner: ConversationOwner, store: ConversationStore, scope: Readonly<VenueScope>, key: TurnKey, signal: AbortSignal):
  Promise<TurnPlace | null | Response> {
  const known = await stored(() => store.find(scope, key.conversationId, key.turn)).then((turn) => ({ turn }), (error: unknown) => ({ error }));
  if (signal.aborted) return pilotJson("This was stopped before it started.", 409);
  if ("turn" in known && known.turn && known.turn.status !== "pending") return null;
  const place = limiter.admit(owner);
  if (place.ok) return place;
  if ("error" in known) return conversationErrorResponse(known.error); // It may be running, so nothing is said about whether it was sent.
  if (known.turn) return refusedAdmission(known.turn.requestHash === key.requestHash ? "in_progress" : "changed");
  return limitedResponse(place);
}

/** Everything one admitted turn works with, resolved before it began. */
type Turn = Readonly<{
  request: ProposalRequestContext; owner: ConversationOwner; expected: Expected; key: TurnKey; body: TurnRequest;
  store: ConversationStore; assistant: TurnAssistant; signal: AbortSignal; openWriter: OpenWriter; writeMs: number; trace: TurnTrace;
}>;

/** Marks a found proposal when the simpler assistant prepared it, as the turn itself would have. */
function preparedBy(model: TurnAssistant["model"], found: Awaited<ReturnType<typeof madeBy>>) {
  if (!found || found === "unknown") return found;
  try {
    return model.report?.().simpler === true ? { ...found, simpler: true as const } : found;
  } catch {
    return found;
  }
}

const madeBy = ({ request, owner, key }: Turn) => lookUpProposal(request.client, owner, key);

/**
 * The stored turns the model may be shown, or how the turn ends without one. A
 * live model is shown only accepted turns that were answered, judged on their whole stored text. When
 * the chat or the venue's names can't be read, the live model isn't asked at all.
 */
async function earlierTurns({ expected, key, body, store, assistant, signal }: Turn, context: TurnContext): Promise<readonly StoredTurn[] | TurnResult> {
  const { accept } = assistant;
  if (!accept) return unlessStopped(signal, () => store.history(expected.scope, key.conversationId, key.turn));
  try {
    const chat = await unlessStopped(signal, () => store.read(expected.scope, key.conversationId, RELOAD_TURN_LIMIT, key.turn));
    if (!chat) return { kind: "failed", reason: "model_unavailable" };
    return await unlessStopped(signal, () => accept(context, chat.turns.filter(({ status, resultKind }) => status === "answered" && resultKind !== "refused"), body.message)) ?? { kind: "refused", reason: "question_not_taken" };
  } catch (error) {
    if (signal.aborted) throw error;
    noteFailure(error);
    return { kind: "failed", reason: "model_unavailable" };
  }
}

type Answered = Readonly<{ result: TurnResult; accepted?: true }>;

/** History, context and the model loop, or the response to send when no context could be built. The signal ends any of them. */
async function answerFrom(turn: Turn, writer: TurnWriter): Promise<Answered | Response> {
  const { request, expected, key, body, assistant, signal, trace } = turn;
  let accepted: { accepted?: true } = {};
  try {
    const built = await unlessStopped(signal, () => assistant.buildContext({
      pilot: structuredClone(request.pilot), conversation: { id: key.conversationId, turn: key.turn }, screen: structuredClone(body.screen),
    }));
    if (built instanceof Response) return built;
    const context = snapshotTurnContext(built);
    if (!context || !contextMatches(context, expected)) {
      noteFailure(null, "ASSISTANT_CONTEXT_MISMATCH");
      return pilotJson(ASSISTANT_UNAVAILABLE, 503);
    }
    const earlier = await earlierTurns(turn, context);
    if ("kind" in earlier) return { result: earlier };
    if (assistant.accept) accepted = { accepted: true };
    const history = historyFromTurns(earlier, key.turn);
    return { result: await runTurn({ context, message: body.message, history, model: assistant.model, tools: trace.tools(assistant.tools), writer, signal }), ...accepted };
  } catch (error) {
    if (signal.aborted) return { result: endedTurn(signal), ...accepted };
    throw error;
  }
}

/** Runs an admitted turn, stores its outcome, and says how it ended for the trace. */
async function runAdmitted(turn: Turn, readmitted: boolean): Promise<{ response: Response; outcome: TurnOutcomeCode }> {
  const { expected, key, store } = turn;
  const reply = { scope: expected.scope, conversation: { id: expected.conversationId, turn: expected.turn } };
  const finish = async (result: TurnResult, message: string, outcome: TurnOutcomeCode, accepted?: true) => {
    try {
      await stored(() => store.complete(expected.scope, { ...key, ...turnCompletion(result, message), ...(accepted ? { accepted } : {}) }));
    } catch (error) {
      return { response: conversationErrorResponse(error), outcome: "error" as const };
    }
    return { response: proposalJson({ ...reply, result, message }), outcome };
  };
  // A turn run again may have prepared something before its first attempt was lost. Then that is its outcome.
  const earlier = readmitted ? await madeBy(turn) : null;
  if (earlier && earlier !== "unknown") return finish(earlier, turnResultMessage(earlier), "earlier_proposal");
  // Running it again could end in words that say nothing of the proposal that may be waiting on Today.
  if (earlier === "unknown") {
    const unsure = { kind: "failed", reason: "proposal_unavailable" } as const;
    return finish(unsure, TURN_UNSURE_TEXT, outcomeOf(unsure));
  }

  let result: TurnResult;
  let message: string;
  let outcome: TurnOutcomeCode;
  let accepted: true | undefined;
  try {
    const writer = lazyTurnWriter(turn.openWriter, turn.signal, turn.writeMs);
    const answered = await answerFrom(turn, writer);
    if (answered instanceof Response) {
      await failQuietly(store, expected.scope, key);
      return { response: answered, outcome: "no_context" };
    }
    const ran = answered.result;
    accepted = answered.accepted;
    // The database may have saved a proposal whose reply was lost. Asking again would prepare a second one.
    const lost = ran.kind === "failed" && ran.reason === "proposal_unavailable" && writer.sent()
      ? preparedBy(turn.assistant.model, await madeBy(turn)) ?? (writer.gaveUp() ? "unknown" as const : null) : null;
    result = lost && lost !== "unknown" ? lost : ran;
    outcome = outcomeOf(result);
    message = lost === "unknown" ? TURN_UNSURE_TEXT : turnResultMessage(result);
  } catch (error) {
    noteFailure(error); // Before the clean-up call, which would hide the call that failed.
    await failQuietly(store, expected.scope, key);
    throw error;
  }
  // A turn that ended without an answer has nothing a later question could go on with.
  return finish(result, message, outcome, result.kind === "answer" || result.kind === "proposal" ? accepted : undefined);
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
 * isn't run when it can't look, because one may be waiting; so does a turn whose own proposal was sent but not answered. A refused turn
 * carries its admission outcome as `code`, so the sheet can tell a question that
 * is still running from one that was changed. The route stays closed behind the proxy.
 *
 * Under load a turn is refused with 429 before it is begun, so it leaves nothing
 * behind and the same question can be asked again (turn-limits.ts). A finished
 * turn asked for again is still given its outcome. A turn that runs out of time
 * is stored as failed (turn-deadline.ts). Each admitted turn leaves one line with
 * no words or ids in it (turn-trace.ts).
 *
 * A body with `recover` ends a turn that was left unfinished, without running it
 * again (recover-turn.ts).
 */
export async function handleTurn(request: Request, openWriter: OpenWriter, options: TurnHandlerOptions = {}): Promise<Response> {
  return withProposalScope(request, async (resolved) => {
    const { client, scope, actorUserId, actorId } = resolved;
    const sent = await readPilotJson(request);
    const recovery = recoverRequestSchema.safeParse(sent);
    if (recovery.success) return recoverTurn(resolved, recovery.data);
    const parsed = turnRequestSchema.safeParse(sent);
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
    const limiter = options.limiter ?? sharedLimiter;
    const taken = await takePlace(limiter, owner, store, expected.scope, key, request.signal);
    if (taken instanceof Response) return taken;
    let place = taken;
    // Started before the turn is begun, so it always ends well before the turn could be begun again.
    const deadline = startDeadline(request.signal, options.deadlineMs ?? TURN_DEADLINE_MS);
    try {
      const begun = await begin(store, expected.scope, body, key);
      if (begun instanceof Response) return begun;
      if (begun.outcome === "replay") {
        return proposalJson({ scope: expected.scope, conversation: { id: expected.conversationId, turn: expected.turn }, replay: true,
          turn: storedTurnJson(begun.stored), message: begun.stored.replyText ?? ASSISTANT_UNAVAILABLE });
      }
      if (begun.outcome !== "admitted") return refusedAdmission(begun.outcome);
      if (!place) {
        // It had its outcome a moment ago, so its chat was forgotten since. Now it is a new turn, and needs a place like any other.
        const late = limiter.admit(owner);
        if (!late.ok) {
          await takeBack(store, expected.scope, key);
          return limitedResponse(late);
        }
        place = late;
      }

      const trace = startTurnTrace(newTraceId());
      let outcome: TurnOutcomeCode = "error";
      try {
        // Watched from here, so a turn that ends before its model is asked still names it.
        const watched = { ...assistant, model: trace.model(assistant.model) };
        const ran = await runAdmitted({ request: resolved, owner, expected, key, body, store, assistant: watched, signal: deadline.signal,
          openWriter, writeMs: options.writeMs ?? WRITE_LIMIT_MS, trace }, begun.readmitted);
        outcome = ran.outcome;
        return ran.response;
      } finally {
        writeTrace(options.trace ?? logTraceSink, () => trace.record(outcome));
      }
    } finally {
      deadline.clear();
      place?.release();
    }
  });
}
