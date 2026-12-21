# Terroir v2 release preflight

The v2 source is `ZeroSum-Solutions/terroir-app`. A release must use a new,
separately verified web service and database. The other Terroir application is a
different project; its hosted resources and data are preserved.

## Current status

On October 13, 2026, Supabase again refused a new isolated staging project with
HTTP 402 for an account reason. The approved
new-resource cap is $25/month. It does not authorize settling those existing
invoices. No hosted readiness is established by compilation, local synthetic
proof, an open PR or this preflight.

## Source checkpoint

From a clean, reviewed feature commit:

```sh
bash scripts/local/candidate-env.sh node --test scripts/release/rebuild-preflight.test.mjs
bash scripts/local/candidate-env.sh node scripts/release/rebuild-preflight.mjs
```

The preflight checks the repository, committed tree and file modes. It rejects
runtime stores, dotenv values, database dumps, private keys and linked files.
It refuses export attributes that could omit or transform source and checks fixture
filenames before excluding them. It records the source SHA and inventory hash. It never loads credentials,
contacts a provider, changes settings, deploys or migrates a database. A separate
redacted secrets scan is still required: file names do not prove content safety.
Run `gitleaks detect --source . --no-banner --redact --log-opts BASE..HEAD`, replacing
BASE with the recorded checkpoint base. Record its exact argv, base, HEAD SHA
and zero exit in the private evidence receipt for the commit being packaged.
Also scan the inspected extracted source archive with `gitleaks dir --no-banner --redact ARCHIVE_DIRECTORY` and record its zero exit and the archive SHA256. This covers retained files predating BASE. Never publish unredacted scanner output.

Use `--archive /absolute/path/under/Backups/terroir-release/checkpoint.tar` to
create a new mode-0600 Git source archive, excluding the retained `test-invoices/`
fixture directory. The source fixture files remain in Git. The parent must exist and the destination
must not. Failed partial archives remain preserved; choose a new name rather
than overwriting. Inspect the archive and retain the returned SHA256. Never
upload the live worktree, even with `.railwayignore`; private ignored runtime
files exist there. This source archive is not a database backup or public asset
bundle. Public/server environment values must be bound separately at deployment.

## Normal login build premise

`next.config.ts` sets `skipProxyUrlNormalize: true` for Next 16.2.12. This global
URL-normalization opt-out preserves Flight headers so `src/proxy.ts` can deny
RSC, router-state, prefetch, segment-prefetch, action and next-url requests to
`GET /login`. Ordinary document reads remain allowed; HEAD and POST remain denied.

Bind the normal application's build to the exact configuration and proxy/policy
Source. The installed `getDefineEnv()` must select
`process.env.__NEXT_NO_MIDDLEWARE_URL_NORMALIZE` from this configuration. Rebuild
before testing the compiled proxy; an older build does not establish that binding.
The isolated bootstrap entry keeps its separate raw-request gate and fixed profile.
Source-only adapter tests use declared inert stubs and do not prove the compiled
proxy, a build or a running application. Root must complete normal-route regression
and the existing 40 browser cases before assigning release or criterion credit.

## Target binding

After creating and independently verifying only the new candidate resources,
prepare a value-free metadata manifest outside the repository. Supply exactly:
`version:1`, `sourceRepository`, `sourceCommit`, `supabaseProjectRef`,
`railwayProjectId`, `railwayServiceId`, `railwayEnvironmentId`, `appOrigin`,
`monthlyCapUsd:25`, `syntheticOnly:true`.

Pass that independently verified metadata file to the preflight with its
`--target` option. Do not manufacture resource identities to satisfy this check.

It binds the exact source and rejects known protected IDs, mismatched sources,
unsafe origins and unknown fields. Passing this validates metadata only. Root
must still inspect authenticated provider metadata for exact new ownership,
repository linkage, region/size, per-service resource limits, one replica,
private server-only keys and total cost. A shared workspace hard cap would
affect unrelated applications; never change it for this project.

