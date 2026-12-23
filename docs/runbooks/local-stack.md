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
port 3140 without accepting port overrides. Their startup tests use mocked CLIs,
so a passing test does not prove an actual Next.js, Docker or Supabase launch.

## Private production-mode address

[scripts/local/serve-private.sh](../../scripts/local/serve-private.sh) builds this
checkout and serves it with `next start` on `127.0.0.1:3145`, against the same
verified local stack. It takes one flag, the private HTTPS origin people will open:

```bash
bash scripts/local/serve-private.sh --origin=https://<name>.ts.net:<port>
tailscale serve --bg --https=<port> http://127.0.0.1:3145
```

- Sign-in tries are counted by the address `tailscale serve` writes in `X-Forwarded-For`.
  The start script sets this. Do not put another proxy in front.
- The origin is fixed when the app is built. A different address needs a new start.
- Use `tailscale serve` only. Never use `tailscale funnel`: it makes the address public.
- Put `TERROIR_AGENT_MODEL=guided-demo` in front to answer Ask Terroir from the keyless demo.
- The database is the shared local stack: `pnpm db:bootstrap --recreate` empties this site too.
- Synthetic data only. This is a private preview, not a production release.

## Demo restaurant

`pnpm demo:restaurant provision` builds a made-up restaurant on the local stack:
"Larkfield House", with 18 invented wines, three deliveries, put-away bottles, open
bottles and a few till sales. It makes one sign-in each for an owner, a manager, a
receiver and a server, so every role can be shown. Everything is written by those
people through the application's own adapters, under the same lock and stack checks
as a live suite.

- The sign-ins are in `~/.cache/terroir-rebuild/demo-restaurant.json` (mode 0600). They
  are never printed. One demo at a time: a second `provision` is refused.
- `pnpm demo:restaurant retire` takes the staff access away, blocks the four sign-ins and
  removes that file. Staff lose access at once. An owner who is already signed in can keep
  working, changes included, until that session expires, up to about an hour. A
  `provision` that fails part way retires itself; `retire` also clears one that was killed.
- Stock history cannot be deleted by any role, so the restaurant's rows stay after
  `retire`. Only `pnpm db:bootstrap --recreate` empties the local database, and it
  empties everything else in it too.
- Every name is invented. Never add a real producer, supplier or person to the plan.

**Phase 0 commands** (`pnpm db:bootstrap [--recreate]`, `pnpm db:types [--check]`,
`pnpm verify:phase <paths> [--project=<name>]`) share one host-wide lock,
`~/.cache/terroir-rebuild/db.lock`. A busy lock is never taken over: the refusal
names its owner and the one `rm -rf` command that clears it. A plain
`db:bootstrap` only builds from empty (no `schema_migrations`, nothing in `public`,
no `auth.users` rows, no `storage.objects`); `--recreate` first stops this
project's stack and removes its volumes. After a `pilot_commit_receipt` run the
ledger keeps immutable rows, so run `supabase/tests/*.sql` right after a bootstrap.

Live Vitest suites (`src/**/*-live.test.ts` that import the shared pilot fixture and pass
the admission scan below) run only through `pnpm verify:phase <file>`; `pnpm agent:viewer`
makes the same checks before it provisions or removes the agent viewer
([agent-mcp.md](agent-mcp.md)). Under the lock the runner checks the candidate status,
that the database and API containers each publish exactly one binding,
`127.0.0.1:58322` and `127.0.0.1:58321` (no IPv6, no wildcard, no other port), that the
database container keeps `/var/lib/postgresql/data` on the project's own volume
`supabase_db_terroir-rebuild-local` (one mount, of type volume; the volume carries this
project's Supabase CLI label, uses the `local` driver and has no device or bind
options), the migration history
(read inside that container, by its full id; see "Migration history" below), and that the database URL reaches the
same cluster as the database container, a cluster that runs from that data directory.
Every stack-bound run makes that cluster check, SQL-only runs included, and sends its
SQL to the inspected container by its full id; each `supabase/tests/*.sql` file is
preceded by a check of that cluster id. For live suites it then issues a one-run
verification marker that names the cluster id, the network, both containers and the
data volume, and replays the undo journal under `~/.cache/terroir-rebuild/live-journal/`
for that cluster, then hands the suite the canonical IPv4 URLs with the marker.

