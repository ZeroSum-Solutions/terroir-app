# Candidate local setup

This is the canonical local setup runbook for `ZeroSum-Solutions/terroir-app`.
It replaces the inherited reset-and-seed instructions. The legacy checkout and its
running stack must remain untouched.

## Current admission

The owner-started overnight session at `2026-09-06T07:49:33Z` admits the bounded
candidate-only local operations in the
[audited overnight contract](../plans/2026-09-06-overnight-session/README.md):
branch/worktree edits, conventional commits, guarded builds/tests, creation and
operation of only the verified `terroir-rebuild-local` services on their assigned
583xx ports and loopback-only network, additive local migrations, candidate local
type generation, and dedicated synthetic fixtures/rehearsals. It does not admit
legacy, hosted, real-user, merge, deployment, paid-service, or external-contact
operations. No live result is inferred from this admission; each layer still needs
captured proof.

Earlier V0 local isolation rails were source-verified on
`rebuild/pilot-contract-local-isolation`. Clean dependency installation with the
frozen lockfile and lifecycle scripts disabled completed there, along with pure
guard tests, static TypeScript/ESLint checks and focused non-live contracts.

The [activation plan](../plans/2026-09-05-rebuild-activation/README.md) and
[state ledger](../plans/2026-09-05-rebuild-activation/state.json) own scope, timing
and operation admission. They distinguish the approved supervised pilot from
complete-release acceptance. This runbook does not activate a later operation.

## Candidate identity

[scripts/local/candidate-target.mjs](../../scripts/local/candidate-target.mjs)
checks the declared identity against [supabase/config.toml](../../supabase/config.toml).
These are configured targets, not evidence of running services or free ports.
Recheck availability before any admitted process binds them.

| Service | Candidate target |
|---|---|
| Project/container suffix | `terroir-rebuild-local` |
| Application | `http://127.0.0.1:3140` |
| API | `http://127.0.0.1:58321` |
| Postgres | Port `58322` |
| Shadow database | Port `58320` |
| Studio | Port `58323` |
| Mailbox | `http://127.0.0.1:58324` |
| Analytics | Port `58327` |
| Edge inspector | Port `58328` |
| Pooler | Port `58329` (disabled in configuration) |

The old `terroir-vw-local` identity and its 573xx endpoints are forbidden targets.
A loopback hostname alone is insufficient. API and direct PostgreSQL destinations
must both match the candidate; an approved API URL cannot bless a different SQL
connection. The SQL guard also rejects `PG*` environment overrides.

## Clean execution

Run admitted commands from the repository root through
[scripts/local/candidate-env.sh](../../scripts/local/candidate-env.sh).
The wrapper supplies a small environment allowlist, omits inherited provider and
Sentry credentials, and refuses runtime dotenv files. It is an environment boundary,
not authorization to execute an arbitrary command.

Do not create or copy runtime dotenv files. The two committed templates contain
empty values and are not a bootstrap configuration. Do not inherit legacy database
keys, provider keys, hosted project links or Sentry destinations. The old Sentry
build upload target has been removed; no replacement telemetry destination is
admitted.

With the already-installed dependencies, these checks are admitted:

```bash
bash scripts/local/candidate-env.sh node scripts/local/candidate-target.mjs config
bash scripts/local/candidate-env.sh node --test scripts/local/candidate-target.test.mjs
bash scripts/local/candidate-env.sh pnpm exec tsc --noEmit
bash scripts/local/candidate-env.sh pnpm lint
```

After an admitted candidate schema change, generate and compare the local types
through the same clean wrapper:

```bash
bash scripts/local/candidate-env.sh node scripts/generate-supabase-types.mjs --local --candidate
bash scripts/local/candidate-env.sh pnpm run types:check:local -- --candidate
```

Candidate generation requires both flags, pins the database destination to the
guarded candidate on port 58322, rejects inherited provider and PostgreSQL
variables, and does not pass linked or project-ID selection. The drift check uses the
same candidate mode and restores the generated file after comparison. Record the
generated-file hash before and after both commands.

Record command results and explicit skips in the activation evidence. Do not turn
these static/pure checks into a claim that Docker, database permissions, restore or
the application works. Focused non-live contract checks must use the task's reviewed
file list; the full live suite is not admitted by this section.