Execute the reviewed empty-target capability probe, frozen migrations, private
synthetic SQL/Auth/HTTP/browser checks and restore/recovery rehearsal before
promotion. Record actual exits, target identities and exact deployed SHA.
Do not weaken failed role/extension guards or reuse another project's database.

## Candidate CI

The product owner authorized whole source CI and reviewed merge on October 13, 2026.
The sole active definition is `.github/workflows/rebuild-source.yml`, named
`Rebuild source checks`. `scripts/release/rebuild-ci.template.yml` mirrors it.
It runs for PRs targeting `main` and pushes to `main`. It uses GitHub-hosted Ubuntu, SHA-pinned actions, Node 24.18.0 and
pnpm 10.34.1. Every workflow `run` command uses `candidate-env.sh`, which retains CI
presence alongside its non-provider environment allowlist; installation uses
the frozen lockfile with lifecycle scripts disabled. The workflow grants
only read access to repository contents and uses no provider secrets,
deployment environments, database services or self-hosted runners.

`scripts/release/inherited-workflows/` preserves the seven inherited workflows
byte-for-byte, outside GitHub's executable directory.
The backup, preview-health and Playwright contracts read those archived files.
The candidate workflow contract verifies the exact archive hashes and rejects
extra active workflows, unpinned actions and unsafe trigger/runner/command drift.

The job is path-scoped but always runs, so it can stay a required check.
Checkout fetches full history; `scripts/ci/select-tests.mjs` diffs HEAD against
its merge base with `origin/main` and decides two steps, the pilot vitest list and
lint. The workflow passes the event name (`--event=${{ github.event_name }}`) because
`candidate-env.sh` clears every `GITHUB_*` value; only `pull_request` may scope, so a
push to main, a rerun of one and any other event run every full list. The script writes
nothing into the tree. An unreadable base, diff or deleted-file list also selects every
full list, and a vitest or lint scope path that no longer exists fails the step.

| Change | Pilot vitest list | Lint | Build |
|---|---|---|---|
| Not a pull request, empty diff, unreadable base or diff | full | full | run |
| Shared root: any root-level file except Markdown (`package.json`, lockfile, `tsconfig*`, vitest/next/eslint/postcss config, anything those import from the root), `config/`, `src/test/**`, `.github/**`, `scripts/ci/**`, the CI template, `candidate-env.sh`, `candidate-target.mjs` | full | full | run |
| Only `src/` modules (`.ts`, `.tsx`, `.js`, `.mjs`) | `vitest run --changed=<base>` on the pilot paths (tests there that import a changed file), plus every pilot test file that reads files with `fs` | changed files inside the lint list | run |
| Any file a test can read without importing it (SQL migrations, CSS, JSON, `public/`, `scripts/`), or a deleted module | full | changed files inside the lint list | run |
| Only `docs/**` and `.md` files outside `public/` and `src/` | skip | skip | run |

Build always runs: Tailwind v4 detects class names automatically in every
non-ignored text file, `docs/` and Markdown included, so a prose edit can change the
compiled CSS. Tests that read source files with `readFileSync` or `readdirSync`
(route policy, for example) are invisible to vitest's import graph, so the selector
finds them by a static scan of the pilot list and always runs them in scoped mode.
Scoped lint keeps the full command's flags and passes the file names after `--`.

The release guard and selector tests, the Python fixture test, committed-source
preflight, typecheck, the whole `src/test/contracts` directory (database-free; a new
contract file runs without a workflow edit, and a check fails the job if one of the
five named workflow contract suites is renamed or deleted), the build and the design,
size, API, product and feature-ledger gates always run. Scoped runs never widen the
vitest paths: other tests are not selected by this workflow. Many of them need the
live database; some, such as the Next config contract, do not, and are simply not on
the admitted pilot list.

Source gates cover release guards and committed-source preflight, typecheck,
the pilot/persona/custody/domain suites, physical-stock and collection-read
adapters, collection APIs and route policy, workflow and live-proof warning
contracts, changed surface lint, design/size/API/product/feature-ledger checks and compilation.
The inherited full product suite refuses CI without its required live database;
it is not selected here. SQL/Auth/browser/restore and hosted rehearsal remain
separate release gates. A source CI pass does not establish product or hosted
readiness.

