# Agent CLI and MCP server (read-only, local)

`pnpm agent` gives coding agents and people a small, read-only view of the local Terroir app.
It runs as a command line tool and as a stdio MCP server. It talks only to the local app on
`http://127.0.0.1:3140` (see `local-stack.md`), over the same pilot routes the browser uses.

## What it can do

| Command | Route | Returns |
|---|---|---|
| `workspaces_list` | `GET /api/pilot/workspaces` | Businesses and venues the viewer can see, with capability flags |
| `stock_list` | `GET /api/pilot/stock?mode=paged` | Active stock for one venue, searched and paged (see "Read all stock") |
| `bottles_list` | `GET /api/pilot/stock?mode=paged` with `packageId` | The tracked bottles (`sealed`, `open` or `closed`) of one wine package, paged with `afterBottleId` |
| `bottle_history` | `GET /api/pilot/physical/history` | Everything recorded for one tracked bottle, oldest first, with status and ml before and after. It never says who did it |
| `catalog_list` | `GET /api/pilot/catalog` | Approved catalog wines, paged with `cursor` |

`businessId` and `venueId` are given together or not at all. When the viewer can see more than
one venue, the app answers `context_required` with the choices. `limit` is a positive base-10
integer: up to 100 for `stock_list` and `bottles_list`, up to 200 for `catalog_list`.

### Read all stock

`stock_list` takes `query` (words that must all match: producer, wine, vintage year or `nv`, place name,
status), `placeId`, `limit` and `cursor`. Pass `nextCursor` back unchanged as `cursor`, with the same `query`
and `placeId`, until it is null. With a filter, a page can be short or empty and still have more after it.
`totalSummaryRows` counts every row at active places, before the filters. `query` never matches an id.

Each row has a `kind`:

| Kind | Meaning | `addToTotal` |
|---|---|---|
| `lot` | Every sealed bottle of one lot at one place, tracked one by one or not | true |
| `open` | One open bottle, with `remainingMl` left in it | true |
| `group`, `sealed` | The tracked bottles among those in the lot row: the same bottles, not extra stock | false |
| `group`, `closed` | Finished bottles, not stock | false |

To count bottles on hand, add `bottleCount` only where `addToTotal` is true, over every page.

If stock changes between two pages, the tool answers with an error (status 409) instead of an empty list.
Discard the pages already read and start again without a cursor. A malformed cursor, or one from another
venue, is refused the same way (status 400).

`bottleCount` counts sealed packages, whatever the container.

`bottles_list` gives no such warning. Each page is a separate read, so a bottle added or moved between pages
can be missed, and a status already read can be out of date. If stock may have changed, start again without
`afterBottleId`, and use `stock_list` to count bottles.

To go from a row to one bottle, pass its `packageId` to `bottles_list`, then a `bottleId` to
`bottle_history`. An `open` row carries its own `bottleId`. Places switched off are left out of `stock_list`
and `bottles_list`. A history longer than the 2 MB response cap is refused, not cut short.

It cannot receive, count, move, sell or change anything, and it never returns cost values, actor ids or emails.

## Security model

- The tool signs in as a **separate synthetic viewer**, not as a person's login. The viewer has
  its own grant on one venue with catalog visibility only; every write capability is false, and
  provisioning strips the legacy restaurant/owner membership that `handle_new_user()` creates on
  Auth signup.
- On every new session, the client calls `GET /api/pilot/workspaces` as a sanity check and
  refuses to serve results if any of the five capabilities reported by that route (`receive`,
  `correct`, `service`, `count`, `collection`) is true (catching an accidental operator login).
  That check does not inspect other grant columns (`can_manage_places`, `can_place_sealed`,
  `can_reconcile_pos`, `enter_cost`, `view_cost`) or mid-session grant changes; the database
  grant and live denial suite remain the real enforcement boundary.
- The app and database enforce the boundary, not the tool. `agent-viewer-live.test.ts` signs in
  as the viewer and, when it is run against the local stack, checks that:
  - every pilot writer function/procedure in its pinned list (plus alternate capability branches like `reverse`
    and `move`) refuses it (`42501`, `*_DENIED`),
  - direct table/column writes on pilot, stock, scope, receipts, and collection tables are refused,
  - the viewer has 0 legacy `memberships` rows, cannot read seeded cost projections (`42501` /
    empty, with `a1Cost` as positive control), cannot widen its own grant, and leaves the ledger
    unchanged,
  - the stock, bottle and history reads answer for its own venue and refuse stock that is really
    there in another venue of the same business.
- The client only calls the four GET routes above (exact paths), only on the local origin, follows no
  redirects, caps response bodies at 2 MB, deduplicates concurrent sign-ins, applies rotated
  `Set-Cookie` headers on GETs, and keeps cookies in memory only. Always run through
  `scripts/local/candidate-env.sh` so ambient proxy variables (`HTTP_PROXY`/`NODE_USE_ENV_PROXY`)
  cannot intercept loopback traffic.
