# Back up and restore

Two commands cover the local stack `terroir-rebuild-local`:

| Command | What it does |
|---|---|
| `pnpm backup:local` | Makes one encrypted backup of the database and every stored photo and image |
| `pnpm backup:verify` | Restores that backup into a throwaway database and proves it matches |

A backup counts only after `backup:verify` has passed on it.

**Status.** Both commands have unit tests that use stand-ins for the database, storage,
Docker and age. Both also passed a drill on the local stack with invented data on
2026-12-27; its times are [below](#measured-recovery-time). The first full drill is described in [RESTORE-DRILL.md](../RESTORE-DRILL.md).
Hosted backups do not exist; see [Owner decisions](#owner-decisions).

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

Older invoice scans, wines and wine catalog entries can name an image that was never stored.
The backup stops and lists them. This is the default, and the rule.

`--accept-missing-legacy-images` is a stated exception to it, for a loss that is already known.
**It accepts every such image that is missing at that moment**, so read the list from the
refused run first. The backup prints and records each one, `backup:verify` accepts exactly
that list, and both commands give the number on their result line. A missing bottle photo is
never accepted.

### If it is interrupted

Ctrl+C, a closed terminal and a normal stop all end the run and remove the unfinished files. A
stop sent only to the command takes effect when the current step ends, which can take minutes
during a dump or a restore. A forced kill or a power loss removes nothing. After one, check for
these:

- `.incomplete-terroir-backup-...` in the `--out` folder. It is not a backup, and
  `backup:verify` refuses it. Remove it.
- `terroir-backup-...` or `terroir-backup-verify-...` in the temporary folder
  (`echo "$TMPDIR"`). **It holds decrypted data.** Remove it.
- The stack lock. The next stack command prints how to clear it.
- A container named `terroir-backup-verify-...`. Stop it with `docker stop <name>`.

If a command cannot remove its decrypted files, it fails and names the folder. Remove that
folder by hand. A backup that was already finished is kept, and the message names it.

## Verify a backup

```sh
pnpm backup:verify --backup=/absolute/private/backups/<name> --identity-file=/absolute/private/identity.txt
```

It never connects to the app's stack. It checks the checksums, decrypts, starts one new
container on `127.0.0.1` with a random name, switches off the database's scheduled jobs so
they cannot change the copy, restores the dump into it, and checks:

- every table's row count and content checksum, every sequence, and the migration version;
- that each stock balance equals the sum of its postings, and its version their count;
- that every stored file still has its recorded SHA-256, and every bottle photo row matches its file.

The last line starts with `Result: PASS` or `Result: FAIL`, with the reasons above it. A report
is written beside the backup folder as `<name>.verify-<time>.json`. It holds counts and these
times in seconds: `unpack_seconds`, `restore_seconds`, `compare_seconds` and `total_seconds`.
A failure can name a photo's path, so read a failed report before sharing it.

The command removes only the container it started, and only its own temporary folder.

## Measured recovery time

Copied from the passing reports on the synthetic stack. Unpacking plus
restoring is the shortest a database recovery can take; it leaves out getting the backup and
the key, putting files back into storage, and starting the app.

| Date | Rows | Stored files | Unpack | Restore | Compare | Total |
|---|---|---|---|---|---|---|
| 2026-12-27 | 2,310 | 1 | under 1 s | 9.1 s | 6 s | 16.2 s |

## Recovering for real

**No command does this, and these steps have never been rehearsed.** `backup:verify` proves
the data can be read back; it does not put it into a running app. Pointing any restore at a
database people use is the owner's decision each time.

1. Stop writes to the damaged app. Keep the damaged database: do not reset or overwrite it.
2. Run `backup:verify` on the backup you intend to use. Go on only if it passes.
3. Create a new, empty Supabase database on the PostgreSQL image named in the manifest.
4. Create the role `scope_authorizer` exactly as `supabase/migrations/0152_scope_foundation.sql`
   does. A dump does not carry roles, and some functions belong to this one.
5. Decrypt with `age --decrypt` into a private folder and unpack it with `tar`. Then restore as
   `supabase_admin`, the image's superuser. A hosted project does not give you that role, so
   restoring into one needs its own plan.

   A new Supabase database is not empty: it already has the `auth` and `storage` schemas and
   some event triggers of its own. First remove those triggers, as the drill does, because they
   can block the clean-up that `pg_restore` starts with. The dump brings its own back:

   ```sql
   do $$
   declare t record;
   begin
     for t in
       select evt.evtname
       from pg_event_trigger evt
       where not exists (
         select 1
         from pg_depend d
         where d.classid = 'pg_event_trigger'::regclass
           and d.objid = evt.oid
           and d.deptype = 'e'
       )
     loop
       execute format('drop event trigger if exists %I', t.evtname);
     end loop;
   end $$;
   ```

   Then restore. Put the connection in a private service file, not on the command line:

   ```sh
   PGSERVICEFILE=/absolute/private/pg_service.conf pg_restore --dbname=service=<name> \
     --clean --if-exists --exit-on-error /absolute/private/database.dump
   ```

   Without `--clean --if-exists` it stops at `schema "auth" already exists`. **`--clean` drops
   what it is about to replace, so check the address twice: this must be the new database.**
   There is no `--no-owner` or `--no-privileges` here, because the dump holds owners and grants.
   The drill skips them, so **it does not prove that permissions come back**: check them before
   anyone signs in.
6. Put the files back into storage. `objects.json` gives the bucket and path for each numbered
   file in `objects/`. The restore already brought back the `storage.objects` rows, so a plain
   upload is refused as a duplicate: the upload must overwrite. For each file:
   - use the new server's own service key, from a server-side client that reads it from a private
     environment file. A signed-in person cannot do this: they may not overwrite invoice or
     collection photos. Keep the key out of command arguments, logs and this repository;
   - read its content type from the restored row (`metadata->>'mimetype'`) before you upload;
   - send it to `POST /storage/v1/object/<bucket>/<path>` with that `content-type` and the
     header `x-upsert: true`;
   - download it again with the same client and compare its SHA-256 with `objects.json`. Stop at the first difference.
7. Remove the rows of members' photos that the backup left out on purpose: uploads that had not
   finished, and deleted photos. Their `storage.objects` rows came back without a file, and
   such a row makes the person's next try of that upload fail. Compare the rows of the bucket
   `member-media` with `objects.json`, and in the new database only, in one transaction, run
   `set local storage.allow_delete_query = 'true'` and delete the rows it doesn't list.
8. Check sign-in for each role, one restaurant's stock and one bottle photo, then reopen the app.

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