Before enabling repository Actions, disable all seven registered inherited
workflow IDs and verify their `disabled_manually` states. Keep those IDs
disabled while the candidate PR runs and after merge. Once those disablements
are verified, push the reviewed candidate workflow while Actions is disabled,
enable Actions, open the consolidation PR and inspect its actual run
on the exact head commit and require `Rebuild source checks` through branch
protection before merge. Record the settings, check result and merged SHA
separately from hosted admission. This worker prepares the commit; the root
release coordinator owns settings, push and merge.

## Pilot verification & readiness check

Run the source, boundary, health, type, and release-readiness gates on the exact
candidate commit before packaging or promotion:

```sh
bash scripts/local/candidate-env.sh node --test scripts/release/rebuild-preflight.test.mjs scripts/release/pilot-readiness.test.mjs
bash scripts/local/candidate-env.sh node scripts/release/rebuild-preflight.mjs
bash scripts/local/candidate-env.sh npx vitest run src/health-endpoint.test.ts src/app/pilot/boundaries/
bash scripts/local/candidate-env.sh node scripts/check-file-size.mjs
bash scripts/local/candidate-env.sh npx tsc --noEmit
bash scripts/local/candidate-env.sh pnpm check:design
bash scripts/local/candidate-env.sh pnpm verify:api-contract
bash scripts/local/candidate-env.sh pnpm verify:product-conformance
bash scripts/local/candidate-env.sh pnpm verify:feature-ledger
```

Once deployed to an isolated candidate target, verify both liveness and bounded
readiness diagnostics without mutating stock or spending LLM tokens:

- **Liveness:** `GET /api/health` (and `HEAD /api/health`) returns HTTP `200` with
  `Cache-Control: no-store`.
- **Readiness diagnostics:** `GET /api/health?readiness=1` returns HTTP `200` with
  non-secret JSON: `status` (`"ok"` | `"degraded"`), `releaseSha` (from
  `VERCEL_GIT_COMMIT_SHA`, `TERROIR_RELEASE_SHA`, or `RAILWAY_GIT_COMMIT_SHA`,
  or `null`), `assistantMode`
  (`"offline"` | `"guided-demo"` | `"live"`), `database` (`"configured"` |
  `"unconfigured"`), `db` (`"connected"` | `"error"` | `"unconfigured"`), optional
  `dbReason`, and `timestamp`.
- **Automated readiness gate:**

```sh
node scripts/release/pilot-readiness.mjs \
  --sha "<EXACT_40_CHAR_COMMIT_SHA>" \
  --url "https://<isolated-candidate-origin>" \
  --assistant-mode guided-demo \
  --skip-env
```

Omit `--skip-env` when running inside the target runtime shell to also verify required
environment variable shapes (`NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
`NEXT_PUBLIC_APP_URL`) without printing secret values.

## Release approval checklist

- [ ] Clean reviewed commit; `rebuild-preflight.mjs` passes and records exact SHA + inventory hash.
- [ ] Redacted `gitleaks` history and extracted archive scans exit `0`; receipts recorded privately.
- [ ] Target manifest binds isolated candidate IDs under the `$25/month` cap; no protected IDs referenced.
- [ ] Frozen migrations (including `0170`–`0174`) applied cleanly on the isolated candidate database.
- [ ] `GET /api/health` returns `200` and `GET /api/health?readiness=1` passes `pilot-readiness.mjs` with `status: "ok"`, matching `releaseSha`, `database: "configured"`, `db: "connected"`, and expected `assistantMode`.
- [ ] Pilot App Router boundaries (`error.tsx`, `loading.tsx`, `not-found.tsx`), synthetic SQL/Auth/HTTP/browser checks, and restore rehearsal recorded.
- [ ] Explicit product-owner approval recorded before promotion or enabling any live LLM provider.

