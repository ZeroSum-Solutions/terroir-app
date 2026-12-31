# SQL regression suites

`scripts/db/sql-suites.mjs` runs the SQL suites under `supabase/tests/` against the local
stack `terroir-rebuild-local` ([local-stack.md](local-stack.md) has the stack, the lock and
the guards). It has four modes. Each one checks first that every `.sql` and `.py` file under
`supabase/tests/` belongs to exactly one category, and stops if a file is unclassified or a
listed file is missing.

| Command | What it runs | Database | Rows left behind |
|---|---|---|---|
| `pnpm db:test:forward` | The pgTAP suites in `FORWARD_SQL_SUITES`, one psql session per suite | Yes, under the host lock | None from a run that passes, unless a suite does something on the [Limits](#limits) list. A run whose marker check fires fails, and keeps the rows written before the suite's commit (see [Scope](#scope)) |
| `pnpm db:test:rollback` | `downs:check`, then each down -> up pair in `ROLLBACK_ROUNDTRIP_MIGRATIONS` inside one `BEGIN ... ROLLBACK`. It checks every file before the first pair (see [Rollback](#rollback-what-the-check-refuses)). A pair with a `seed` and a `check` file sends them after down and after up (0182). A pair of 0198 or later first empties the member tables, inside the same transaction. `pnpm db:test:rollback 0182` runs one pair: the full list stops at the first down file that refuses because rows exist | Yes, under the host lock | None from a run that passes. A run whose marker check fires fails, and keeps what was cleared, taken down and written before the commit |
| `pnpm db:test:concurrency` | The Python source contracts in `CONCURRENCY_CONTRACT_SUITES` | No | None: they only read files |
| `node scripts/db/sql-suites.mjs inventory` | The classification check alone | No | None |

Sequence values are never rolled back, in any mode. A suite that advances a sequence leaves
it advanced. That is not a row.

The rows that do accumulate on the shared stack come from the live Vitest suites run through
`pnpm verify:phase` (retained pilot runs keep immutable ledger rows on purpose; see
"Maintenance of retained and leftover runs" in [local-stack.md](local-stack.md)), not from
these modes. The multi-session concurrency drills under `scripts/local/` are separate
scripts and are not part of `db:test:concurrency`. So is the one for 0182, which commits
synthetic rows and removes them:
`bash scripts/local/candidate-env.sh node scripts/db/account-race.mjs`.

## Forward: safe to repeat on the shared stack

The runner owns the transaction of every forward suite. For each file it sends:

1. the check that the session is on the verified cluster,
2. the pgTAP prelude (`create extension if not exists pgtap`, the search path),
3. `BEGIN;` and a random marker set with `set local terroir.forward_runner`,
4. the suite with its `\ir` includes inlined,
5. a check that the marker still holds, then `ROLLBACK;`.

### Scope

The preflight is a drift guard over the forward suite files, which are committed and
reviewed, and ordinarily written as UTF-8 text. It is not a byte-exact emulation of psql's
scanner, and it can read a file differently from psql in corners of the SQL and psql syntax
(see [Limits](#limits)). In such a corner a file can hide transaction control or a psql
meta-command from the check. Behind the preflight stands the runner: the `BEGIN` it opens,
the marker it sets right after it and checks before its `ROLLBACK`, and that `ROLLBACK`.
These cover only the runner's own psql session. A hidden meta-command such as `\!` runs a
shell, and what that shell does (a second session, a file write) is outside them.

If a suite still ends the runner's transaction (a `COMMIT` the preflight did not see), the
marker is normally gone, the check raises `FORWARD_SUITE_LEFT_RUNNER_TRANSACTION`, and the
run fails and names the suite. A suite that copies the marker to session level first (for
example with `set_config('terroir.forward_runner', ..., false)`) keeps it past its own
`COMMIT`, and then the check does not fire. The check does not undo the commit: the rows that suite wrote before it
stay on the local stack. Fix the suite file before the next run. The forward assertions are
scoped to each suite's own fixture ids, so they do not count the rows left behind. A fixture
that inserts fixed keys without `on conflict` stops at that insert with a duplicate key while
the rows left behind hold those keys.

If a statement fails, `ON_ERROR_STOP` ends the psql session before `ROLLBACK;`, and Postgres
aborts the open transaction. The only lasting effect is the one-time pgTAP extension from the
prelude. Postgres itself refuses `COMMIT` or `ROLLBACK` from a `DO` block, a function or a
procedure while the runner's transaction block is open, so dynamic SQL cannot end it either.

The runner sends the suites to psql with `PGCLIENTENCODING=UTF8` set in the database
container, so psql reads them as UTF-8.

### The preflight

Before it takes the lock, the runner checks every forward suite and refuses the whole run if
the suite or any file it includes:

- is not valid UTF-8,
- contains a carriage return anywhere (so `\r\n` line endings are refused too),
- contains any other control byte except tab and line feed: `0x00` to `0x08`, `0x0b`, `0x0c`,
  `0x0e` to `0x1f` and `0x7f`. psql's line reader stops a line at a NUL byte and joins the
  next line to it, which the check cannot follow,
- contains a string continuation: a quote, then only spaces, line breaks and `--` comments,
  with at least one line break, then a quote. Write one string, or join strings with `||`.

These four rules read the bytes of each file, comments and strings included. The
continuation rule also reads the suite with its includes inlined, because psql reads that
text: a string can continue from one file into the next. Then the runner
refuses the suite (includes inlined) if it:

- does not start with the transaction probe `FORWARD_SUITE_HEADER` (comment lines may come first),
- contains its own transaction control (`BEGIN`, `START TRANSACTION`, `COMMIT`, `END`,
  `ROLLBACK`, `ABORT`, `SAVEPOINT`, `RELEASE`, `PREPARE TRANSACTION`),
- contains another psql meta-command that the check reads as one (an unquoted backslash
  outside comments, strings and dollar-quoted bodies), such as `\c`, `\gexec` or
  `\set AUTOCOMMIT on`,
- contains a number the check reads differently from psql: a `$` right after a number or a
  parameter (`1$a$`, `1_$a$`, `$1$a$`), or an exponent sign with no digit after it (`1e-`,
  `1e+x`). psql reads `1e-` as one token, so in `1e--\!` the `--` is not a comment, and it
  reads `1_$a$` as one token, so no dollar-quoted body opens there. Write a space between a
  number and a dollar quote,
- uses psql variable interpolation (`:name`, `:'name'`, `:"name"`), which the check does not follow,
- contains the text `standard_conforming_strings`, `client_encoding` or `SET NAMES`, which
  change how psql reads the rest of the file, or
- contains the text `dblink`, `postgres_fdw` or `COPY` followed by `PROGRAM` with no `;`
  between them, which write from a second session that the runner's `ROLLBACK` does not reach.
  This is a text search over the whole file, comments and strings included. It finds these
  words only as they are written in the file.

To find transaction control, the check splits the file into statements at every `;` outside
comments, strings, quoted identifiers and dollar-quoted bodies, so a plpgsql
`begin ... end` block or `on commit drop` is not transaction control. Identifiers and
dollar-quote tags may hold non-ASCII characters, and a tag may have any length. An
unterminated quote, comment or dollar-quoted body is refused.

The check splits at a `;` that psql keeps inside one statement: a `;` inside parentheses,
and the `;` inside a SQL function body written with `BEGIN ATOMIC ... END`. This only adds
statement boundaries, so it can only cause a false refusal (the `END` of a `BEGIN ATOMIC`
body reads as transaction control), never a missed statement.

### Limits

The preflight does not catch:

- dynamic SQL that builds a name or a statement at run time, for example
  `execute 'create extension db' || 'link'`. Only the marker check and the `ROLLBACK` apply;
  a second session opened this way is outside both;
- `COPY ... TO PROGRAM` with a `;` inside a string before `PROGRAM`, such as
  `copy (select ';') to program '...'`: the text search stops at that `;`;
- a corner of psql's scanner that the rules above do not name, where psql reads a statement
  boundary or a meta-command that the check does not. The rules above close the corners the
  reviews found (a carriage return, a string continuation, a control byte, a number next to
  a dollar quote or a `--`). They are not a proof that no other corner exists. A hidden
  `COMMIT` meets the marker check, unless the suite copied the marker to session level
  first (see [Scope](#scope)); a hidden meta-command runs in psql, and what it starts
  outside the runner's session is outside the marker check and the `ROLLBACK`.

### The probe in each suite

The probe at the top of each forward suite keeps the file safe when something other than
this runner sends it, such as `pnpm verify:phase <suite>`:

```sql
\set AUTOCOMMIT off
set local terroir.forward_suite = 'on';
do $forward_suite$ ... raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION' ... $forward_suite$;
```

With `AUTOCOMMIT` off, psql opens a transaction before the first statement and never
commits it, so the session ends with a rollback. A session still outside a transaction
block (where `SET LOCAL` has no effect) stops at the `do` block before its first write.

When a suite fails, the runner prints each `not ok` line with its pgTAP diagnostics under
the suite's counts.

## Rollback: what the check refuses

Before it takes the lock, the rollback run reads every down, `unwind`, `seed`, up and `check`
file it will send. It refuses the whole run if one of them:

- is not valid UTF-8, or holds a control byte other than tab and line feed (a carriage return is one),
- has transaction control or a psql meta-command. Two readings must both find none: the one
  that [db:migrate](local-migrate.md) uses, and the one of the forward suites. So what either
  refuses is refused here, also where it does no harm: a quote after a backslash in a plain
  string (`escape '\'`) and a `BEGIN ATOMIC` function body,
- has a `COPY` statement. psql reads the lines after `COPY ... FROM STDIN` as data, up to the
  end of the script if no `\.` stops it,
- names the client encoding, `standard_conforming_strings`, `dblink`, `postgres_fdw` or
  `COPY ... PROGRAM`, comments included.

A string that continues over a line break is accepted here: migrations on `main` hold some.

The check is a drift guard, not a proof: like the forward one it can miss dynamic SQL and
corners of psql's scanner ([Limits](#limits)). Behind it, each round trip sets a random marker
after its `BEGIN` and tests it after the last file. If the transaction ended on the way, the
run fails with `ROUND_TRIP_LEFT_RUNNER_TRANSACTION`. Then the script prints
`ROUND_TRIP_COMPLETE`. A round trip that doesn't end with that line fails too, because its last
lines never ran. Neither undoes a commit. What came after it is rolled back, because psql runs
with `AUTOCOMMIT` off. After a commit, rebuild the stack ([local-stack.md](local-stack.md)).

A pair may also say what its down file must refuse over (`REFUSALS`, so far 0217, 0218, 0219, 0220 and 0222). For each such row the run
empties the tables, writes the row, sends the real down file and wants its `*_DOWN_REQUIRES_*` error. Another
error, or none, fails the run. Each try is a transaction of its own that never commits.

## Writing a forward suite

- Start the file with `FORWARD_SUITE_HEADER` (copy it from an existing suite). Never add
  `begin;`, `commit;` or `rollback;`.
- Save the suite and its fixtures as UTF-8 with `\n` line endings, and write each string
  literal as one string (see the plain file rules in [The preflight](#the-preflight)).
- Assert only on rows the suite created in its own transaction. Scope every count and
  every lookup by the ids the suite or its fixture inserted (for example
  `where owner_tenant_id in (...)`), never a whole table. The stack is shared and keeps
  rows from live runs, so a global `count(*)` or an unscoped `order by id limit 1` breaks
  as soon as another run commits a row.
- A fixture's fixed ids are a valid scope. The fixture's insert of a fixed primary key only
  succeeds when no committed row holds it. Any row that references that key through a
  foreign key was therefore written in the same transaction.
- Counts under `set local role authenticated` with a fixture actor are already scoped by
  row-level security. Counts as the database owner bypass it and need an explicit scope.
- Add the file to `FORWARD_SQL_SUITES`. `node --test scripts/db/sql-suites.test.mjs`
  checks every listed suite against the preflight.