- Not covered yet:
  - Storage buckets and legacy tables with their own row-level security (e.g. `stock_adjustments`).
  - `POST /api/pilot/discovery/advice` (authorizes on `can_view_catalog`; keep `TYPESAFE_API_KEY`
    unset on local stacks or gate advice separately before non-local use).
  - A revocable agent delegation credential that a person can issue and revoke (planned after
    PR #10). Until then, use this only against the local stack with synthetic data.

## Credentials file

The tool opens one regular file once with `O_NOFOLLOW` (refusing symlinks), by default
`~/.cache/terroir-rebuild/agent-viewer.json` (or `TERROIR_AGENT_CREDENTIALS` when run outside
the wrapper). The file must belong to you, have exact mode `0600`, and be at most 16 KB:

```json
{
  "kind": "terroir-agent-viewer",
  "origin": "http://127.0.0.1:3140",
  "email": "<viewer email from the fixture>",
  "password": "<viewer password from the fixture>"
}
```

The viewer comes from `createPilotFreshFixture()` (`src/test/fixtures/pilot-fresh.ts`, actor
`agent`). The fixture refuses to run unless a runner that holds the stack lock handed it the
verified live environment (see the paragraph on live Vitest suites in
`docs/runbooks/local-stack.md`), so a viewer cannot be provisioned by exporting
`FRESH_CANDIDATE_*` by hand. Provision and remove it with the guarded command:

```bash
pnpm agent:viewer provision
bash scripts/local/candidate-env.sh pnpm -s agent workspaces_list
pnpm agent:viewer cleanup
```

`provision` takes the stack lock, makes the same checks as `pnpm verify:phase` (both containers
with their one `127.0.0.1` binding, migration history, the cluster behind the database URL),
creates one synthetic fixture run, writes a run record (`agent-viewer.run.json`: the run id, the
cluster id, the Auth user ids, the sign-up restaurant ids and the fixture ids, no password) and
then the credentials file above (mode 0600, never overwritten). It prints the viewer email and
the `businessId` and `venueId` to use, never the password. It refuses while either file exists:
move an older credentials file away first. `--out=<absolute path>` writes the credentials
elsewhere; the agent CLI under the wrapper reads only the default path. If writing a file fails,
`provision` removes the run again; it deletes the run record it wrote only once that removal is
confirmed, otherwise the record stays for `cleanup`.

Every owner statement and every write request to Auth or the API re-checks the marker, the lock,
the containers (and the database's data volume) and the cluster first. Before an Auth admin write,
owner SQL inserts a witness Auth user into the verified database and the fixture reads it back by
id through the Auth admin API, then re-checks the lock and containers. That shows Auth answered
from the verified database for that batch; it is not a transaction around the write.

`cleanup` reads the run record's outer shape before it takes the lock. Under the lock, after the
stack checks and before the undo journal is replayed, it checks the whole record read-only: exactly
the expected keys, a viewer email that matches the run id, ids that the run id produces, the
verified cluster id, and in one read-only transaction each Auth user's email, each actor row's user
and each sign-up restaurant's name and members. Any difference refuses the cleanup with nothing
changed, not even by the replay. If removing the sign-up restaurants fails, cleanup stops there and
changes nothing else. It then deletes the sign-up restaurants by id and name (never one
with another member) and confirms they are gone, removes the run's rows, and deletes the Auth
users, treating a user that is already gone as done. If a receipt was committed the run's rows
and users are kept on purpose (`retained`). Last, it deletes the credentials file if it is still
the recorded viewer's (a file that is not, or is not JSON, is kept) and the run record. If any
row stays, the run record stays too, so the command can be repeated. Never commit these files and
never put a real person's login in them.

## Run

```bash
bash scripts/local/candidate-env.sh pnpm -s agent commands
bash scripts/local/candidate-env.sh pnpm -s agent workspaces_list
bash scripts/local/candidate-env.sh pnpm -s agent stock_list --businessId <id> --venueId <id> --query "2019 cellar" --limit 20
bash scripts/local/candidate-env.sh pnpm -s agent stock_list --businessId <id> --venueId <id> --query "2019 cellar" --limit 20 --cursor <nextCursor>
bash scripts/local/candidate-env.sh pnpm -s agent bottles_list --businessId <id> --venueId <id> --packageId <id>
bash scripts/local/candidate-env.sh pnpm -s agent bottle_history --businessId <id> --venueId <id> --bottleId <id>
bash scripts/local/candidate-env.sh pnpm -s agent catalog_list --businessId <id> --venueId <id>
```

The wrapper drops `TERROIR_AGENT_CREDENTIALS`, so it uses the default path.

### As an MCP server

```bash
bash scripts/local/candidate-env.sh pnpm -s agent mcp
```

stdout carries only MCP protocol messages; diagnostics go to stderr. All five tools are marked
read-only, idempotent and closed-world.

## Tests

Unit tests (through the wrapper):

```bash
bash scripts/local/candidate-env.sh pnpm exec vitest run src/adapters/pilot/agent/agent.test.ts src/adapters/pilot/agent/agent-stock.test.ts src/test/fixtures/pilot-fresh-sql.test.ts src/test/fixtures/pilot-fresh-cleanup-sql.test.ts
```

`agent-stock.test.ts` runs the stock and bottle tools against the real route handlers over a synthetic
database client. The live suite makes the same database reads as the viewer, without the routes.

The live denial suite (`src/adapters/pilot/agent/agent-viewer-live.test.ts`) needs the running
local stack (`terroir-rebuild-local`) and runs only through the guarded runner, which takes the
stack lock, verifies the target and hands the suite its variables with a verification marker:

```bash
pnpm verify:phase src/adapters/pilot/agent/agent-viewer-live.test.ts
```

Without live variables the suite skips, and a skip is not a pass. Live variables set by hand,
without the marker, make it fail.
