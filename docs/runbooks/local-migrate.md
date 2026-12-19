# Apply or revert a migration on the local stack

`pnpm db:migrate` brings the running synthetic stack `terroir-rebuild-local` up to a
checkout that adds one to three migrations, and takes the newest one back off. It
does not rebuild anything. Read [local-stack.md](local-stack.md) first: the same
candidate identity, wrapper and host lock apply.

## When to use it

- A branch adds a migration that is not on the stack yet, and `pnpm verify:phase`
  refuses because `schema_migrations` does not match the checkout.
- A live session for such a branch is over and the stack must go back to `main`'s
  history.

Use `pnpm db:bootstrap --recreate` instead when the history is not a prefix of the
checkout, when more than three migrations are pending, or when the stack was built
before statements were recorded (a legacy history). That rebuild removes the
project's volumes.

## Commands

Run from the repository root:

```bash
pnpm db:migrate --dry-run                  # every check and the plan; writes nothing
pnpm db:migrate                            # apply the pending migrations
pnpm db:migrate --revert <version> --dry-run
pnpm db:migrate --revert <version>         # revert the newest recorded migration
```

Any other argument is refused. Always run the dry run first and read the plan.

## What it checks

Under the host stack lock (`~/.cache/terroir-rebuild/db.lock`, command `db:migrate`)
it makes the checks `pnpm verify:phase` makes: candidate status, the loopback
network, container ownership with exactly one binding each, and the cluster behind
the canonical database URL. Every statement goes to the database container that was
inspected, pinned by its id. The lock is released on every exit.

Apply:

- The recorded history must be an exact prefix of this checkout's migrations:
  version, name and recorded statements, row by row. Pending means the rest.
- At most three may be pending. A stack further behind is told to rebuild
  (`pnpm db:bootstrap`) before any down file is checked.
- Each pending migration needs a paired down file in `supabase/migrations/down/`
  that is a regular file with at least one statement.
- Each file runs in one `psql -1` transaction with its history row. Afterwards the
  history must match the whole checkout.
- With nothing pending it prints `nothing to apply` and exits 0.

Revert `<version>`:

- The history must match the whole checkout, with recorded statements.
- `<version>` must be the newest recorded migration. Any other version is refused.
- The down file and `delete from supabase_migrations.schema_migrations where version = '<version>'`
  run in one `psql -1` transaction. Afterwards the history must equal the checkout
  without that migration.

Every refusal exits non-zero and writes nothing. A failure in the middle of an apply
leaves the files before it applied; the next run sees them as recorded.

## Journal

Each real apply or revert appends one JSON line to
`~/.cache/terroir-rebuild/migrate-journal.jsonl` (file mode 0600, directory 0700):
time, cluster system identifier, action, version, name and the sha256 of the file
that ran. Dry runs and refusals write nothing.

## A migration that is not on main yet

The stack is shared by every lane on the host, and its history must stay at `main`'s.
A lane that carries a migration not yet on `main`:

1. At the start of a live session, in the lane's worktree: `pnpm db:migrate --dry-run`,
   then `pnpm db:migrate`.
2. Run the live suites with `pnpm verify:phase`.
3. Before the session ends, in the same worktree: `pnpm db:migrate --revert <version> --dry-run`,
   then `pnpm db:migrate --revert <version>`. Run it even when a suite failed.
4. After the migration merges to `main`, apply it once from a `main` checkout and keep it.

While a lane's migration is applied, other lanes' `verify:phase` runs refuse the
history. Treat that like a busy lock: wait and retry. Never revert another lane's
migration.
