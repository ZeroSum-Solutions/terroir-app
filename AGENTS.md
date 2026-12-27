# Terroir working rules

Rules for people and coding agents who work in this repository. `CLAUDE.md` points here.

Terroir is wine software for restaurants, collectors and the people who make and love wine.
The restaurant side (receiving, cellar, counts and import) works today. The consumer side (bottle
maps, wine stories, posts, chat, producers, clubs, tastings, listings and lessons) is being built
from `docs/plans/2026-12-26-consumer-build.md`, which holds its specs, lanes and migration order.
It is one Next.js and Supabase application. The restaurant product plan is kept outside this repository.
This repository is public. No licence is granted (see `README.md` and `NOTICE.md`).

## Public repository rules

- Never commit a secret, a key, a token or a filled dotenv file. The two dotenv templates stay empty.
- Never commit real business data: receipts, invoices, customer records or exports from a live system.
  The `test-invoices/` folder is ignored on purpose. Fixtures are synthetic.
- Never commit a personal name, a personal email address, a home directory path or a machine name.
- Do not copy code or assets from another product. Record each third-party source in `NOTICE.md`.

## Run and check

Node 24 and pnpm 10. Run every command from the repository root through the wrapper:

```bash
bash scripts/local/candidate-env.sh pnpm install --frozen-lockfile --ignore-scripts
bash scripts/local/candidate-env.sh pnpm exec tsc --noEmit
bash scripts/local/candidate-env.sh pnpm exec vitest run <path>
bash scripts/local/candidate-env.sh pnpm exec vitest run src/test/contracts
bash scripts/local/candidate-env.sh pnpm exec eslint <path>
bash scripts/local/candidate-env.sh pnpm build
```

- The wrapper passes a small allowlist of variables and refuses runtime dotenv files.
  It keeps hosted database keys and provider keys out of builds and tests. Do not go around it.
- Do not set `CI=1` for a local vitest run.
- Run the smallest tests that exercise your change. The full suite runs in CI when it is needed.
- Suites that need a live database skip themselves without one. A skip is not a pass:
  say which suites did not run.

## Gates

These run in CI. Run the ones your change can affect before you push.

| Gate | Command |
|---|---|
| File cap: no new file over 1,000 lines, no growth of a listed one | `node scripts/check-file-cap.mjs` |
| Source budget: 400 lines per source file, 1,000 per test file, with a baseline | `pnpm check:file-size` |
| Design contrast and token sync | `pnpm check:design` |
| API contract | `pnpm verify:api-contract` |
| Product conformance | `pnpm verify:product-conformance` |
| Feature ledger | `pnpm verify:feature-ledger` |
| Committed source preflight | `node scripts/release/rebuild-preflight.mjs` |

- Never bypass a failing gate. Fix the cause.
- Do not add a file to a baseline to make a gate pass. Split the file.
  After a split, shrink the baseline with `node scripts/check-file-cap.mjs --update`.
- When you touch one of the baselined files, leave it shorter than you found it.

## CI

One workflow runs: `.github/workflows/rebuild-source.yml`, one job on a GitHub-hosted runner.

- `scripts/ci/select-tests.mjs` chooses the source vitest run and the lint step from the event:
  - Pull request: the diff against the merge base with `origin/main`.
  - Push to `main`: the pushed range, from `--base=${{ github.event.before }}`. An all-zero,
    missing or unknown base, or one that is not an ancestor of the pushed commit, runs every full list.
  - Nightly (`schedule`, 07:23 UTC) and on demand (`workflow_dispatch`): every full list.
- Within a scoped run, each changed path selects by class:
  - Shared (every full list): `.github/workflows/rebuild-source.yml` and its template
    `scripts/release/rebuild-ci.template.yml`, `scripts/ci/`, `scripts/local/candidate-env.sh`,
    `scripts/local/candidate-target.mjs`, and the root files `package.json`, `pnpm-lock.yaml`,
    `pnpm-workspace.yaml`, `tsconfig.json`, `vitest.config.ts`, `vitest.setup.ts`,
    `vitest.global-setup.ts`, `eslint.config.mjs`, `next.config.ts`, `postcss.config.mjs`, `.node-version`,
    and every other root file that is not root Markdown or a known plain root file (any dotfile,
    a root Markdown file whose name starts with a dot included, `*.config.*` or rc file, root module
    or new name).
  - Source module (a `src/` module, `src/test/` helpers included): the tests that import it
    (`vitest --changed`) plus every test that reads files with fs; the changed file is linted when it
    is in the lint scope. The fs-reading run also takes every test that imports the pilot fixture
    (quoted or template specifier), and every test whose import, `require` or `vi.mock`-style call
    names its module with something other than a plain literal (a template with an expression, a
    concatenation, a variable): no scan can resolve that module.
  - Prose (a file under `docs/`, or Markdown outside `public/` except a root file whose name starts
    with a dot) and the known plain root files
    (`PLAIN_ROOT_FILES` in the selector): the same related run plus every test that reads files with fs,
    never a full list. Prose is not linted.
  - Anything else a test may read with fs (SQL, CSS, JSON, `public/`, `scripts/`, fixture data under
    `src/`), or a deleted file that is not prose or a root file: the full vitest list.