Browser specs run through the same command, one exact list and nothing else:

```
pnpm verify:phase e2e/pilot-scope.test.ts
pnpm verify:phase e2e/pilot-receiving.test.ts
pnpm verify:phase e2e/pilot-proposal-receiving.test.ts
```

The list is `BROWSER_SPECS` in [browser-run.mjs](../../scripts/local/browser-run.mjs), and
`playwright.config.ts` matches the same three. Name a spec exactly as above: another e2e
file, a directory, `./` or a path with `..` is refused, and so is a browser spec next to a
live suite in one command. SQL and unit paths may join it.

A browser run is held to checks on the whole run, because the app server and the browser
do not make the fixture's per-request checks:

- The stack lock is held from the first check until everything the run started is confirmed
  gone. When that cannot be confirmed the lock stays (see "A kept lock" below).
- The checks above run first: containers, migration history and cluster id.
- Port 3140 must be free. The runner asks for up to 10 seconds, because the port test in
  another checkout can hold it briefly. Playwright then starts its own app server through
  `scripts/local/dev-local.sh` and never reuses one.
- The browser reaches `127.0.0.1:3140` and nothing else. Every other address, the stack's
  ports included, goes to a proxy port where nothing listens.
- What the fixture writes keeps the guarded transport and the one-run marker.
- After the run the network, both container ids, their start times, the data volume and
  the cluster id must be what they were before it. Any change fails the run.
- A skipped, flaky or failed test, a spec that ran no test and a file nobody named fail it.

Ctrl-C, `kill` or the 15-minute limit stops a run in order:

1. Playwright is asked to clean up and gets 45 seconds.
2. Whatever is left of the run is killed by pid. A pid is killed only when its start time is
   the recorded one. Unless Playwright ended by itself with exit code 0, this also finds an
   app server of this checkout that lost its parent. It must have been launched by the exact
   commands of `dev-local.sh`, or be a Next server that listens on 3140. A server on another
   port, or a command that only names those files (a lint run), is left alone.
3. Port 3140 must stay free for 3 seconds, so a server that was still starting is seen.
4. The stack is checked again and the undo journal is replayed.
5. The lock is released.

The exit code is 130 for Ctrl-C, 143 for `kill` and 1 for the limit. A signal that arrives
after the tests finished but before the result is printed ends the run with the same code,
whether the tests passed or failed, and never with `ok`.

A kept lock: when a process of the run may still be alive, or a server of this checkout still
holds 3140, the runner prints `the stack lock is KEPT` with what may be alive and the command
that clears the lock. It offers `kill -9` only for a pid that is confirmed to be the run's.
A pid or a process group it could not identify comes with a command to look at it first. The
lock carries the first confirmed pid, or the runner's own pid when there is none, and the next
command is refused with the reminder to check 3140. A dead pid in that refusal does not mean
the app server is gone. Stop what is left, check that nothing listens on 3140, then clear the
lock with the printed command. A listener that belongs to another checkout fails
the run but does not keep the lock.

What a browser run does not cover:

- Requests from the app server to the stack, and requests a spec sends from Node
  (`page.request`), are not checked one by one. If the stack were replaced and put back
  between the two checks, only the container ids and start times would show it.
- The browser limit does not apply to `page.request`. A contract test
  (`src/test/contracts/playwright-safety.test.ts`) keeps the admitted specs on plain paths.
- A run stopped while the fixture is still being created can leave that run's synthetic
  people and businesses behind; one stopped later runs the spec's own cleanup. See
  "Maintenance of retained and leftover runs".
