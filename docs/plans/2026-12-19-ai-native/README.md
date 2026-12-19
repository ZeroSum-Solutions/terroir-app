# AI-native Terroir: architecture and slices

Date: 2026-12-19 · Status: PROPOSED. Planning material. Nothing here changes the migration
manifest or the scope list until a slice lands with its own pull request.

## Goal

Terroir should feel like a frontier model that was made for running a cellar. The assistant
knows wine, knows the market, knows the venue and the person, knows the page and the bottle
on screen, and gets better with use. It must hold for thousands of tenants.

The defining moment: open a count, ask "why are we short three bottles?", get an answer
backed by the actual movements, and resolve it on the same screen.

## Principles

1. **One ledger.** All new intelligence reads the pilot ledger (`stock_*`,
   `physical_bottles`). The legacy assistant route reads `wines` and `inventory_items` and is
   not extended.
2. **The server builds the context.** The browser sends hints. The server resolves every
   id against current authority.
3. **One implementation for people and agents.** A button, a chat request, the CLI and MCP
   call the same domain handler.
4. **A person confirms every write.** An agent or a device proposes. Only a person
   confirms, rejects or undoes.
5. **Numbers are computed.** Quantities, prices, permissions and reconciliation are
   deterministic code. The model interprets and explains, cites evidence, and says so when
   data is missing or stale.
6. **Provable without a key.** Every model call goes through one port with a scripted fake.
7. **No private data leaves the app by default.** Sending data to a provider needs tenant
   policy, consent, a field allowlist and a budget.

## AgentContext

A versioned object assembled on the server for every turn.

| Part | Contents |
|---|---|
| Identity | user, ledger actor, tenant (business or personal), venue, role, effective capabilities, grant revision |
| Place | venue geography, time zone, currency, storage location, service date. Device location only with consent |
| Screen | route, workflow step, selected wine, vintage, package, lot, bottle, count session, draft, filters |
| Conversation | scoped thread, recent turns, summary, referenced entities, open questions |
| Limits | data freshness, offline state, permitted providers, permitted tools, remaining budget |

Switching venue or personal context closes the previous conversation context. The UI shows
which bottle and venue the assistant is talking about.

## Tools

`src/domains/agents/tools/` holds one definition per action: zod input and output,
required capability, data sensitivity, effect (read or propose), evidence format and
execution limits. The model selects tools and supplies arguments. It cannot write SQL and
holds no broad credentials.

Writes extend the existing proposal flow (`src/domains/agents/proposal.ts`, migration
`0170`): reviewed state, replay protection, rejection and reversal. Confirmation rechecks
authority and the reviewed state inside the transaction. Each stock effect carries an
idempotency key. A changed bottle or draft needs a fresh review.

## Knowledge, market, memory

- **Wine knowledge.** Producer, wine, vintage and package in relational tables, linked to
  the wine fact assertions with source, rights, observation date, conflicts and
  confidence. Retrieval combines exact identifiers, lexical search and semantic ranking.
  Reference knowledge is kept apart from what is in this cellar.
- **Market.** First the tenant's own history: cost movement, sales velocity, margin, days
  of supply, seasonal comparison. A `MarketDataProvider` port covers licensed regional
  prices. Every comparison carries geography, currency, vintage, package, date and
  coverage. Missing or stale data gives an explicit unavailable state.
- **Memory.** Private preferences, shared venue procedures, conversation history and
  operational facts are separate stores with provenance, expiry, visibility and version
  history. Users can inspect, forget and restore. A correction can suggest a durable rule
  for a person to approve.
- **Learning.** Corrections, rejections and undos become candidate evaluation cases in
  synthetic form. Prompts, retrieval and tool policy are versioned together and replayed
  against the evaluation set before promotion, behind a flag, with the previous version
  kept for rollback. Nothing changes prompts, permissions or code automatically.
- **Proactive.** A background job prepares a daily brief and Today cards (variance,
  reorder, drinking windows). Advisory cards are separate from executable proposals. A
  background job needs its own narrowly authorized identity before it may create a
  proposal; until that exists the brief shows advisory cards only. The recipient's
  permissions are rechecked before either is shown.

## Scale and isolation

- Row-level security and capability checks on conversations, preferences, retrieval
  documents, embeddings and jobs. Authorized candidates are filtered before vector ranking.
