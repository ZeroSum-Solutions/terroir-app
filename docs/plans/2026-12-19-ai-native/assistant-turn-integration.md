# Assistant turn: integration note

This note covers how slices 1 to 3 were joined into one assistant turn. It lists what is
wired, what each part was proven against, and what must happen before anyone can reach the route.
The route is still closed: it answers 404 through the proxy for signed-in and signed-out callers alike.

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
  - Every result is row-capped and carries evidence references.
  - Stock figures are advisory: an observation as of each record's `asOf`, never a
    precondition checked at confirmation.
- **Turn loop and proposals** (slice 3, `src/domains/agents/conversation/`, `src/adapters/agents/`).
  - The loop runs under a tool-call ceiling, a fault budget and an evidence limit.
  - The only write is a receiving proposal through the existing replay-safe proposal function.
  - A proposal id is derived from the turn (business, venue, user, conversation, turn).
    A retried turn replays the same proposal. A changed request on the same turn is
    refused with `STOCK_OPERATION_CONFLICT`.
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
| A changed request on the same turn is refused and creates no second proposal | Same mock | `route.e2e.test.ts` |
| Cost is hidden under a venue grant without `view_cost`, even under a wider business grant | Real context builder and grants, fake ports | `turn-cost.test.ts` |
| Uppercase scope ids are refused with exactly 403 | Route test | `route.e2e.test.ts` |
| Ceilings, fault budget, evidence limit, refusal mapping | Scripted model, fake ports | `src/domains/agents/conversation/` |
| The route stays unreachable | Proxy test | `proxy.test.ts` |
| Context, entity lookup and tool reads respect row-level security on a real database | Live suites on the local synthetic stack | `agent-context-live`, `agent-context-entities-live`, `agent-tools-live` |

The live suites run only through `pnpm verify:phase <suite>`. Before it hands over any
live environment variables, the runner does four things:

- takes the stack lock;
- verifies the candidate stack, its container ownership, its loopback ports and its
  migration history;
- checks that the database behind the URL is the project's own container;
- issues a one-time verification marker.

A suite that receives live variables without a matching marker fails instead of skipping.
The suites use synthetic data in a reserved id block. On each run the runner restores any
place or grant flag that a failed earlier run left changed.

## Follow-ups before the route opens

1. **Route policy after Lens.** Add the route to the pilot route policy once the Lens branch
   that owns that file has landed. Then flip `proxy.test.ts`.
2. **Conversation state.** Add a migration that stores the owner, the start key, the
   accepted turn sequence and each replay outcome, all written atomically. Its tests must
   cover concurrent retries and skipped, stale and changed turns. Until that exists, the
   same intention sent under two turn numbers gives two independent proposals.
3. **Real model budgets.** Before a real model is connected, size the transcript and
   per-result budgets. A worst-case tool result at the row ceiling, with long labels, is
   about 440 KB of text. That fits inside the snapshot cap but is far past a model context.
4. **Uncounted bottles detector.** The screen description now says only that uncounted
   bottles are possible, and the check stops past a fixed number of places. A server-side
   detector should replace that hint with a count.
5. **Inactive places.** The stock reader sees active places only. Add a count of stock
   held at inactive places so an answer can say what it left out.
6. **Fresh balance check.** Before any recommendation that depends on a stock quantity is
   enabled, add a balance check at confirmation time.
7. **Agent viewer provisioning.** The shared pilot fixture now refuses live variables that
   did not come from `pnpm verify:phase`, so the read-only agent viewer can no longer be
   provisioned by hand. Add a provisioning entry point under that runner.
8. **Canonical scope selection.** When scope selection becomes case-insensitive, change
   the uppercase-scope test from 403 to the canonical result.