- The vitest scope is the whole `src` tree; `src/test/contracts` runs in its own step every time.
  The mandatory live-database suites listed in `scripts/ci/live-db-suites.txt` need the local
  database and are excluded from every CI vitest run; a contract test keeps that list complete.
- Type check, contract suites, the gates and the production build always run.
- Do not add a second workflow, a paid runner label or a repository secret.
  Pin each action to a commit SHA.
- Files under `scripts/release/inherited-workflows/` are archived for contract tests.
  They never run. Do not move them into `.github/workflows/`.

## Engineering invariants

- Keep one modular application. Domain code lives in `src/domains/<domain>/`, routes in `src/app/`,
  shared code in `src/lib/`, provider adapters in `src/adapters/`.
- Scope every privileged operation to the authenticated actor, the operating business, the venue
  and the capability. A service-role client bypasses row-level security: it is not a permission
  boundary.
- `src/types/database.ts` is generated from the local schema. Never edit it by hand.
- Migrations are numbered, additive and paired with a down migration. Never edit a migration that
  is already on `main`; add a new one. Keep the schema snapshot and the manifest in step.
- Validate external data at the boundary. Handle errors explicitly.
- Stock changes go through the stock operation ledger. Drafts never change stock until committed.
- UI follows `DESIGN.md`: mobile first, targets of at least 44 px, reduced motion honoured,
  tokens instead of raw colour values.
- `app_spec.txt`, `claude-progress.txt` and the JSON ledgers under `docs/` are read by checks.
  They are historical evidence, not current status. Do not hand-edit a generated ledger.

## Local database

- The only database an agent may start or change is the local stack `terroir-rebuild-local`
  on loopback (application port 3140, Supabase ports 583xx). `docs/runbooks/local-stack.md`
  has the identity table and the bootstrap steps.
- `scripts/local/candidate-target.mjs` checks the target before a command binds it.
  A loopback host name alone does not prove the target.
- Use synthetic data only. Tests clean up after themselves.
- Never link the Supabase CLI to a hosted project, never run a hosted `db push`, and never write
  rows to a hosted database. Host names and project ids in guard files are there to be refused.
- Deployment, hosted resources and paid services need the owner's approval first.

## Consumer build lanes

Consumer work is split into the lanes of the [consumer build plan](docs/plans/2026-12-26-consumer-build.md).
Read [How a cloud thread works](docs/plans/2026-12-26-consumer-build.md#how-a-cloud-thread-works)
and the [shared-file rules](docs/plans/2026-12-26-consumer-build.md#5-shared-file-rules) first.
This section is the short form. The plan holds the full lists and wins if the two differ.

- **Paths.** A lane's set `x` is `src/domains/pilot/x/`, `src/adapters/pilot/x/`, `src/app/pilot/x/`,
  `src/app/api/pilot/x/` and, only once lane P has registered it, `e2e/pilot-x.test.ts`.
  The [lane table](docs/plans/2026-12-26-consumer-build.md#3-lanes) gives each lane its sets and its
  other paths, and names the frozen paths below it. Change only your lane's paths.
- **Schema.** Only lane S writes schema, for the restaurant side too: `supabase/`, `scripts/db/`,
  `src/types/database.ts`, `docs/runbooks/`, the migration manifest and the schema checks in its table row.
  Another lane asks for tables through its `port.ts`. Its pull request is sent back if it touches these paths.
- **Ordinary** is only `fake.ts` and its parts (`fake-<name>.ts`), screens, styles, display helpers, their tests and docs, inside your own lane.
  When an agent that did not write it finds no open problem and CI is green, land it with
  `node scripts/local/land-slice.mjs`. It refuses other lanes' files and every protected path it can tell by name, then runs `land`.
  A pass is not proof: if a change is protected by the rules below, do not land it. Do not call `land` directly.
- **Protected** is every file in `src/domains/pilot/`, `port.ts` included, except the fake and its tests;
  `supabase/`, `src/adapters/`, `src/app/api/`, `src/lib/` and `src/proxy.ts`; dependencies, gates and CI;
  anything that touches sign-in, permissions, stock, listing prices or offers; the join, moderation desk and producer team screens;
  `src/app/pilot/collection/`; and all work by lanes P, S and L13 (Market).
  Never land it from a thread: post "ready for review" with the full commit id, the commands and their results.
  The local lead reviews and lands it.
- A change that is both, or fits neither, is protected.

## Git

- Work on a branch. Do not push to `main` directly.
- Conventional commit subjects (`feat:`, `fix:`, `test:`, `ci:`, `docs:`, `chore:`).
  No attribution lines for tools or models in commits or pull request bodies.
- Open a draft pull request. Mark it ready once, when the checks your change needs pass.
  A cloud thread cannot change a draft to ready, so it opens the pull request ready, after those checks pass.
- Squash merge after CI is green. A change to auth, permissions, stock, money, migrations or CI
  needs an independent review before the merge.
- Do not force-push `main`. Force-push a feature branch only with `--force-with-lease`.

## Claims

State evidence at the layer you proved: source check, local runtime, hosted pilot and production
release are separate. Report the command and its result. Say what you did not run.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