- Cache keys for private results include tenant, venue, policy revision, the acting member
  and that member's effective grant revision. A change to a member's access invalidates
  their entries. Two members of one venue with different permissions never share a cached
  private result. Shared public wine knowledge is stored apart from tenant data.
- Bounded, indexed queries and incremental summaries replace the paged reads that stop at
  10,000 rows (`src/adapters/pilot/physical-stock.ts`, `src/adapters/pilot/pos-read.ts`).
- Durable, idempotent background jobs with fair per-tenant scheduling and bounded retries.
- Per-tenant provider policy, token limits, deadlines, concurrency limits and monthly
  budgets, with a deterministic fallback.
- Redacted traces: tool latency, model version, cost, citation coverage, abstentions,
  confirmation and reversal rates.
- Isolation tests use two businesses plus personal collections that belong to the same user.

## Slices

Each slice is one pull request with synthetic fixtures, the scripted model and fake
external adapters. "DB" means the slice needs a migration.

| # | Outcome | Main paths | DB | Proof |
|---|---|---|---|---|
| 1 | The assistant knows my venue, role and selected bottle | `src/domains/agents/context/` | No | venue switch, revoked access, forged selection |
| 2 | Ask what is available here and see the evidence | `src/domains/agents/tools/`, `src/adapters/pilot/agent/` | No | UI and tool parity, forbidden tool, bounded result |
| 3 | Ask to receive six bottles; review, confirm or undo | `src/domains/agents/`, `src/adapters/agents/` | Existing | duplicate confirm, stale draft, private cost denial, reversal |
| 4 | Streaming chat on every pilot page | assistant UI, `src/adapters/llm/`, `src/lib/ai/` | No | scripted multi-turn, cancellation, budget refusal, no unauthorized egress |
| 5 | Fast stock and history answers for large cellars | `src/adapters/pilot/stock-query/`, `src/domains/analytics/` | Yes | large generated histories, bounded queries, ledger parity |
| 6 | Find wines by meaning, explain pairings, cite sources | `src/domains/wine-knowledge/`, `src/adapters/retrieval/` | Yes | fake vectors, ambiguous vintages, conflicting facts, cross-tenant denial |
| 7 | Expected against counted stock, each gap explained | `src/domains/pilot/reconciliation/` | Yes | see `inventory-reconciliation.md` |
| 8 | Resolve a variance from the explanation | `src/domains/agents/reconciliation/` | Yes | approval, stale cutoff, concurrent correction, reversal |
| 9 | Pick a bottle, type the scale grams, confirm the pour | `src/domains/custody/weight/` | Yes | see `scale-weight-pours.md` |
| 10 | A scale posts its reading by itself | `src/adapters/devices/` | Yes | simulated station, revoked device, wrong bottle, replayed reading |
| 11 | Remembers my preferences and approved venue procedures | `src/domains/agents/memory/` | Yes | inspect, forget, restore, role change, poisoned suggestion |
| 12 | Margins, purchasing, local prices, reorder priorities | `src/domains/analytics/market/`, `src/adapters/market/` | Yes | fixed history, fake regional feed, currency mismatch, unavailable coverage |
| 13 | Daily brief and Today cards the assistant starts itself | `src/domains/agents/brief/` | Yes | idempotent job, no card without evidence, dismissed card stays dismissed |
| 14 | Steady under load and after model changes | `src/test/agent-evals/`, `scripts/local/` | No | synthetic tenant load, noisy neighbour, provider outage, rollback rehearsal |
| 15 | External agents through MCP with user-bound, revocable access | `src/adapters/pilot/agent/`, `scripts/mcp/` | Yes | revoked token, scope narrowing, read-only default |

Order: 1, 2 and 3 land one after another and freeze the three contracts (context, tools,
proposals). Then 4 to 7 and 9 run in parallel. 8 follows 7. 10 follows 9. 11 to 13 build on
the frozen contracts. 14 runs after every merge. 15 is last.

## Risks

1. Tenant leakage through retrieval, caches, prompts or memory.
2. Double-counted stock across receiving, point of sale, pours and corrections.
3. Confidently wrong advice from an ambiguous wine identity or stale market data.
4. Inference cost and latency without limits.
5. False precision from hardware. Manual entry stays available.

## Owner decisions that gate work

Runtime model provider and budget; licensed market data; privacy and retention terms for
data sent to a model; hardware purchases and bench trials; hosted release.