## Prepared wrappers and disabled bootstrap

[scripts/local/dev-stack.sh](../../scripts/local/dev-stack.sh) now refuses to run.
It no longer creates dotenv files, resets the database or seeds users. Do not
restore its old all-in-one behavior or follow the inherited teardown/reset recipe.

[scripts/local/dev-local.sh](../../scripts/local/dev-local.sh) and its
[Node launcher](../../scripts/local/dev-local.mjs) are prepared for a later admitted
start. They require clean execution, verify API/SQL values returned by local status,
check the database container's project label and loopback-only SQL bindings, and reserve app
port 3140 without accepting port overrides. Their startup tests use mocked CLIs;
no actual Next.js, Docker or Supabase launch is proved. Their existence does not
admit application startup or browser E2E.

**Phase 0 commands** (`pnpm db:bootstrap [--recreate]`, `pnpm db:types [--check]`,
`pnpm verify:phase <paths> [--project=<name>]`) share one host-wide lock,
`~/.cache/terroir-rebuild/db.lock`. A busy lock is never taken over: the refusal
names its owner and the one `rm -rf` command that clears it. A plain
`db:bootstrap` only builds from empty (no `schema_migrations`, nothing in `public`,
no `auth.users` rows, no `storage.objects`); `--recreate` first stops this
project's stack and removes its volumes. After a `pilot_commit_receipt` run the
ledger keeps immutable rows, so run `supabase/tests/*.sql` right after a bootstrap.

Live Vitest suites (`src/**/*-live.test.ts` that use the shared pilot fixture) and
the pilot e2e files run only through `pnpm verify:phase <file>`; `pnpm agent:viewer`
makes the same checks before it provisions or removes the agent viewer
([agent-mcp.md](agent-mcp.md)). Under the lock the runner checks the candidate status,
that the database and API containers each publish exactly one binding,
`127.0.0.1:58322` and `127.0.0.1:58321` (no IPv6, no wildcard, no other port), the
migration history, and that the database URL reaches the same cluster as the
database container. Every stack-bound run makes that cluster check, SQL-only runs
included, and sends its SQL to the inspected container by its full id; each
`supabase/tests/*.sql` file is preceded by a check of that cluster id. For live suites
it then replays the undo journal under `~/.cache/terroir-rebuild/live-journal/` for
that cluster and hands the suite the canonical IPv4 URLs with a one-run verification
marker that names the cluster id, the network and both containers.

The fixture refuses live variables without a marker that matches the runner's record
([live-verification.mjs](../../scripts/local/live-verification.mjs)). Before every
owner SQL statement it re-checks the record, the lock holder and the URLs, and each
owner transaction first refuses a cluster whose `system_identifier` differs from the
marker's. Before every write request to Auth or the API it re-inspects both
containers. Before an Auth admin call it also reads a witness row (a restaurant named
`Pilot Fresh witness <hex>`, written by owner SQL for that batch) through the API, so the
API and Auth must reach the verified database. A suite started any other way fails
before its first write.

Limits of these checks, stated plainly:

- They run just before each request; they are not a transaction around it. A
  container swapped between the check and the request is caught at the next request.
- The first Auth user of a batch is created before Auth's own database is confirmed
  for that user; the fixture then reads the user back through owner SQL and refuses
  (and rolls back) if the verified database does not hold it.
- Requests the app server or a browser makes during an e2e run do not pass through
  the fixture's checks; they rely on the runner's checks and the canonical URLs.
- A run killed mid-batch can leave one `Pilot Fresh witness` restaurant with no member.
  It is synthetic and harmless; remove it by its id and name on the local stack.
- The lock, the marker, the journal and the run records live under the same account's
  home directory as every process that could forge them. They stop mistakes and stale
  state on this machine, not a hostile process running as the same user.