- `kill -9` of the runner cannot be caught. Playwright then finishes on its own, and the
  lock stays until it is cleared by hand. Check that nothing listens on 3140 first.
- The two receiving specs commit stock history, which no role can delete, so their rows
  stay when they pass.
- The other e2e files and `e2e/next-ten` have no way onto this stack.

Withheld from the stack, and refused by `pnpm verify:phase` before it takes the lock:

- Every other e2e file (`e2e/**`).
- Live suites that live-suite admission refuses.

  Scope of admission. Admission is a drift guard over plainly written suites, not a
  sandbox against a suite written to get past it. It reads source and refuses a suite
  written in the ordinary way that would reach the stack without the shared fixture: its
  own client, its own `fetch`, a package off the list, a stray global, an import of the
  stack or lock helpers. The refusal lists below say what the scan refuses for the
  spellings they name. Any other spelling (an escape or character reference the parse
  does not decode, a key built at run time, an encoded or computed form) is not covered,
  whether or not it is listed under "Limits of admission"; for such source only the
  run-time checks below apply (the marker and record checks, the target check, the
  code-generation flag). "Limits of admission" lists known examples, not every one. A
  plainly written route that review finds is refused (the stack-helper import below was
  one); an evasive spelling leaves the scan as it is.

  What holds at run time, whatever admission let through: the verified one-run marker
  and the cluster identity check (`issueVerification` and `assertStillVerified` in
  [live-verification.mjs](../../scripts/local/live-verification.mjs), and the
  in-transaction `clusterGuardSql` that `ownerScript` in
  [pilot-fresh-sql.ts](../../src/test/fixtures/pilot-fresh-sql.ts) puts in front of every
  owner statement); the fixture's per-request container and lock rechecks
  (`ownerTargetFor` and `assertHttpStillVerified` in
  [pilot-fresh-env.ts](../../src/test/fixtures/pilot-fresh-env.ts), called by the owner
  door and `guardedFetch` in [pilot-fresh-guarded.ts](../../src/test/fixtures/pilot-fresh-guarded.ts));
  the Auth witness before every Auth write (`underWitness` and `checkWitness` in the same
  file); exact Vitest selection (`assertExactLiveSelection` in
  [live-selection.mjs](../../scripts/local/live-selection.mjs), with the report check in
  `analyzeVitest`); and the worker flag `--disallow-code-generation-from-strings` (set in
  `live-selection.mjs`), which makes `eval` and `new Function` throw. Under a marker the
  fixture also refuses a caller-supplied guard, transport or owner session
  (`assertNoLiveInjection` in `pilot-fresh-guarded.ts`; a suite that rewrites its own
  environment first can turn this one off, see the limits below), and the owner session
  refuses a body with a line that starts with a backslash (`assertNoMetaCommandLine` in
  `pilot-fresh-sql.ts`). These hold only for requests that go through the fixture.

  Refused today, because each builds its own Supabase client or does not use the shared
  fixture:
  - `src/app/api/search/unified-search-live.test.ts`
  - `src/domains/identity/identity-on-write.test.ts`, `normalize.test.ts` and
    `tenant-isolation.test.ts` in the same folder
  - `src/domains/import/p3-live.test.ts` and `src/domains/import/tenant-isolation.test.ts`
  - `src/lib/jobs/tenant-isolation.test.ts`
  - `src/test/fixtures/pilot-live.test.ts`

  The wrapper never hands them keys, and `src/test/live-db-target.ts` refuses them
  without a verified run. The X-Wines search, fuzzy search and import hardening suites are
  admitted: `src/app/api/search/xwines-search-live.test.ts` runs through the legacy live
  helper, [legacy-live.ts](../../src/test/fixtures/legacy-live.ts) (`openLegacyLive`),
  which inserts a legacy suite's synthetic rows in the owner session, hands it a
  signed-in fixture client and deletes only the rows it inserted; it is the path for
  porting the others.

  A live suite is admitted only when it imports the shared fixture (or the agent live
  helper) directly, and it and the local modules it imports in the four forms the walk
  follows (import and re-export declarations, `import()` calls and `import x = require()`),
  followed transitively, pass two scans
  ([live-suite-admission.mjs](../../scripts/local/live-suite-admission.mjs),
  [live-suite-scan.mjs](../../scripts/local/live-suite-scan.mjs)). The walk follows no
  other way of loading a module; the scans refuse the other ways they name:
  - A raw-text scan of the source as written, comments included, with nothing decoded,
    for the plain spelling of a Supabase client package, the service-role key (any case,
    `serviceRoleKey` included), `fetch`, `undici`, a Node network module,
    `XMLHttpRequest` and `WebSocket`. Type-only Supabase imports are allowed.
  - A JSX pragma. `/** @jsxImportSource ./rt */` makes the JSX transform load
    `./rt/jsx-dev-runtime`, which no import names, so the walk would not read it. Each
    walked code file (the exempt ones included; a JSON data file is not read for it) is
    refused when its raw text contains `@jsx` in any case, anywhere: that covers `@jsx`,
    `@jsxFrag`, `@jsxImportSource` and `@jsxRuntime` in block and line comments.
    TypeScript reads these names in block comments in any case; esbuild (in any comment
    of the file) and Oxc (in the leading comments) read them in block and line comments,
    case-sensitively.
  - A test environment comment that names anything but a built-in environment. Vitest
    loads a name in `@vitest-environment <name>` (or `@jest-environment <name>`) that is
    not built in as the package `vitest-environment-<name>` or, when there is none, as the
    module at `<name>` under the repository root (`instrumentation` loads
    `instrumentation.ts`), which no import names. Each walked code file (the exempt ones
    included) is refused for every occurrence of either tag, in any case, anywhere in its
    raw text, unless the rest of that line is one of `node`, `jsdom`, `happy-dom` or
    `edge-runtime`, optionally followed by the `*/` that closes a block comment, with at
    least one space or tab before the name; spaces and tabs may also come between the name
    and the `*/` and after either. An empty, quoted or path name, another name, and a name
    with more on the line after it are refused. Vitest 4.1 reads the first
    `@(?:vitest|jest)-environment\s+([\w-]+)\b` in the raw text of a test file,
    case-sensitively; the refusal is wider. An environment options comment
    (`@vitest-environment-options`, `@jest-environment-options`) is
    refused in any form: Vitest hands its JSON to jsdom or happy-dom as constructor
    options, and those options can make the environment run code no import names
    (happy-dom, which is installed, evaluates and loads scripts when its
    `settings.enableJavaScriptEvaluation` is set; jsdom, which is not installed, runs the
    scripts in its `html` option). The admitted suites use `node`.
  - A parse of the module, which decodes JavaScript escapes (`\u0066`) in names and in
    string literals and template text, but not an HTML character reference in JSX. An
    import or re-export declaration, an `import()` call and an `import x = require()` are
    read from the parse tree, so spacing, line breaks and comments between their tokens
    do not hide them; an `import()` of anything but one plain string literal is refused,
    and `require` is refused as an identifier, a property name (`x.require`) or a plain
    literal inside member-access brackets (`x["require"]`). Packages come from a
    short list (`vitest`, `zod` and a few `node:` modules; `node:child_process` only in the
    SQL runner). From `vitest` only the test functions may be imported by name, not `vi`,
    so a suite cannot import `vi.importActual`, mocks or stubs. An identifier that no
    declaration in the same module binds (as the compiler's binder sees it, with no type
    library; a `declare` does not count) must be on a list of plain globals. Such an
    unbound `globalThis` (or `global`, `window`, `self`) is refused unless it is written
    `globalThis.<listed global>`, an unbound `process` unless it is written
    `process.env.NAME` or `process.env["NAME"]` (a read, an assignment or a `delete`,
    such as `delete process.env.NAME`), and
    `import.meta` unless it is written `import.meta.url` (so `import.meta.glob` is
    refused). Identifiers in type positions are not checked against the list.
    A listed name (`fetch`, `eval`, `Function`, `constructor`, `createRequire`,
    `sendBeacon` and the like) is refused as an identifier, or as a plain string literal
    (quoted, or a backtick literal with no substitution) written directly inside the
    brackets of a member access (`x["constructor"]`, `x?.["constructor"]`). The six
    network names (`fetch`, `undici`, `XMLHttpRequest`, `WebSocket`, `EventSource`,
    `sendBeacon`) are also refused as a whole word in these forms: a quoted or backtick
    string literal, each text part of a template and the specifier of an import that is
    not type-only, with JavaScript escapes decoded; a quoted JSX attribute written
    plainly, without character references (JSX decodes no JavaScript escape there); and
    so a literal key written in one of those forms
    (`{ "fetch": x }`, `{ ["fetch"]: x }`, `x["fetch"]`). A regular expression, JSX text
    and a character reference in JSX are not read as strings (see the limits below). For
    the other listed names a literal key anywhere but directly inside member-access
    brackets is not checked (see the limits below). A Supabase client package name and
    the service-role name are refused in names and in the same string forms.
  - Local means a relative or `@/` specifier, resolved the way Vite could resolve it.
    These cases, where Vite could read it differently, are refused: a query or hash, a
    path that leaves the repository, no match or more than one (`twin.ts` beside
    `twin.mjs`, a file beside a directory index), a directory with a `package.json`, a
    file reached through a symbolic link, or a file the scan cannot read as code.
  - No scanned module may import `scripts/db/stack.mjs` or `scripts/db/lock.mjs`
    directly. The check is on the path a relative or `@/` specifier resolves to, so an
    import, a re-export or an `import()` of `../../scripts/db/stack` (no extension),
    `@/../scripts/db/stack.mjs`, a path with `./` segments or one with a JavaScript
    escape in the string is refused alike. A type-only
    import (`import type { ... } from` either helper) is admitted, because it is erased
    at run time and loads nothing; an inline type specifier
    (`import { type psql } from` the helper) is still refused.

  Exempt by exact path, though their own local imports are still followed: the fixture's
  transport (`pilot-fresh.ts`, `pilot-fresh-guarded.ts`, `pilot-fresh-env.ts`), the
  target check (`scripts/local/candidate-target.mjs`), the verification record
  (`scripts/local/live-verification.mjs`), and the stack and lock helpers
  (`scripts/db/stack.mjs`, `scripts/db/lock.mjs`), which read the environment and the
  process by design. `stack.mjs` is the stack tooling's own helper module: its `psql()`
  and `sqlValue()` run any SQL as `postgres` in the database container, past the marker,
  the cluster check and the undo journal. `lock.mjs` takes and releases the host-wide
  stack lock. Each reaches the stack outside the shared fixture. A live suite, or a
  module it imports in one of the four forms the walk follows, may not import
  `stack.mjs` or `lock.mjs`; only the exempt verification record does.

  Vitest reads a positional path as a substring filter, so `a-live.test.ts` also selects
  `a-live.test.tsx` and `x/src/a-live.test.ts`. Before the lock the runner asks Vitest
  which files the live paths select (`vitest list --filesOnly`, which imports no test
  file) and refuses unless that is exactly the admitted set
  ([live-selection.mjs](../../scripts/local/live-selection.mjs)); after the run it fails
  any report entry that was not admitted. The live workers run with
  `--disallow-code-generation-from-strings`, so `eval` and `new Function` throw.

  Limits of admission. Each form below passes the scan at this head; source written this
  way is outside what admission covers, and only the run-time checks above apply to it.
  These are known examples, not every one (see "Scope of admission" above):
  - Top-level `this`, which the scan does not treat as a name.
  - A type-only import or export, or a bodiless function overload, that declares a
    global's name (`import type { globalThis } from "./x"`, `function globalThis(): void;`):
    the binder counts the name as bound, so later uses of it are not checked, though
    nothing binds it at run time.
  - An instantiation expression (`globalThis<never>`): its identifier sits in a type
    node, which the scan skips.
  - An import-equals alias of the global object or one of its members
    (`import g = globalThis.process`), whose entity name the scan does not check.
  - A suite that rewrites a scanned module on disk (for example with `node:fs`) before
    it imports it: the scan read the file before the run.
  - A listed name other than the six network names as a literal key that is not a
    plain literal directly inside member-access brackets, for example a destructured
    computed key (`const { ["constructor"]: x } = f`), a destructured quoted key
    (`const { "constructor": x } = f`), a parenthesised literal key
    (`x[("constructor")]`) or a literal with a type assertion
    (`x["constructor" as const]`).
  - A network name in a regular expression literal (`x[/EventSource/.source]`) or in
    JSX text (`<>sendBeacon</>`): neither is a string literal, so the parse does not
    read it. The raw-text scan refuses `fetch`, `undici`, `XMLHttpRequest` and
    `WebSocket` written plainly there, but not `EventSource` or `sendBeacon`.
  - An HTML character reference in a quoted JSX attribute or in JSX text
    (`<B t="&#102;etch" />`, `<>&#102;etch</>`): the JSX transform decodes it at run time
    and hands the suite `fetch`, but the scan reads it undecoded and the raw-text scan
    does not match it, so it is admitted, for any of the six network names, a Supabase
    client package name and the service-role name.
  - Computed member access on an ordinary object (`(() => 0)["constr" + "uctor"]`): a
    key built at run time is not seen, whatever name it builds (`x["fet" + "ch"]` too).
    The worker flag stops the code built from strings that it would lead to, but not
    every other computed member.
  - Changing `process.env` (an assignment, or `delete process.env.NAME`) before the
    fixture reads it. `assertNoLiveInjection` reads that same environment when it is
    called, so a suite that clears the marker and the live variables first also turns
    that refusal off, and can then hand the fixture its own guard and transport. The
    fixture's own marker and record checks run only when it is not handed a guard.
  - A dependencies object whose getters return different values on each read:
    `assertNoLiveInjection` reads each key once and the fixture reads it again, so such
    an object can pass the injection check and still hand the fixture its own `guard`,
    `runSql` or `runQuery`.
  - What a package on the allowlist does: admission reads the suite's source, not the
    package's.
  - Modules loaded by configuration rather than by the suite, which the walk does not
    follow: the JSX runtime the JSX transform imports into a `.tsx` file
    (`react/jsx-dev-runtime`, a package, unless a pragma names another, which is
    refused), the JSX settings in `tsconfig.json` (`jsx`, `jsxImportSource`), Vite plugins,
    and the Vitest `setupFiles` and `globalSetup`. A suite cannot set these by itself.
  - A psql meta-command later in a line (`select 1; \! cmd`): the owner session refuses
    only lines that start with a backslash, because a backslash inside a string
    (`like 'pilot\_%'`) is ordinary SQL and telling the two apart needs psql's own lexer.
