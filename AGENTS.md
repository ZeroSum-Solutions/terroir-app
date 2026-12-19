# Terroir working rules

Rules for people and coding agents who work in this repository. `CLAUDE.md` points here.

Terroir is wine inventory software for restaurants: receiving, cellar, counts and import.
It is one Next.js and Supabase application. The product plan is kept outside this repository.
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

- `scripts/ci/select-tests.mjs` chooses the checks for a pull request from the changed paths.
  Any prose change (a file under `docs/`, or Markdown outside `public/`, including a root
  Markdown file) runs the full vitest list, whether the file is added, edited, deleted or
  moved out; the prose itself is not linted, and source files in the same change are.
  A change to source modules runs the related tests and lints the changed files.
  The vitest scope is the whole `src` tree; `src/test/contracts` runs in its own step.
  The mandatory live-database suites listed in `scripts/ci/live-db-suites.txt` need the local
  database and are excluded from every CI vitest run; a contract test keeps that list complete.
  A change to a shared root (`.github/`, `config/`, `src/test/`, `scripts/ci/`,
  `package.json` and similar) runs everything. A push to `main` runs everything.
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

## Git

- Work on a branch. Do not push to `main` directly.
- Conventional commit subjects (`feat:`, `fix:`, `test:`, `ci:`, `docs:`, `chore:`).
  No attribution lines for tools or models in commits or pull request bodies.
- Open a draft pull request. Mark it ready once, when the checks your change needs pass.
- Squash merge after CI is green. A change to auth, permissions, stock, money, migrations or CI
  needs an independent review before the merge.
- Do not force-push `main`. Force-push a feature branch only with `--force-with-lease`.

## Claims

State evidence at the layer you proved: source check, local runtime, hosted pilot and production
release are separate. Report the command and its result. Say what you did not run.