Temporary grant flags, place switches, business grants, account moves, disabled actors
and archived businesses are journaled before the change, with the fixture run, a
sequence number, the prior value and the changed value. The runner replays the
journal before the run and again before it releases the lock, newest entry first,
in one transaction that checks the cluster: a row still at the changed value is put
back, a row already at its prior value is left, and anything else (another value, a
row that is not the fixture run's, two entries on one value, an old-format entry)
refuses the run until someone inspects the journal
([live-journal.mjs](../../scripts/local/live-journal.mjs)). Live files run one at a
time. Details and gate results: [STATUS.md](../plans/2026-11-22-ai-forward-build/STATUS.md).

All catalog, prodshape and demo seeders remain unadmitted. Repairs to the direct
SQL guards in [seed-lwin-catalog.sh](../../scripts/local/seed-lwin-catalog.sh),
[seed-xwines-ratings.sh](../../scripts/local/seed-xwines-ratings.sh),
[relink-demo-identities.sh](../../scripts/local/relink-demo-identities.sh) and
[seed-catalog-imagery.mjs](../../scripts/local/seed-catalog-imagery.mjs) do not authorize loading
catalog data or creating pilot records. The inherited seed and backup runbooks are
reference material until their actual candidate consumers are reviewed.

## Admitted overnight foundation steps

The overnight admission permits guarded candidate builds, Supabase local start,
additive local migrations, local candidate type generation and synthetic local tests
under this runbook. The active run is forward-only and does not plan or need a reset.
The audited plan preserves one contingency: a candidate reset may be separately
admitted only for this run's exact manifest-verified stack and disposable synthetic
data after ownership, target and recovery/checkpoint implications are recorded. The
inherited reset/seed bootstrap remains forbidden. This runbook does not permit
`supabase link`, hosted `db push`, arbitrary seeders, hosting connections or GitHub
Actions activation. Before the synthetic start, verify candidate ports, container identity,
configuration, exclusive lease and a clean environment. Verify loopback publication
before fixtures or an application launch. The app launcher refuses wildcard/LAN SQL
bindings. Do not stop or reset another stack to clear a conflict.

The controlled first start enables live permission and restore testing; those tests
are not prerequisites to starting the stack that must run them. After that start,
prove two-business/two-venue denial, revocation, identity handling and recovery
against the named candidate destination. Record exact source/environment identity,
commands, results and limitations before admitting receiving work or real users.
The [foundation checklist](../plans/2026-09-05-rebuild-activation/README.md#3-prove-the-candidate-foundation)
owns those exit criteria. No live recovery or pilot acceptance is claimed here.

## September 6 overnight runtime checkpoint

O2 started at `2026-09-06T07:54:31Z` and reached `VERIFIED_LOCAL` at
`2026-09-06T07:56:57Z`. The run disabled automatic seed, started the candidate
through `candidate-env.sh` on `terroir-rebuild-local-loopback`, and verified the
project labels, exact network, loopback publication, server-reported API/SQL targets,
Auth/API health and SQL roundtrip. The inherited migrations replayed through `0150`;
the empty candidate had zero restaurants, memberships, reason codes and wine notes,
22 descriptors, two storage buckets and one local cleanup cron job. No application,
pilot Auth user, arbitrary seeder or legacy mutation ran.

Storage required Postgres Meta and analytics as transitive services despite their
requested exclusions. The observed eight-container stack used about 1.11 GiB. The
exact IDs, images, bindings and private-log hashes are in the
[run resource manifest](../plans/2026-09-06-overnight-session/runs/20260906T074933Z/resource-manifest.json).
O1 later proved the candidate route containment boundary. O3 then applied the
`0151` schema locally and recorded 42 forward SQL assertions, 12 transactional
down assertions, rollback, and a repeated 42-assertion forward run. Its guarded
real-Auth fixture passed five selected tests with real local GoTrue sign-in and
PostgREST user JWTs. Three failed setup attempts and five passing batches retained
56 synthetic Auth users, restaurants, and memberships plus 392 reason codes. The
run also recorded that it missed the required re-plan after the first two failures;
later passes do not erase that process deviation.

The candidate type commands above passed 19 focused contracts and left
`src/types/database.ts` unchanged. The generated output contains all ten `0151`
tables, both approved-catalog views, and four `vintage_kind` declarations.

The Auth proof remains valid. Its Vitest registration
(`src/test/fixtures/pilot-live.test.ts`) is gated behind `RUN_PILOT_LIVE_TESTS=1`
(commit 553b810): without that opt-in Vitest still loads the file but every live
assertion reports as skipped, so ordinary discovery never executes a live
assertion. To confirm, run
`bash scripts/local/candidate-env.sh pnpm exec vitest run src/test/fixtures/pilot-live.test.ts`
and check that every test is reported skipped. Do not run or cite a broad
`pnpm test` as an O3 integration pass; the integration closes only with an
opted-in run against an admitted candidate runtime.

O4 proceeded under the controller's narrower dependency disposition because its
targeted route tests and Playwright path import the frozen fixture helper directly;
they do not execute the quarantined Vitest file. Its static checks passed, but the
browser checkpoint did not. Four attempts each failed one test and strict-skipped
five. The final attempt reached session 200, catalog 200, assigned A1 scope, and
five rows without proving the visible catalog. No approved post-login screenshot
was captured, and the visual review adapter did not run. O4 runtime and visual
acceptance are quarantined or unverified. Independent source review also found that
the shared browser sign-in helper expects a catalog 200 response for actors whose
correct result is 403, so the denied-actor case cannot pass as written. The source
checkpoint is `2f136375a663badc2a2a938460e810d6f90fea0e`; it is not a browser or
pilot acceptance checkpoint.

At shutdown, the run verified the exact eight candidate container IDs and twelve
legacy IDs before stopping seven non-database candidate services and then the
candidate database. All candidate containers, volumes, and the loopback network
were retained. The twelve legacy containers remained running with the same IDs and
`StartedAt` values, and port 3140 was free. No restart or restore was run or claimed.
Recovery, hosted pilot, broad test integration, full-gate, merge, deployment, and
production acceptance remain pending.

## Migration 0166 under `supabase start`

Supabase CLI 2.121 `supabase start` failed on `0166_pos_effective_mappings.sql`: the file
ran `lock table ... in access exclusive mode nowait` as a top-level statement, and the CLI
does not run a file inside an explicit transaction block, so Postgres refused it (`LOCK
TABLE can only be used in transaction blocks`).

Owner decision (2026-12-16): 0166 has only been applied to disposable synthetic and local
candidate databases, so it was changed in place. The lock now runs inside a `do` block,
which Postgres accepts outside a transaction block. The file still has no top-level
`begin`/`commit`, which `scripts/db/migrations.mjs` refuses: `pnpm db:bootstrap` applies
each file and its history row in one `psql -1` transaction, and a `commit` inside the
file would end that transaction early. Under `psql -1` the lock is held until the file
commits, as before.

The `do` block is only safe because each runner applies a whole file as one transaction.
A probe on 2026-12-17 against CLI 3.6.0 showed this. A lock taken in a `do` block was still
held at the end of the file, and two statements reported the same transaction id. A file
that failed on its second statement left no table behind and no history row. Never mark a
migration for per-statement execution (for example a `transaction=false` directive): the
`do`-block lock would then end with its statement, and a failure would leave a partial file.

Retained next-ten journals and stacks (`terroir-next-ten-20261014`) recorded the old sha256
of 0166, so `scripts/local/next-ten-fixture.py` and `next-ten/fixture_completion.py` refuse
them. Rebuild them rather than editing the recorded hash.

`pnpm db:bootstrap` stays the supported way to build the local stack. The CLI now gets
past 0166 (`supabase db reset` applied 0001 to 0169 on 2026-12-16), but it records each
migration as split statements, which the bootstrap history check and
`scripts/local/verify-phase.mjs` do not accept. A stack the bootstrap built before this
change records the old text of 0166 and is refused the same way. Rebuild either with
`pnpm db:bootstrap --recreate`, which removes this project's volumes and any synthetic
data in them.

## Hand-built stacks: default privileges

Reported from the Mac run: a database assembled by hand (not by the CLI's own
bootstrap) needs the Supabase default table/function/sequence privileges for `anon` and
`authenticated` in schema `public` revoked before migrations and pgTAP run, for example
`alter default privileges for role postgres in schema public revoke all on tables from
anon, authenticated;` (and likewise for functions and sequences). Migration 0074 assumes new
public tables do not grant CRUD to those roles by default and re-grants only
`service_role` CRUD. Migrations 0137 and 0145 instead note that Supabase does grant that
access by default and revoke it themselves for their own objects. The exact statements used on the Mac were not
recorded in the findings; verify against `pg_default_acl` before relying on this.
