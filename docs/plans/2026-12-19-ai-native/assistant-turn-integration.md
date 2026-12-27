# Assistant turn: integration note

This note covers how the assistant turn loop, durable conversation state, proposal
writers, stock summary reads, and model selection are wired together, what each part
was proven against, and what follow-ups remain before enabling an external live LLM
provider.

**Current route status:** `POST /api/pilot/agent/turn` and
`GET`/`DELETE /api/pilot/agent/conversations/[id]` are open in
`src/lib/pilot/route-policy.ts`. The proxy forwards same-origin `POST` requests to the
turn handler, rejects cross-origin `POST` with `403`, and denies non-`POST` methods
with `404` (`src/app/api/pilot/agent/turn/proxy.test.ts`).

## What is wired

- **Route & policy.** `POST /api/pilot/agent/turn` (`src/app/api/pilot/agent/turn/`)
  is registered in `src/lib/pilot/route-policy.ts` alongside the direct proposal and
  conversation routes. The handler validates the request at the boundary (`message`,
  `startKey` or `conversationId`, `turn`, and `screen`). Scope is never trusted from
  the body: the server resolves it from the session and query and builds the turn
  context itself.
- **Context** (`src/domains/agents/context/`, `src/adapters/agents/context/`).
  The server resolves the actor, business, venue, role and capabilities from the grants.
  A venue grant wins over a business grant. Cost is shown only when the selected grant
  carries `view_cost`.
- **Durable conversations (migration `0171_agent_conversation_state.sql`).**
  Conversations are derived, owner-bound, and stored atomically in PostgreSQL
  (`public.agent_conversations` and `public.agent_conversation_turns`).
  - `begin` admits `turn = last_turn + 1` under row locks before context is built or
    the model runs; retries with the same `requestHash` replay the stored outcome
    without re-calling the model or proposal writer; skipped, stale, changed, or
    in-progress turns are refused (`409`).
  - Model history comes from stored answered turns, never from client-supplied text.
- **Read tools & stock summary (migration `0174_agent_stock_summary.sql`).**
  - The ports read through the per-request authenticated client under row-level
    security. Stock is read once per turn.
  - Migration `0174` (`public.pilot_stock_summary`) serves bounded, keyset-paged,
    grouped stock summaries directly in the database so large venues answer without
    paging every sealed bottle.
  - Every result and evidence list is row-capped; a turn with no retained evidence
    answers with `grounded: false`. Stock figures remain advisory observations as of
    each record's `asOf`.
- **Turn loop and proposals (migrations `0170` & `0172_agent_count_proposals.sql`).**
  - The loop runs under a tool-call ceiling, fault budget, and evidence limit.
  - The turn can propose either a receiving commit (`0170`) or an exact count commit
    (`0172`, `count.commit`) through the replay-safe proposal-only writer.
  - A proposal id is derived from the turn `(business, venue, user, conversation, turn)`.
    Replays with the same binding return the original proposal; changed bindings on
    the same turn are refused with `STOCK_OPERATION_CONFLICT`.
  - Nothing changes stock until a person confirms on the proposal confirmation route.
- **Model selection (`TERROIR_AGENT_MODEL`).**
  - Unset or any unrecognized value (default): runs a fresh per-request scripted
    offline model (`createOfflineModel()`), making zero network calls.
  - `"guided-demo"`: runs a fresh per-request keyless deterministic guided demo model
    (`src/adapters/agents/demo-model/`) capable of stock lookups and count proposals
    without external API credentials.
  - `"live"`: selects the live pilot model adapter (`createLivePilotModel`, failing
    closed unless server provider configuration and tenant consent policy allow
    outbound calls, with `guided-demo` fallback). `GET /api/health?readiness=1`
    reports `assistantMode: "offline" | "guided-demo" | "live"` without echoing raw
    env strings or credentials.

## What is proven, and against what

| Claim | Proven with | Where |
|---|---|---|
| Same-origin `POST /api/pilot/agent/turn` forwarded; cross-origin `403`; other methods `404` | Proxy + live `route-policy.ts` | `src/app/api/pilot/agent/turn/proxy.test.ts` |
| Durable turn admission, replay, stale/skipped/changed `409`, stored history | Route state & conversation suites + migration `0171` | `route.state.test.ts`, `route.conversation.test.ts` |
| Receiving (`0170`) and exact count (`0172`) proposals + replay conflict enforcement | Route E2E & count suites | `route.e2e.test.ts`, `route.count.test.ts` |
| Cost hidden under a venue grant without `view_cost` | Real context builder and grants | `turn-cost.test.ts` |
| `TERROIR_AGENT_MODEL` selection (`offline` default, `guided-demo` keyless model) and readiness reporting | Assistant & health suites | `assistant.test.ts`, `src/health-endpoint.test.ts` |
| Read ports & `0174` stock summary on local synthetic stack | Guarded live runner (`pnpm verify:phase`) | `agent-context-live.test.ts`, `agent-tools-live.test.ts` |

## Remaining follow-ups before live provider enablement

1. **Real model context budgets.** Before connecting an external live provider, size
   transcript and per-result token budgets so large tool results at the row ceiling
   stay safely inside provider limits.
2. **Uncounted bottles detector.** Replace the bounded place hint in screen
   descriptions with a server-side count of uncounted bottles.
3. **Inactive places.** Report a count of stock held at inactive places alongside
   active-place stock reads so answers state what was omitted.
4. **Fresh balance check.** Before enabling any recommendation that depends on stock
   quantity, add a balance check at confirmation time.
5. **Canonical scope selection.** When scope selection becomes case-insensitive,
   update the uppercase-scope test from `403` to the canonical result.
6. **What a live model says.** Check a live model's own words before one is switched on:
   figures that no read gave, and claims of having saved something that only a person
   can confirm. A start is on the branch `feat/ask-turn-checks-main`.
