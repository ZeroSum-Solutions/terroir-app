# Apply or revert a migration on the local stack

`pnpm db:migrate` brings the running synthetic stack `terroir-rebuild-local` up to a
checkout that adds one to three migrations, and takes the newest one back off. It
does not rebuild anything. Read [local-stack.md](local-stack.md) first: the same
candidate identity, wrapper and host lock apply.

## Scope

The file checks below are a drift guard for migrations written plainly in UTF-8. Such
files are committed, reviewed, and never edited once they are on `main`. The checks
are not a byte-exact copy of psql under every client encoding. Instead, the encoding
is fixed:

- db:migrate sets the client encoding UTF8 on every psql it starts.
- A file that is not valid UTF-8 is refused.
- A file that names the client encoding outside a comment, in the plain spellings
  listed below, is refused.
- A file is refused when a non-ASCII character comes directly before a backslash, or
  before one of the brackets and symbols listed below in code. A two-byte client
  encoding could hide these characters, and hiding them would change what the lexer
  reads.

The section [The client encoding](#the-client-encoding) gives the details, and
[Limits](#limits) lists what the checks do not try to catch and one known false
positive.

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
inspected, pinned by its id. Every psql it runs in that container has
`PGCLIENTENCODING=UTF8`, and so does the one host psql that reads the cluster id over
the canonical URL. `show client_encoding` must answer `UTF8` before
anything is written (a dry run makes this check too). The lock is
released on every exit.

Before the lock, for every run, after the preflight (a clean environment and the
candidate config):

- Every forward file in `supabase/migrations/` is a regular file with a valid name
  and valid UTF-8. No forward file holds transaction control or a psql meta-command,
  names the client encoding, or holds `COPY ... FROM STDIN` (see below).
- `supabase/migrations/down`, when it exists, is a real directory, not a symlink or a
  file. A missing down directory passes this check; the down-file check under the
  lock then names the missing down file.

Apply:

- The recorded history must be an exact prefix of this checkout's migrations:
  version, name and recorded statements, row by row. Pending means the rest.
- At most three may be pending. A stack further behind is told to rebuild
  (`pnpm db:bootstrap`) before any down file is checked.
- Each pending migration needs a paired down file in `supabase/migrations/down/`
  that passes these checks:
  - It is a regular file, not a symlink, a directory or a FIFO. It is opened without
    following a symlink and without waiting on a FIFO.
  - It is valid UTF-8.
  - It holds at least one statement.
  - It holds no transaction control and no psql meta-command.
  - It does not name the client encoding (see below).
  - It holds no `COPY ... FROM STDIN`, which would read the history delete that
    follows it on stdin as data.

  A down file that cannot be opened is refused with its error code (for example
  `EACCES`).
- Each file runs in one `psql -1` transaction with its history row. Afterwards the
  history must match the whole checkout.
- With nothing pending it prints `nothing to apply` and exits 0.

Revert `<version>`:

- The history must match the whole checkout, with recorded statements.
- `<version>` must be the newest recorded migration. Any other version is refused.
- Its down file passes the same down-file checks as for an apply.
- The down file and `delete from supabase_migrations.schema_migrations where version = '<version>'`
  run in one `psql -1` transaction. Afterwards the history must equal the checkout
  without that migration.

## Transaction control and psql meta-commands

Each file runs in one `psql -1` transaction with its history row, so a file must not
open, end or split that transaction, and must not hand psql a command of its own. A
small lexer that follows psql's token rules skips `--` and nested `/* */` comments,
`''` strings, quoted identifiers and dollar-quoted bodies (`$$...$$`,
`$tag$...$tag$`), and then refuses:

- a top-level statement whose first keyword is `begin`, `start`, `commit`, `end`,
  `rollback`, `abort`, `savepoint`, `release` or `prepare` (this covers
  `commit prepared` and `rollback prepared`), wherever it sits on a line, so
  `select 1; commit;` is refused;
- a backslash anywhere outside those spans, which psql reads as a meta-command
  (`\q`, `\i other.sql`, `\! cmd`);
- a quote that follows an odd run of backslashes inside a plain `''` or `N''`
  string, such as `'a\'`;
- a NUL character: psql reads a line as a C string and drops the rest of it.

The token rules are psql's, for a file read as UTF-8 with the client encoding UTF8.
Every character outside ASCII is then an identifier character, so `×$$`, a word
that ends in a combining accent before `$$`, and a word followed by a no-break space
and `$$` are identifiers, not dollar quotes. Only space, tab, line feed, carriage return, form feed and vertical tab are blanks. A digit does not start
an identifier, so in `1$$` the `$$` opens a dollar quote, and a word right after a
digit is number junk, not a string prefix (`1e'x'` holds a plain string). In UTF-8,
`E''` strings always take backslash escapes, and `B''`, `X''` and `U&''` strings never
do. A
UTF-8 byte order mark at the start of a file is skipped, as psql skips it.

A plain `''` string takes backslash escapes only while `standard_conforming_strings`
is off. That setting can be changed by the file itself, a role or a database, so the
verdict must not depend on it. The two readings of a file differ only at a quote that
follows an odd run of backslashes in a plain string. Such a quote is refused, and the
refusal also lists what the escape reading would run. With the setting on (the
default), `select 'a\';` is a whole statement. With it off, the string runs on.

PL/pgSQL `BEGIN` and `END` inside a dollar-quoted body are not refused. A SQL-standard
`BEGIN ATOMIC` function body is refused (it fails closed); no migration uses one. A
file with an unterminated string, comment or dollar quote is refused as unscannable.

Fourteen existing down files are whole-file `BEGIN;` ... `COMMIT;` wrappers, and
db:migrate refuses them: the down files of 0048, 0075, 0076, 0079, 0080, 0081, 0082,
0083, 0084, 0097, 0098, 0099, 0100 and 0101. db:migrate reads a down file only for a
pending migration or for the newest recorded one, so these are never read on a stack
at `main`'s history. Migrations on `main` are not edited; a revert of one of these
versions is not available here. No forward file is refused.

## The client encoding

The lexer reads the file as Unicode text. psql reads bytes in the session's client
encoding. In SJIS, BIG5 or GBK, a byte from 0x40 to 0x7E can be the second byte of a
two-byte character. Under those encodings psql can skip a backslash or a bracket that
the lexer sees, and a top-level `commit` can then run without the lexer seeing it. So
db:migrate fixes the encoding instead of reading every encoding:

- **The pin.** db:migrate runs psql in the database container as
  `docker exec -e PGCLIENTENCODING=UTF8 ... psql`. libpq sends the encoding as a
  startup parameter, and a startup parameter outranks a role or database default. The
  one psql it runs on the host, which reads the cluster id over the canonical URL, has
  `PGCLIENTENCODING=UTF8` in its environment too. The stack check reads
  `show client_encoding` through the same session settings as the container runs and
  refuses anything but `UTF8`.
- **UTF-8 only.** A forward or down file that is not valid UTF-8 is refused (a Latin-1
  or SJIS byte, a truncated sequence). A leading byte order mark is kept and skipped,
  as before.
- **No encoding change (plain spellings).** A file is refused when `client_encoding`,
  or `SET NAMES` (also `SET LOCAL NAMES` and `SET SESSION NAMES`), appears outside a
  comment, in any letter case. This covers code, strings (`set_config('client_encoding', ...)`),
  quoted identifiers and dollar-quoted bodies. A comment inside a dollar-quoted body is
  part of the body and counts. A mention in a top-level `--` or `/* */` comment is
  accepted. `pg_client_encoding()` contains the name and is refused too.
- **No two-byte reading.** A file is refused when a non-ASCII character is directly
  followed by a backslash in code or in a `''` string of any kind. It is also refused
  when a non-ASCII character is directly followed by one of `@`, `[`, `]`, `^`,
  `` ` `` (backtick), `{`, `|`, `}` or `~` in code. A two-byte encoding can hide
  these characters, and hiding them would change what the lexer reads. Other bytes can
  be hidden too (see [Limits](#limits)), so this rule does not stand in for the name
  check. Letters, digits
  and `_` read the same either way. The brackets and symbols are accepted inside a
  string, where they neither end nor escape anything. A backslash and all of these
  characters are accepted inside a comment, a dollar-quoted body or a quoted
  identifier, where they do not change the reading either.

No committed forward or down file is refused by these encoding checks. Forward files
are checked by `forwardMigrations`, so `pnpm db:bootstrap` and `pnpm verify:phase`
refuse the same files. Only db:migrate pins the session encoding.

## Limits

The checks do not try to catch these:

- **A role or database default for `client_encoding`.** An earlier migration could
  set one. The pin overrides it for db:migrate's session, and the session check
  confirms `UTF8`.
- **An encoding change the name check cannot see.** The name check matches only the
  plain spellings above. It does not detect:
  - a Unicode-escaped identifier, such as `set U&"client\005fencoding" to ...`, with or
    without `UESCAPE`;
  - an `E''` escape in a `set_config` argument, such as `set_config(E'client\x5fencoding', ...)`;
  - a `LIKE` pattern on `pg_settings`, such as
    `update pg_settings set setting = ... where name like 'client%encoding'`;
  - a name built at run time (`'client_' || 'encoding'`, `chr()`), or a function created
    by an earlier migration that calls `set_config` when a later file runs it.

  After such a change psql reads the rest of the file in the new encoding. The two-byte
  rule does not cover this: in SJIS a non-ASCII character can hide a CR, and in BIG5 or
  GBK any byte, so a top-level `commit` can run unseen. What does hold is that db:migrate
  pins the client encoding to `UTF8` at the start of every session, so each file starts
  being read as UTF-8, and a file that is not valid UTF-8 is refused. Neither stops a
  file that changes the encoding part-way through itself; such a file is deliberately
  disguised, and review is what catches it.
- **Anything that needs a non-UTF-8 file.** Such a file is refused, not read.
- **`1.e'...'`.** The lexer reads it as an `E''` string, but psql reads number junk
  and then a plain string. The server rejects the junk, and `ON_ERROR_STOP` stops the
  run inside the `-1` transaction.
- **A swap of the down directory during a run.** `lstat` checks that
  `supabase/migrations/down` is a real directory, before the lock and again just
  before a down file is read. The down file is then opened with `O_NOFOLLOW`, which
  checks only the last path component. A directory replaced by a symlink between the
  `lstat` and the open would be read through. This needs local write access during
  the run.
- **psql variable interpolation (`:name`).** It is not modelled. With `-X` and only
  `ON_ERROR_STOP` set, interpolation cannot produce transaction control.
- **A statement that is a syntax error.** The lexer and psql can read it differently.
  psql runs with `ON_ERROR_STOP=1` inside `-1`, so nothing after that statement runs.

One known false positive: the `SET NAMES` match also refuses `update ... set names = ...`,
an UPDATE of a column called `names`. No committed file has one. The quoted form
`set "names" = ...` is not matched.

## Refusals, and checks after a write

These refuse before anything is written: no database write, no new journal file and
no journal line. The checks under the lock do run read queries (the candidate and
cluster checks and the history query).

- Any argument other than the four forms (before the preflight and the lock).
- The preflight: a clean process environment and the candidate config (before the
  lock).
- A forward file or down directory check above (before the lock), including a file
  that is not valid UTF-8 or that names the client encoding.
- The candidate, network, container and cluster checks, and the session's client
  encoding (under the lock).
- A history that is not an exact prefix (apply) or not the whole checkout (revert),
  more than three pending, a revert of anything but the newest, and every down-file
  check (under the lock, before the first write).

A dry run stops after these and writes nothing.

On a real run the journal file is opened just before the first database write: it
is created when it does not exist yet, and an existing journal is appended to. These
failures come after a write:

- **A file fails in the middle of an apply.** That file's transaction rolls back
  (unless the connection dropped after the commit: check `schema_migrations`). The
  files before it stay applied and recorded, each with a journal line. The next
  `pnpm db:migrate --dry-run` shows the rest as pending.
- **The history check after an apply fails.** Every pending file has committed and
  has its journal line, but `schema_migrations` does not match the checkout, which
  most likely means something else wrote to it in the meantime. The stack holds the new
  migrations. Read `schema_migrations`, then run `pnpm db:migrate --dry-run`: if the
  history is a prefix again, `pnpm db:migrate` re-applies what is missing; if not,
  rebuild with `pnpm db:bootstrap --recreate`.
- **The history check after a revert fails.** The down file and the history delete
  have committed together and the journal line is written, but `schema_migrations`
  does not equal the checkout without that migration. The migration's objects are
  gone. Read `schema_migrations`; when it equals the checkout without that version,
  `pnpm db:migrate` re-applies that version from the same checkout. Otherwise
  rebuild with `pnpm db:bootstrap --recreate`.

Inside a revert, a check that the history no longer holds that version or a later
one runs in the same transaction, so its failure rolls the whole revert back.

## Journal

Each real apply or revert appends one JSON line to
`~/.cache/terroir-rebuild/migrate-journal.jsonl` (file mode 0600, directory 0700):
time, cluster system identifier, action, version, name and the sha256 of the file
that ran. Dry runs, and refusals before a write, write nothing.

## A migration that is not on main yet

The stack is shared by every lane on the host, and its history must stay at `main`'s.
These steps work only for a number above the highest one on `main`. With a lower number, step 1 refuses, and so
does the revert in step 3. Such a migration needs a database rebuilt from the lane's checkout, and another rebuild
from `main` afterwards: see [Accounts and migration 0182](rebuild-release.md#accounts-and-migration-0182-on-a-hosted-project).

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

Some down files refuse to run once their own ledger rows exist, because stock history
is never deleted (0176 answers `WRITE_OFFS_DOWN_REQUIRES_NO_ROWS`). A live suite commits
such rows, so it closes the way back: step 3 and `pnpm db:test:rollback` then fail until
the stack is rebuilt. The dry run does not run the down file, so it does not show this.
Run the forward and rollback suites, and settle any change to the migration, before the
migration's own live suite.