- `scripts/run-live-import-timing.ts`, which takes the same exact target check and has no
  runner that issues it a marker.

The fixture refuses live variables without a marker that matches the runner's record
([live-verification.mjs](../../scripts/local/live-verification.mjs)). Before every
owner SQL statement it re-checks the record, the lock holder and the URLs, and each
owner transaction first refuses a cluster whose `system_identifier` differs from the
marker's. Before every write request to Auth or the API it re-inspects both containers
(ids, start times and the data volume). Before every Auth write (any request to
`/auth/v1/` but a GET, HEAD and OPTIONS included: admin calls, password sign-in, signup) it proves
which database Auth uses: owner SQL inserts a witness Auth user (`pilot-fresh-witness-<hex>@example.test`)
into the verified database, the fixture reads that user back by id through the Auth
admin API and its signup restaurant through the API, re-checks the lock and the
containers, and only then sends the write. An admin batch shares one witness; a sign-in
outside a batch gets a witness of its own. The witness and its restaurant are removed
by id and name afterwards. A suite that uses the fixture and is started any other way
fails before the fixture's first write.

Limits of these checks, stated plainly:

- They run just before each request; they are not a transaction around it. A
  container swapped between the last check and the request is caught at the next request.
- The witness shows that Auth answered from the verified database for that batch, not
  that it cannot be pointed elsewhere between the read and the write.
