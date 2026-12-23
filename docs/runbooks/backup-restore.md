# Back up and restore

Two commands cover the local stack `terroir-rebuild-local`:

| Command | What it does |
|---|---|
| `pnpm backup:local` | Makes one encrypted backup of the database and every stored photo and image |
| `pnpm backup:verify` | Restores that backup into a throwaway database and proves it matches |

A backup counts only after `backup:verify` has passed on it.

**Status.** Both commands have unit tests that use stand-ins for the database, storage,
Docker and age. Neither has been run against a real database yet, and no recovery time
has been measured. The first drill is described in [RESTORE-DRILL.md](../RESTORE-DRILL.md).
Hosted backups do not exist; see [Owner decisions](#owner-decisions).

If the `pnpm` names are not in `package.json` yet, run the same thing directly:

```sh
bash scripts/local/candidate-env.sh node scripts/backup/backup-local.mjs <flags>
bash scripts/local/candidate-env.sh node scripts/backup/backup-verify.mjs <flags>
```

## What you need

- The local stack running ([local-stack.md](local-stack.md)). `backup:verify` needs only Docker.
- On `PATH`: `pg_dump`, `pg_restore` and `psql` from PostgreSQL 17, `age`, `tar` and `docker`.
- Free space in the temporary folder for about twice the size of the database and photos.
- An age key pair. The person who will hold the key makes it, on the machine that will keep it:

  ```sh
  age-keygen -o /absolute/private/identity.txt
  age-keygen -y /absolute/private/identity.txt > /absolute/private/recipient.txt
  ```

Recent versions of age make a post-quantum key by default, which older ones cannot read. Both
kinds work here, but one recipient file cannot mix them. Record the age version with the key.

`recipient.txt` is public and can only encrypt. `identity.txt` opens every backup made for
it: keep it out of every repository, at mode 0600, and never on the machine that makes the
backups once real data is involved. **If the identity is lost, the backups cannot be opened.**

## Make a backup

```sh
pnpm backup:local --recipient-file=/absolute/private/recipient.txt --out=/absolute/private/backups
```

The command takes the stack lock first, and stops at once if another stack command is
running. Then it:

1. Proves the target is this project's own stack. There is no flag for a database address.
2. Opens one snapshot, and takes the dump, the exact row counts, a checksum of every
   non-empty table and the list of stored files from it.
3. Stops if the dump lacks a table.
4. Copies every stored file and records its path, size and SHA-256. It stops if a file is
   missing, if a bottle photo differs from its recorded SHA-256, or if a file changed
   while it was being copied.
5. Encrypts everything, and renames the finished folder into place as its last step.

The result is a new folder in `--out`, named with the time in UTC:

```text
terroir-backup-<date>T<time>Z-<8 characters>/
  <name>.tar.age         the encrypted database, photos and evidence
  <name>.manifest.json   sizes, hashes, tool versions and the database image; no row data or photo names
  <name>.sha256          checksums of the two files above
```

`--out` must be outside every Git checkout and at mode 0700. The command creates it if it is
absent. It never changes or deletes an earlier backup, so watch the disk space.

### Images that were already lost

Older invoice scans and wines can name an image that was never stored. The backup stops and
lists them. If the loss is already known, add `--accept-missing-legacy-images`: the backup
then records each one, and `backup:verify` accepts exactly that list. A missing bottle photo
is never accepted.

### If it is interrupted

Ctrl+C, a closed terminal and a normal stop all remove the unfinished files. A forced kill or
a power loss cannot. After one, check for these:

- `.incomplete-terroir-backup-...` in the `--out` folder. It is not a backup, and
  `backup:verify` refuses it. Remove it.
- `terroir-backup-...` or `terroir-backup-verify-...` in the temporary folder
  (`echo "$TMPDIR"`). **It holds decrypted data.** Remove it.
- The stack lock. The next stack command prints how to clear it.
- A container named `terroir-backup-verify-...`. Stop it with `docker stop <name>`.

## Verify a backup

```sh
pnpm backup:verify --backup=/absolute/private/backups/<name> --identity-file=/absolute/private/identity.txt
```

It never connects to the app's stack. It checks the checksums, decrypts, starts one new
container on `127.0.0.1` with a random name, restores the dump into it, and checks:

- every table's row count and content checksum, every sequence, and the migration version;
- that each stock balance equals the sum of its postings, and its version their count;
- that every stored file still has its recorded SHA-256, and every bottle photo row matches its file.

The last line reads `Result: PASS` or `Result: FAIL`, with the reasons above it. A report is
written beside the backup folder as `<name>.verify-<time>.json`. It holds counts and these
times in seconds: `unpack_seconds`, `restore_seconds`, `compare_seconds` and `total_seconds`.
A failure can name a photo's path, so read a failed report before sharing it.

The command removes only the container it started, and only its own temporary folder.

## Measured recovery time

Not measured yet. Copy it from the first passing report on the synthetic stack. Unpacking plus
restoring is the shortest a database recovery can take; it leaves out getting the backup and
the key, putting files back into storage, and starting the app.

| Date | Rows | Stored files | Unpack | Restore | Compare | Total |
|---|---|---|---|---|---|---|
| (no drill yet) | | | | | | |

## Recovering for real

**No command does this, and these steps have never been rehearsed.** `backup:verify` proves
the data can be read back; it does not put it into a running app. Pointing any restore at a
database people use is the owner's decision each time.

1. Stop writes to the damaged app. Keep the damaged database: do not reset or overwrite it.
2. Run `backup:verify` on the backup you intend to use. Go on only if it passes.
3. Create a new, empty Supabase database on the PostgreSQL image named in the manifest.
4. Create the role `scope_authorizer` exactly as `supabase/migrations/0152_scope_foundation.sql`
   does. A dump does not carry roles, and some functions belong to this one.
5. Decrypt with `age --decrypt` into a private folder, unpack it with `tar`, and restore
   `database.dump` with `pg_restore`, leaving out `--no-owner` and `--no-privileges`. The dump
   holds owners and grants. The drill skips them, so **it does not prove that permissions come
   back**: check them before anyone signs in.
6. Put the files back into storage. `objects.json` gives the bucket and path for each numbered
   file in `objects/`. Compare each SHA-256 after the upload.
7. Check sign-in for each role, one restaurant's stock and one bottle photo, then reopen the app.

A backup does not hold server settings: sign-in signing keys, API keys, role passwords,
environment variables, or the key that protects database vault secrets. Restored sessions and
vault secrets may not work without them.

## Owner decisions

Nothing below is built. The repository allows one workflow and no repository secrets, so
hosted backups need a place to run that the owner chooses.

| Decision | Options | Suggested starting point |
|---|---|---|
| Hosted schedule | The host's own daily backups; point-in-time recovery; a scheduled job outside this repository | The host's daily backups before the first real restaurant, plus this tool's photo and restore checks. A host's database backup does not normally include stored files |
| Off-site storage | A second provider's private bucket with object lock; an encrypted drive kept elsewhere | A private bucket at a different provider, holding only the encrypted folders |
| Retention | How many daily, weekly and monthly backups, and who deletes old ones | 14 daily, 8 weekly and 12 monthly, checked against privacy promises: deleted people stay in old backups until those expire |
| Who holds the decryption key | One person; two people with separate copies | Two named people, each with a copy off the backup machine, and a yearly test that both can open a backup |

Choosing any of these can add cost and moves customer data to another place, so an agent does
not choose it.
