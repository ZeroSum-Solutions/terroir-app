# Agent CLI and MCP server (read-only, local)

`pnpm agent` gives coding agents and people a small, read-only view of the local Terroir app.
It runs as a command line tool and as a stdio MCP server. It talks only to the local app on
`http://127.0.0.1:3140` (see `local-stack.md`), over the same pilot routes the browser uses.

## What it can do

| Command | Route | Returns |
|---|---|---|
| `workspaces_list` | `GET /api/pilot/workspaces` | Businesses and venues the viewer can see, with capability flags |
| `stock_list` | `GET /api/pilot/stock` | Lots and sealed bottles for one venue, as wine labels and counts |
| `catalog_list` | `GET /api/pilot/catalog` | Approved catalog wines, paged with `cursor` |

`businessId` and `venueId` are given together or not at all. When the viewer can see more than
one venue, the app answers `context_required` with the choices. `limit` is at most 200.

It cannot receive, count, move, sell or change anything, and it never returns cost values.

## Security model

- The tool signs in as a **separate synthetic viewer**, not as a person's login. The viewer has
  its own grant on one venue with catalog visibility only; every write capability is false.
- The app enforces this, not the tool. `agent-viewer-live.test.ts` signs in as the viewer and
  shows that each of the 14 pilot writer functions refuses it (`42501`, `*_DENIED`), that direct
  inserts into the ledger, grants, approvals and venues are refused, that the viewer cannot widen
  its own grant, and that the ledger stays empty.
- The client only calls the three GET routes above, only on the local origin, follows no
  redirects and caps response bodies at 2 MB. The session cookie stays in memory.
- Not covered yet: storage buckets, the legacy tables that still have their own row-level
  security (for example `stock_adjustments`), and an agent delegation credential that a person can
  revoke. Those come in later changes. Until then, use this only against the local stack with
  synthetic data.

## Credentials file

The tool reads one JSON file, by default `~/.cache/terroir-rebuild/agent-viewer.json`
(or the path in `TERROIR_AGENT_CREDENTIALS`). The file must be owned by you and have mode `0600`:

```json
{
  "kind": "terroir-agent-viewer",
  "origin": "http://127.0.0.1:3140",
  "email": "<viewer email from the fixture>",
  "password": "<viewer password from the fixture>"
}
```

The viewer comes from the pilot fresh fixture (`src/test/fixtures/pilot-fresh.ts`, actor `agent`).
Never commit this file and never put a real person's login in it.

## Run

```bash
bash scripts/local/candidate-env.sh pnpm -s agent commands
bash scripts/local/candidate-env.sh pnpm -s agent workspaces_list
bash scripts/local/candidate-env.sh pnpm -s agent stock_list --businessId <id> --venueId <id> --limit 20
bash scripts/local/candidate-env.sh pnpm -s agent catalog_list --businessId <id> --venueId <id>
```

The wrapper drops `TERROIR_AGENT_CREDENTIALS`, so it uses the default path.

### As an MCP server

```bash
bash scripts/local/candidate-env.sh pnpm -s agent mcp
```

stdout carries only MCP protocol messages; diagnostics go to stderr. All three tools are marked
read-only, idempotent and closed-world.

## Tests

```bash
bash scripts/local/candidate-env.sh pnpm exec vitest run src/adapters/pilot/agent
```

The live denial suite needs the local stack, the `FRESH_CANDIDATE_*` variables from
`supabase status -o json` and `RUN_PILOT_FRESH_LIVE_TESTS=1`. Run it with `--maxWorkers=1`
next to the other fresh fixture suites. Without those it skips, and a skip is not a pass.