- A run killed mid-batch can leave a witness Auth user and its restaurant, and a test
  fixture run killed during provisioning can leave Auth users with no run record. Both
  are synthetic; see "Maintenance of retained and leftover runs" below. `pnpm agent:viewer`
  writes its run record before the first Auth write, in a `pending` state that names the
  run id, the cluster and the ids it will provision, and completes it afterwards. It
  also adds each witness token to that record before the witness is written, so
  `pnpm agent:viewer cleanup` removes a witness its own killed run left. A live suite
  worker keeps no record, so a witness left by a killed live suite (a batch or a
  one-shot sign-in witness) is still cleared by hand.
- The lock, the marker, the journal and the run records live under the same account's
  home directory as every process that could forge them. They stop mistakes and stale
  state on this machine, not a hostile process running as the same user.

Temporary grant flags, place switches, business grants, account moves, disabled actors,
archived businesses and grant revocations are journaled before the change, with the fixture run, a
sequence number, the prior value and the changed value. The runner replays the
journal before the run and again before it releases the lock, newest entry first,
in one transaction that checks the cluster and locks each journaled row. Timestamps
are journaled exactly (microseconds, UTC). A row still at the changed value is put back
with a conditional update that must touch exactly one row; a row already at its prior
value is counted and left; a row that is gone is skipped. Anything else refuses the
whole replay with nothing restored and the journal kept: another value
(`LIVE_JOURNAL_CONFLICT`), a row that is not the fixture run's (`LIVE_JOURNAL_FOREIGN`),
a swap pair with one side gone (`LIVE_JOURNAL_PARTIAL`), two entries on one value, an
old-format entry, or a replay that reports no outcome. A revocation cannot be undone
(migration 0152 makes it permanent), so a grant still at the journaled revocation is
counted as kept, never restored. A second entry for a value that already has one is
refused when it is recorded, unless it is the same change again. The runner logs
`journal <when>: restored R, already at prior A, absent X of N recorded change(s)`,
with `kept (not restorable) K` added when K is above 0
([live-journal.mjs](../../scripts/local/live-journal.mjs)). Live files run one at a
time.

