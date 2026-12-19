# Assistant turn: integration note

This note covers how slices 1 to 3 were joined into one assistant turn. It lists what is
wired, what each part was proven against, and what must happen before anyone can reach the route.
The route is still closed: it answers 404 through the proxy for signed-in and signed-out callers alike.

The join is proven against fakes only. The read ports it calls are also proven on the local
synthetic stack through the guarded live runner (see the end of the proof table).

## What is wired

- **Route.** `POST /api/pilot/agent/turn` (`src/app/api/pilot/agent/turn/`) validates the
  request at the boundary. The body carries the message, a short text history, the
  conversation reference, the turn number and the screen (route and an optional selected
  entity). Scope is not in the body: the server resolves it from the session and query, as
  every pilot route does, and builds the turn context itself.
- **Context** (slice 1, `src/domains/agents/context/`, `src/adapters/agents/context/`).
  The server resolves the actor, business, venue, role and capabilities from the grants.
  A venue grant wins over a business grant. Cost is shown only when the selected grant
  carries `view_cost`.
- **Read tools** (slice 2, `src/domains/agents/tools/`, `src/adapters/agents/tools/`).
  There are four tools: stock on hand, recent receiving, bottle history and screen
  description of an entity.
  - The ports read through the same per-request authenticated client as the rest of the
    request, so row-level security applies.
  - Stock is read once per turn.
  - Every result is row-capped, and so are its evidence references. A result with nothing
    to show can carry no evidence: an unknown bottle, an entity that cannot be described,
    or an empty receiving window. A turn in which no call kept evidence answers with
    `grounded: false`.
  - Stock figures are advisory: an observation as of each record's `asOf`, never a
    precondition checked at confirmation.
- **Turn loop and proposals** (slice 3, `src/domains/agents/conversation/`, `src/adapters/agents/`).
  - The loop runs under a tool-call ceiling, a fault budget and an evidence limit.
  - The only write is a receiving proposal through the existing replay-safe proposal function.
  - A proposal id is derived from the turn (business, venue, user, conversation, turn).
    The database compares what is stored under that id: its author, kind, operation key
    and binding (the approval, package, count and source reference it proposes). A retry
    with the same binding replays the first proposal. A request on the same turn whose
    binding changed is refused with `STOCK_OPERATION_CONFLICT`.
  - Nothing changes stock until a person confirms.
- **Model.** The only model is the scripted fake behind the model port. No network model
  call is made, and no provider is configured.
- **Conversations** are derived, owner-bound and unordered, with no durable issuance.
  An id is valid only for the owner it was derived for. The server does not record turn
  order or outcomes.

## What is proven, and against what

| Claim | Proven with | Where |
|---|---|---|
| Six bottles proposed, the same summary and message on a replay | Route test with a mocked proposal function that enforces replay conflicts | `route.e2e.test.ts` |
| A changed proposal binding on the same turn is refused and creates no second proposal | Same mock | `route.e2e.test.ts` |
| Cost is hidden under a venue grant without `view_cost`, even under a wider business grant, on a successful read of the receipt | Real context builder and grants, fake ports | `turn-cost.test.ts` |
| Uppercase scope ids are refused with exactly 403 | Route test | `route.e2e.test.ts` |
| Ceilings, fault budget, evidence limit, refusal mapping | Scripted model, fake ports | `src/domains/agents/conversation/` |
| The route stays unreachable | Proxy test | `proxy.test.ts` |

Not proven: a whole turn or a proposal against a real database. The read ports are proven at
the local runtime layer only. On 2026-12-19, `pnpm verify:phase` ran the context suites
(`agent-context-live.test.ts`, `agent-context-entities-live.test.ts`) and the tool-read suite
(`agent-tools-live.test.ts`) on the local synthetic stack: 9 passed, none skipped. The viewer
denial suite and the fixture suite passed 32 of 32 (a dated result from that day's branch; the
counts change as the suites change, so rerun them rather than quote this). Nothing hosted was run.

## Follow-ups before the route opens

1. **Route policy after Lens.** Add the route to the pilot route policy once the Lens branch
   that owns that file has landed. Then flip `proxy.test.ts`.
2. **Conversation state.** Add a migration that stores the owner, the start key, the
   accepted turn sequence and each replay outcome, all written atomically. Its tests must
   cover concurrent retries and skipped, stale and changed turns. Until that exists, the
   same intention sent under two turn numbers gives two independent proposals.
3. **Real model budgets.** Before a real model is connected, size the transcript and
   per-result budgets. A worst-case tool result at the row ceiling, with long labels, is
   about 440,000 UTF-16 code units of JSON (JavaScript string length, as the test measures
   it). The encoded byte size was not measured. It fits inside the snapshot cap but is far
   past a model context.
4. **Uncounted bottles detector.** The screen description now says only that uncounted
   bottles are possible, and the check stops past a fixed number of places. A server-side
   detector should replace that hint with a count.
5. **Inactive places.** The stock reader sees active places only. Add a count of stock
   held at inactive places so an answer can say what it left out.
6. **Fresh balance check.** Before any recommendation that depends on a stock quantity is
   enabled, add a balance check at confirmation time.
7. **Canonical scope selection.** When scope selection becomes case-insensitive, change
   the uppercase-scope test from 403 to the canonical result.
