# Restore drill

A restore drill proves that a backup can be read back before anyone needs it. This page is the
checklist. [runbooks/backup-restore.md](runbooks/backup-restore.md) explains the commands, what
a backup leaves out, and the owner's open decisions.

**No drill has been recorded for this app yet.** The recovery time is unknown until one is.

## Run it

Use the synthetic local stack only, and a key pair made for the drill. Run nothing else on the
stack meanwhile: the backup takes the stack lock.

1. Make a private folder and a drill key:

   ```sh
   mkdir -m 700 /absolute/private/drill
   age-keygen -o /absolute/private/drill/identity.txt
   age-keygen -y /absolute/private/drill/identity.txt > /absolute/private/drill/recipient.txt
   ```

2. Back up. Continue only if it ends with `Backup written:`.

   ```sh
   pnpm backup:local --recipient-file=/absolute/private/drill/recipient.txt --out=/absolute/private/drill/backups
   ```

3. Verify the folder it named.

   ```sh
   pnpm backup:verify --backup=/absolute/private/drill/backups/<name> --identity-file=/absolute/private/drill/identity.txt
   ```

4. Check that the last line starts with `Result: PASS` and names no accepted images, that
   `docker ps` lists no `terroir-backup-verify-` container, and that the stack still runs.
5. Prove that damage is caught. Copy the backup folder under the same name into another private
   folder, change one byte of the `.tar.age` file, and verify the copy. It must fail with
   `Checksum mismatch`.
6. Record the result below, and the times in the runbook's table.

A drill passes only if steps 2 to 5 all behave as written. A failed drill is a finding: keep the
report, fix the cause and run it again. Do not edit a report.

## When to run it

- Before the first real restaurant's data goes in.
- After a change to the backup scripts, the database image or its major version.
- After a migration that adds a schema, an extension, a role or a storage bucket.
- On the schedule the owner sets for hosted backups, using a hosted backup.

## Record

Copy the values from the report. Leave out names, addresses and folder paths.

| Date | Commit | Migration | Tables | Rows | Stored files | Bottle photos | Total seconds | Changed byte refused | Result |
|---|---|---|---|---|---|---|---|---|---|
| (no drill yet) | | | | | | | | | |

## The database-only script

`pnpm drill:restore` runs `scripts/restore-drill.mjs`, the older script that `backup:verify` is
built on. It takes its settings from `RESTORE_ARTIFACT_DIR` and `RESTORE_AGE_IDENTITY_FILE`, and
compares the database only. It does not check photos or stock balances, so it does not count as a
drill for this app. Its one extra use is debugging: `RESTORE_KEEP_WORKDIR=1` keeps the container
and the **decrypted** files. Remove both by hand afterwards.