### Maintenance of retained and leftover runs

Each fixture run makes seven synthetic Auth users (`pilot-fresh-<run id>-<name>@example.test`).
A run whose ledger kept a committed receipt is `retained` on purpose: its users and
scope rows stay. Leftovers accumulate, so on the local stack only, under the lock:

1. Run `pnpm verify:phase` with any live file first, so the journal is replayed and
   reads `restored 0` before you start.
2. List leftovers read-only through the database container:
   `select email from auth.users where email like 'pilot-fresh-%@example.test' order by created_at;`
   A `pilot-fresh-witness-<hex>@example.test` user is a witness left by a killed batch.
3. For a run with a record (`~/.cache/terroir-rebuild/agent-viewer.run.json`), use
   `pnpm agent:viewer cleanup`; it checks the record read-only first and changes nothing
   if it does not match. A `pending` record is cleaned up from what it names: the run's
   users are found by their exact emails and their signup restaurants by their exact
   names, more than one match refuses, and the same ownership checks run as for a
   complete record. With fewer than all seven users it is treated as a part-way setup
   only while the run's operating group is absent; a group that exists means the
   provisioning committed, and the record is refused.
4. Retained runs are not removed piecemeal: their ledger rows are immutable. When they
   get in the way, rebuild the local stack with `pnpm db:bootstrap --recreate` (this
   project's stack only), then rerun the live suites.
5. A witness whose token the agent viewer run record lists is removed by
   `pnpm agent:viewer cleanup`: it checks that the user still holds the witness email
   (or is gone) and that no one but the witness user is a member of a restaurant with
   the witness name, changes nothing if either check fails, and confirms both are gone.
   Any other witness user and its `Pilot Fresh witness <hex>` restaurant can be deleted
   by that id and name once no other member is on the restaurant.
   A recorded witness restaurant whose witness user was already removed by hand makes
   `pnpm agent:viewer cleanup` fail with "was not removed" on every run until that
   restaurant is removed by hand; nothing foreign is deleted.

### A stuck journal entry

When a replay refuses, or a new entry is refused because another one already names
the same value, the entry stays in `~/.cache/terroir-rebuild/live-journal/` and every
live run stops at it. A repeat entry counts as the same change again only when it
matches the whole recorded entry, `changed` included (and `prior`); one that differs in
any field is refused. To clear it, on the local stack only and while holding the lock:

1. Read the entry file named in the error. It is JSON: `kind`, `runId`, the row ids,
   `prior` and `changed`.
2. Read that row read-only through the database container and compare it with `prior`
   and `changed`.
3. If the row holds `changed`, run `pnpm verify:phase` with any live file: the replay
   restores it (or counts a revocation as kept) and removes the entry. If the row holds
   `prior`, the replay counts it and removes the entry as well.
4. Decide by hand only when the row holds a third value, is not the fixture run's, or
   two entries name it. Keep at most the one entry whose `changed` value the row holds,
   put the row back yourself if it is the run's and no entry will, and move every other
   entry file out of the journal directory (keep it for the record). Never edit an
   entry in place.
5. Run `pnpm verify:phase` again and confirm the journal line reads `restored 0`.

Details and gate results: [STATUS.md](../plans/2026-11-22-ai-forward-build/STATUS.md).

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

`scripts/local/next-ten-verify.test.py` can't pass in this repository: 17 of its 59 tests stop
with an error. It checks a finished run against pins that did not come along when the source was
imported (`docs/contracts/`), Node 24.18.0 at a fixed place, and the exact package folders of that
run. It is a record of that run, so CI doesn't run it. Don't write new pins to make it pass: they
would vouch for a run nobody made. Retire it together with the rest of the next-ten harness.

`pnpm db:bootstrap` stays the supported way to build the local stack. The CLI now gets
past 0166 (`supabase db reset` applied 0001 to 0169 on 2026-12-16), but it records each
migration as split statements, which the bootstrap history check and
`scripts/local/verify-phase.mjs` do not accept. A stack the bootstrap built before this
change records the old text of 0166 and is refused the same way. Rebuild either with
`pnpm db:bootstrap --recreate`, which removes this project's volumes and any synthetic
data in them.

### Migration history

`pnpm db:bootstrap` and `pnpm db:migrate` record the full text of each migration file.
Before a run uses the stack, the recorded version, name and md5 of the text of every
migration are compared with this checkout, in order. Any difference is refused.

A stack built before the text was recorded has NULL there. Its versions and names can
match while the files it was built from were different, so it is refused too. When
rebuilding is not an option, for example because the stack holds data to keep, accept it
for one run by name:

```
pnpm verify:phase <paths...> --allow-legacy-history
pnpm db:test:forward --allow-legacy-history
pnpm db:test:rollback --allow-legacy-history
```

The run then prints `WARNING: migration file text was NOT compared`. Say so wherever its
result is reported. The flag has no effect on a history that holds its text, and it never
accepts a wrong version or name, an empty array, or text recorded for some rows only.
`db:bootstrap`, `db:migrate`, `agent:viewer` and `demo:restaurant` have no such flag.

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
