# SQL regression suites

`scripts/db/sql-suites.mjs` runs the SQL suites under `supabase/tests/` against the local
stack `terroir-rebuild-local` ([local-stack.md](local-stack.md) has the stack, the lock and
the guards). It has four modes. Each one checks first that every `.sql` and `.py` file under
`supabase/tests/` belongs to exactly one category, and stops if a file is unclassified or a
listed file is missing.

| Command | What it runs | Database | Rows left behind |
|---|---|---|---|
| `pnpm db:test:forward` | The pgTAP suites in `FORWARD_SQL_SUITES`, one psql session per suite | Yes, under the host lock | None |
| `pnpm db:test:rollback` | `downs:check`, then each down -> up pair in `ROLLBACK_ROUNDTRIP_MIGRATIONS` inside one `BEGIN ... ROLLBACK` | Yes, under the host lock | None by design (unchanged by this runbook and not rerun for it) |
| `pnpm db:test:concurrency` | The Python source contracts in `CONCURRENCY_CONTRACT_SUITES` | No | None: they only read files |
| `node scripts/db/sql-suites.mjs inventory` | The classification check alone | No | None |

Sequence values are never rolled back, in any mode. A suite that advances a sequence leaves
it advanced. That is not a row.

The rows that do accumulate on the shared stack come from the live Vitest suites run through
`pnpm verify:phase` (retained pilot runs keep immutable ledger rows on purpose; see
"Maintenance of retained and leftover runs" in [local-stack.md](local-stack.md)), not from
these modes. The multi-session concurrency drills under `scripts/local/` are separate
scripts and are not part of `db:test:concurrency`.

## Forward: safe to repeat on the shared stack

The runner owns the transaction of every forward suite. For each file it sends:

1. the check that the session is on the verified cluster,
2. the pgTAP prelude (`create extension if not exists pgtap`, the search path),
3. `BEGIN;`, the suite with its `\ir` includes inlined, then `ROLLBACK;`.

Nothing a forward suite writes survives the run. If a statement fails, `ON_ERROR_STOP`
ends the psql session before `ROLLBACK;`, and Postgres aborts the open transaction. The
only lasting effect is the one-time pgTAP extension from the prelude.

Before it takes the lock, the runner checks every forward suite and refuses the whole run if
any file (includes inlined):

- does not start with the transaction probe `FORWARD_SUITE_HEADER` (comment lines may come first),
- contains its own transaction control (`BEGIN`, `START TRANSACTION`, `COMMIT`, `END`,
  `ROLLBACK`, `ABORT`, `SAVEPOINT`, `RELEASE`, `PREPARE TRANSACTION`), or
- contains any other psql meta-command, such as `\c`, `\gexec` or `\set AUTOCOMMIT on`.

The check reads statements the way psql does: comments, quoted strings, quoted identifiers
and dollar-quoted bodies are skipped, so a plpgsql `begin ... end` block or `on commit drop`
is not transaction control. An unterminated quote or comment is refused.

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

## Writing a forward suite

- Start the file with `FORWARD_SUITE_HEADER` (copy it from an existing suite). Never add
  `begin;`, `commit;` or `rollback;`.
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
