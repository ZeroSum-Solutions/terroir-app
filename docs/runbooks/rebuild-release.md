# Terroir v2 release preflight

The v2 source is `ZeroSum-Solutions/terroir-app`. A release must use a new,
separately verified web service and database. The other Terroir application is a
different project; its hosted resources and data are preserved.

## Current status

On October 13, 2026, Supabase again refused a new isolated staging project with
HTTP 402 for an account reason. The approved
new-resource cap is $25/month. It does not authorize settling those existing
invoices. No hosted readiness is established by compilation, local synthetic
proof, an open PR or this preflight.

## Source checkpoint

From a clean, reviewed feature commit:

```sh
bash scripts/local/candidate-env.sh node --test scripts/release/rebuild-preflight.test.mjs
bash scripts/local/candidate-env.sh node scripts/release/rebuild-preflight.mjs
```

The preflight checks the repository, committed tree and file modes. It rejects
runtime stores, dotenv values, database dumps, private keys and linked files.
It refuses export attributes that could omit or transform source and checks fixture
filenames before excluding them. It records the source SHA and inventory hash. It never loads credentials,
contacts a provider, changes settings, deploys or migrates a database. A separate
redacted secrets scan is still required: file names do not prove content safety.
Run `gitleaks detect --source . --no-banner --redact --log-opts BASE..HEAD`, replacing
BASE with the recorded checkpoint base. Record its exact argv, base, HEAD SHA
and zero exit in the private evidence receipt for the commit being packaged.
Also scan the inspected extracted source archive with `gitleaks dir --no-banner --redact ARCHIVE_DIRECTORY` and record its zero exit and the archive SHA256. This covers retained files predating BASE. Never publish unredacted scanner output.

Use `--archive /absolute/path/under/Backups/terroir-release/checkpoint.tar` to
create a new mode-0600 Git source archive, excluding the retained `test-invoices/`
fixture directory. The source fixture files remain in Git. The parent must exist and the destination
must not. Failed partial archives remain preserved; choose a new name rather
than overwriting. Inspect the archive and retain the returned SHA256. Never
upload the live worktree, even with `.railwayignore`; private ignored runtime
files exist there. This source archive is not a database backup or public asset
bundle. Public/server environment values must be bound separately at deployment.

## Normal login build premise

`next.config.ts` sets `skipProxyUrlNormalize: true` for Next 16.5.3. This global
URL-normalization opt-out preserves Flight headers so `src/proxy.ts` can deny
RSC, router-state, prefetch, segment-prefetch, action and next-url requests to
`GET /login`. Ordinary document reads remain allowed; HEAD and POST remain denied.

Bind the normal application's build to the exact configuration and proxy/policy
Source. The installed `getDefineEnv()` must select
`process.env.__NEXT_NO_MIDDLEWARE_URL_NORMALIZE` from this configuration. Rebuild
before testing the compiled proxy; an older build does not establish that binding.
The isolated bootstrap entry keeps its separate raw-request gate and fixed profile.
Source-only adapter tests use declared inert stubs and do not prove the compiled
proxy, a build or a running application. Root must complete normal-route regression
and the existing 40 browser cases before assigning release or criterion credit.

## Target binding

After creating and independently verifying only the new candidate resources,
prepare a value-free metadata manifest outside the repository. Supply exactly:
`version:1`, `sourceRepository`, `sourceCommit`, `supabaseProjectRef`,
`railwayProjectId`, `railwayServiceId`, `railwayEnvironmentId`, `appOrigin`,
`monthlyCapUsd:25`, `syntheticOnly:true`.

Pass that independently verified metadata file to the preflight with its
`--target` option. Do not manufacture resource identities to satisfy this check.

It binds the exact source and rejects known protected IDs, mismatched sources,
unsafe origins and unknown fields. Passing this validates metadata only. Root
must still inspect authenticated provider metadata for exact new ownership,
repository linkage, region/size, per-service resource limits, one replica,
private server-only keys and total cost. A shared workspace hard cap would
affect unrelated applications; never change it for this project.

Execute the reviewed empty-target capability probe, frozen migrations, private
synthetic SQL/Auth/HTTP/browser checks and restore/recovery rehearsal before
promotion. Record actual exits, target identities and exact deployed SHA.
Do not weaken failed role/extension guards or reuse another project's database.

## Candidate CI

The product owner authorized whole source CI and reviewed merge on October 13, 2026.
The sole active definition is `.github/workflows/rebuild-source.yml`, named
`Rebuild source checks`. `scripts/release/rebuild-ci.template.yml` mirrors it.
It runs for PRs targeting `main`, pushes to `main`, nightly and on demand. It uses GitHub-hosted Ubuntu, SHA-pinned actions, Node 24.18.0 and
pnpm 10.34.1. Every workflow `run` command uses `candidate-env.sh`, which retains CI
presence alongside its non-provider environment allowlist; installation uses
the frozen lockfile with lifecycle scripts disabled. The workflow grants
only read access to repository contents and uses no provider secrets,
deployment environments, database services or self-hosted runners.

`scripts/release/inherited-workflows/` preserves the seven inherited workflows
byte-for-byte, outside GitHub's executable directory.
The backup, preview-health and Playwright contracts read those archived files.
The candidate workflow contract verifies the exact archive hashes and rejects
extra active workflows, unpinned actions and unsafe trigger/runner/command drift.

The job is path-scoped but always runs, so it can stay a required check. Checkout
fetches full history and `scripts/ci/select-tests.mjs` chooses the source vitest run
and the lint step from the event. The "CI" section of `AGENTS.md` states the current
rules for pull requests, pushes to `main`, the nightly run and each class of changed
path; it is the only description to keep in step with the selector.

Build always runs: Tailwind v4 detects class names automatically in every
non-ignored text file, `docs/` and Markdown included, so a prose edit can change the
compiled CSS. The release guard and selector tests, the Python fixture test,
committed-source preflight, typecheck, the whole `src/test/contracts` directory and
the design, size, API, product and feature-ledger gates always run too.

Source gates cover release guards and committed-source preflight, typecheck,
the pilot/persona/custody/domain suites, physical-stock and collection-read
adapters, collection APIs and route policy, workflow and live-proof warning
contracts, changed surface lint, design/size/API/product/feature-ledger checks and compilation.
The inherited full product suite refuses CI without its required live database;
it is not selected here. SQL/Auth/browser/restore and hosted rehearsal remain
separate release gates. A source CI pass does not establish product or hosted
readiness.

Before enabling repository Actions, disable all seven registered inherited
workflow IDs and verify their `disabled_manually` states. Keep those IDs
disabled while the candidate PR runs and after merge. Once those disablements
are verified, push the reviewed candidate workflow while Actions is disabled,
enable Actions, open the consolidation PR and inspect its actual run
on the exact head commit and require `Rebuild source checks` through branch
protection before merge. Record the settings, check result and merged SHA
separately from hosted admission. This worker prepares the commit; the root
release coordinator owns settings, push and merge.

## Pilot verification & readiness check

Run the source, boundary, health, type, and release-readiness gates on the exact
candidate commit before packaging or promotion:

```sh
bash scripts/local/candidate-env.sh node --test scripts/release/rebuild-preflight.test.mjs scripts/release/pilot-readiness.test.mjs
bash scripts/local/candidate-env.sh node scripts/release/rebuild-preflight.mjs
bash scripts/local/candidate-env.sh npx vitest run src/health-endpoint.test.ts src/app/pilot/boundaries/
bash scripts/local/candidate-env.sh node scripts/check-file-size.mjs
bash scripts/local/candidate-env.sh npx tsc --noEmit
bash scripts/local/candidate-env.sh pnpm check:design
bash scripts/local/candidate-env.sh pnpm verify:api-contract
bash scripts/local/candidate-env.sh pnpm verify:product-conformance
bash scripts/local/candidate-env.sh pnpm verify:feature-ledger
```

Once deployed to an isolated candidate target, verify both liveness and bounded
readiness diagnostics without mutating stock or spending LLM tokens:

- **Liveness:** `GET /api/health` (and `HEAD /api/health`) returns HTTP `200` with
  `Cache-Control: no-store`.
- **Readiness diagnostics:** `GET /api/health?readiness=1` returns HTTP `200` with
  non-secret JSON: `status` (`"ok"` | `"degraded"`), `releaseSha` (from
  `VERCEL_GIT_COMMIT_SHA`, `TERROIR_RELEASE_SHA`, or `RAILWAY_GIT_COMMIT_SHA`,
  or `null`), `assistantMode`
  (`"offline"` | `"guided-demo"` | `"live"`), `database` (`"configured"` |
  `"unconfigured"`), `db` (`"connected"` | `"error"` | `"unconfigured"`), optional
  `dbReason`, and `timestamp`.
- **Automated readiness gate:**

```sh
node scripts/release/pilot-readiness.mjs \
  --sha "<EXACT_40_CHAR_COMMIT_SHA>" \
  --url "https://<isolated-candidate-origin>" \
  --assistant-mode guided-demo \
  --skip-env
```

Omit `--skip-env` when running inside the target runtime shell to also verify required
environment variable shapes (`NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
`NEXT_PUBLIC_APP_URL`, `TERROIR_CLIENT_ADDRESS_HEADER`) without printing secret values.

### Sign-in settings on a hosted project

- Before the first deployment, set `TERROIR_CLIENT_ADDRESS_HEADER=x-real-ip` on Railway.
  Without it every visitor shares five sign-in tries a minute.
- Then check that the host overwrites that header. Use a made-up email and two networks.
  From network A, send five sign-ins, each with a different forged `X-Real-IP`. Within the
  same minute, send one without a forged header from A: it must be refused with 429. Send
  one from network B: it must not be. If A is not refused, forged values are counted. If B is
  refused too, the header arrives doubled or unreadable and all visitors share one allowance.
- Keep one replica. The sign-in limits are held in memory, so each replica counts alone.
- In Supabase Auth, turn on secure password change and set the minimum password length to 8.
  `supabase/config.toml` sets them for the local stack only.
- Supabase Auth limits sign-ins by address and sees only this server's. Raise that limit, or
  add its IP address forwarding (a code change that needs a secret key), before real use.

### Accounts and migration 0182 on a hosted project

- Migration 0182 turns an actor off when its account is marked deleted or becomes anonymous. Removing the account
  row itself unlinks the actor, as before. The rule is correct only when Supabase Auth
  writes at `READ COMMITTED`, the PostgreSQL default. At `REPEATABLE READ` or `SERIALIZABLE`, a deletion that
  waited for an actor being created would not see that actor, and would leave it on.
- Check it before the first deployment and after a change to database or role settings. The first value must
  be `read committed` and the second must be empty:

  ```sql
  select current_setting('default_transaction_isolation') as isolation, (select string_agg(coalesce(d.datname, 'all databases') || '/' || coalesce(r.rolname, 'all roles') || ': ' || c, ', ') from pg_db_role_setting s left join pg_database d on d.oid = s.setdatabase left join pg_roles r on r.oid = s.setrole cross join unnest(s.setconfig) c where c ilike 'default_transaction_isolation=%') as overrides;
  ```

  This reads the settings. It does not show a level that Auth sets inside its own transaction.
- The migration also needs its owner to hold `UPDATE` on `auth.users`. Without it, 0182 applies cleanly, and then
  the first change that creates, links or turns on an actor fails. Apply 0182 as `postgres`, which then owns its
  functions. Both values must be `true` first:

  ```sql
  select has_table_privilege('postgres', 'auth.users', 'SELECT'), has_table_privilege('postgres', 'auth.users', 'UPDATE');
  ```
- `main` had 0184 before it had 0182. A database that already records 0184 without 0182 refuses 0182, because
  migrations apply in number order: `pnpm db:migrate` stops before it writes, and so do the forward and rollback
  suites and any `pnpm verify:phase` run that uses the stack. The same holds for any later migration numbered below 0184. Never add the
  missing row to the history by hand. Build a new, empty database and apply every migration in order.
  - **On the local stack** this is `pnpm db:bootstrap --recreate`, which deletes its data. Read the warning at the
    top of [local-stack.md](local-stack.md) first. Stop everyone and everything that writes, including the private
    address, before you make the backup, and keep them stopped until the rebuild is done. A write after the backup
    is lost, so if one happens, make and verify the backup again. A backup keeps a copy of the old database. It
    doesn't move rows into the new one: restoring all of it brings back the old history without 0182.
  - **On a hosted project** [backup-restore.md](backup-restore.md) doesn't apply. Keep the existing database, and
    don't replace one that holds data until there is a proven plan for moving that data.
- Apply 0182 while nobody is signing in or working. It locks `auth.users`, `public.actors`, `public.memberships`
  and `public.wine_notes` until it commits, and it sets no lock time limit, so one open transaction elsewhere can
  hold up every sign-in. Apply it in one transaction, as `pnpm db:migrate` does.
- The down file removes the triggers and their functions, and puts the older membership functions and policies
  back. It takes the same four locks, so run it only while nobody is working. `pnpm db:migrate --revert 0182`
  refuses while 0184 is recorded, because only the newest migration can be reverted. Actors that 0182 turned off,
  when it was applied or later, stay off. Only a backup made before 0182 ran has the earlier values, and restoring
  all of it also drops every later change.

### Migration 0187 on a database in use

0187 replaces the function behind pours, waste and their undo. It changes no table, right or stored row. Applying it
doesn't wait for calls that are already running, and `pnpm db:migrate` doesn't either.

- **What an old call can still do.** An undo that started before 0187 committed finishes by the old rule. At worst it
  puts one poured or wasted amount back on a bottle that was counted after that pour, as every such undo could before
  0187. The ledger stays consistent. A call that started later uses the new rule. If it happens, count that bottle again.
- **Before you apply it,** stop the app, the assistant and jobs. That doesn't stop someone who calls the database API
  directly with a valid sign-in, so old calls are checked for afterwards too.
- **After it is applied,** wait until every old call has ended. Run this as `postgres`, and take the time from its first
  row, not from your own clock. `sees_all` must be `true`, or the second query hides other users' sessions:

  ```sql
  select clock_timestamp() as applied_by, pg_has_role(current_user, 'pg_read_all_stats', 'USAGE') as sees_all;
  select pid, backend_type, usename, state, xact_start from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and xact_start is not null;
  select gid, prepared from pg_prepared_xacts where database = current_database();
  ```

  Keep the first `applied_by`. Repeat the other two until the second shows no row that started before it and the third
  shows no row at all. A prepared transaction shows when it was prepared, not when it started, so any one can be old.
  Background workers are listed too; an `autovacuum worker` makes no calls and can be ignored.
- **Only then look for an undo that slipped through.** The query has no start time on purpose: an old undo keeps the time
  at which it began, which can be earlier than the moment 0187 was applied. So it also lists the ones from long before:

  ```sql
  select u.bottle_id, u.recorded_at from public.physical_stock_events u join public.physical_stock_events o on o.id = u.reverses_event_id
  where u.event_kind = 'undo' and o.event_kind in ('pour', 'waste') and exists (select 1 from public.physical_stock_events c where c.bottle_id = u.bottle_id and c.event_kind = 'count'
   and (c.after_state->>'stateVersion')::bigint > (o.after_state->>'stateVersion')::bigint and (c.after_state->>'stateVersion')::bigint < (u.after_state->>'stateVersion')::bigint)
  order by u.recorded_at desc;
  ```

  This is a wide list of bottles to look at, not proof that a level is wrong. Count every listed bottle that is still in
  stock again, also one that shows a later count: the assistant's count can have been undone since, and the list doesn't
  show that. It also holds undos that were allowed because the count between was undone; counting such a bottle again
  does no harm. Start the app, the assistant and jobs again when the old calls are gone.
- **App and database can go in either order,** forward and back. An older app already treats this refusal as final; it
  only gives the general reason. To go back, run the down file first and then the app, so the newer words stay for as
  long as the refusal can appear. The down file brings the old undo back and changes no stored row.

### Migration 0191 on a database in use

0191 puts one new function in front of the count command and one in front of the command that begins a count, and keeps
the old ones behind them under new names. It adds one table, `pilot_count_baselines`, that no signed-in person can read.
It changes no right or stored row. A count begun before it has no row there and finishes by the old rule: at worst it adds
a delivery's bottles a second time, as it could before. A count begun later is refused when stock of that wine moved at
the place after it began, or when a newer count stands. Nothing is written for a refused count, so the person starts a count again.

- **The new app goes out before 0191.** An app from before it doesn't know the two new reasons: it reads them as "could
  not be confirmed", keeps offering "Check and send again", and every resend is refused again. Nothing is written by the
  resends, but the person has no way out in that app: it offers no "Discard and reload stock" for such an entry, and
  "Discard this count and start over" stays disabled while the entry waits. The way out is the new app and a reload of
  the tab.
- **Run the down file before an older app goes back,** for the same reason. The down file puts the old commands back and
  drops the table. A count begun under 0191 is then passed on unchecked, as one begun before it was.
- **Take 0195 and then 0194 back before 0191.** 0194 puts its own function in front of the count command; the 0191 down file would
  drop that one and leave the 0191 command behind it.
- **A tab opened before the new app needs a reload** to show the plain reason.
- **The turn-taking is checked by two suites.** `src/test/contracts/count-moved-stock-locks.test.ts` reads the migrations and needs no
  database. `src/adapters/pilot/count-moved-stock-live.test.ts` needs the local stack and runs through `pnpm verify:phase`: it holds the
  venue row from a third connection and shows each stock command waiting for it, then races two counts. A skip is not a pass.

### Migration 0192 on a database in use

0192 replaces the inner receiving command with the same text and one added condition: the outside account of a delivery is
looked up with its unit (package). Before it, a business that had opened a bottle had two outside accounts and the lookup could
take the millilitre one, so a delivery or its correction was refused. It leaves every table, right and stored row as it was, and the app does
not change.

- **App and database can go in either order,** forward and back. The down file puts the old lookup back.

### Migration 0193 on a database in use

0193 puts one new function in front of the correction command (reverse or replace a delivery) and keeps the old one behind it
under a new name. It adds two private helper functions and changes the assistant's check of a counted delivery to see a person's
count as well. It adds no table and changes no right or stored row, and the app does not change: the refusal is the one the
screen already shows for a delivery that cannot be corrected. A delivery that any standing count includes can no longer be taken
back or replaced; the person counts the difference instead. 0197 replaces this refusal:
with it in place a counted delivery can be corrected, and the correction restates the count in the log.

- **App and database can go in either order,** forward and back. The down file puts the old command and check back.
- **Take 0195 back before 0193.** 0195 calls the helper that the 0193 down file drops, and the database does not stop that drop, so
  rolling 0193 back alone while 0195 is in place leaves the undo check failing with "function does not exist". Roll back in reverse
  order: 0195, then 0194, then 0193.
- **A retry waits for the first call.** A reverse or replace takes the person's grants, then the business, then the venue, before it
  looks at whether its key was used (the order the command itself takes them), so a retry of a correction that is still running
  waits for it and is answered with the stored answer, also when a count of that delivery was recorded in between.
- **Known limit:** a delivery that was counted and then replaced before 0193 leaves a replacement no count includes, so it can
  still be corrected; counting it closes that.

### Migration 0194 on a database in use

0194 puts one new function in front of the count command and keeps the old one behind it under a new name. It adds one private
helper function, no table, and changes no right or stored row. A count that would add bottles to a delivery that was taken back
or replaced is refused with `PHYSICAL_COUNT_DELIVERY_REVERSED`, and nothing is written for it. A count that lowers such a
delivery or finds it at zero is recorded as before.

- **The new app goes out before 0194.** An app from before it doesn't know the new reason: it reads it as "could not be
  confirmed" and keeps offering "Check and send again", and every resend is refused again. The way out is the new app and a
  reload of the tab.
- **Run the down file before an older app goes back,** for the same reason. The down file puts the 0191 count command back.
- **Take 0195 back before 0194.** 0195 calls the helper that the 0194 down file drops.

### Migration 0195 on a database in use

0195 renames the 0172 check that decides whether an assistant's count can be undone and puts a new one in front of it. It adds three
private helper functions, no table, and changes no right or stored row. The undo is refused with `AGENT_COUNT_UNDO_UNAVAILABLE`
when a count of the same delivery at another place stands that was recorded after the assistant's count. That code, and the
screen words for it, are already in the app: the app can go out before or after 0195, and a screen opened before it may still
show "Undo" once for a count that is no longer open; pressing it is refused with those words.

- **Open bottles count too.** A count of open bottles, or of bottles and sealed places, is checked by the places its bottles are at.
  The undo is also closed for a count that names a delivery that was taken back, because the count command (0194) would refuse
  to raise that delivery again.
- **Known limit:** the order of the two counts is the order of their commit stamps. The stamp is taken from the clock after the
  venue lock, so it follows the order the commands ran in; a clock set back between the two counts can hide one.
- **Run the down file to take it back:** the undo is then open again for those counts, as before 0195.

### Migration 0196 on a database in use

0196 does for the assistant's counts what 0191 does for a person's, from the moment the number is proposed and not only
from the moment it is confirmed. It adds one table, `agent_count_baselines`, that no signed-in person can read, and changes no
right or stored row. Confirming a count that can no longer be true shows it as out of date, as it already does when the
counted bottles themselves changed. Nothing is written to stock, and the person asks for a new count.

- **It needs 0191 and goes in after 0192 to 0195,** the numbers kept for the other count guards: `pnpm db:migrate` can't take a
  lower number later.
- **App and database can go in either order.** The answer is one the app already knows.
- **A proposal made before it is confirmed by the old rule.** Reject the open count proposals from before it, or confirm them
  only after looking at stock.
- **The down file** puts the old commands back and drops the table. A proposal made under 0196 is then confirmed by the old rule.

### Migration 0197 on a database in use

0197 lets a delivery that was counted be taken back or replaced. Everything is added to the log and nothing in it changes: the
count is set aside by an entry of its own, the correction follows with its reason, and when the same wine and size replaces the
delivery, the counted number is carried over to the new one. Another wine or size starts at the corrected number and still has to
be counted. A delivery with a bottle that was opened, used, written off or moved elsewhere is refused as before. So is a counted
delivery whose last count is not the last thing that happened where its bottles stand: bottles left and came back, or only another
place was counted. The person counts it again where it stands, and the same correction then goes through. It adds two kinds
of operation and one read, `pilot_receipt_corrections` (who corrected a delivery, when, why, and what had been counted), which
everyone who can see the deliveries can call. It adds no table and changes no right or stored row.

- **The new app goes out before 0197.** An app from before it doesn't tell the person what happens to the count, and its
  closing-shift comparison doesn't know the new entries. Until 0197 is applied, the new app says that the note of a corrected
  delivery can't load, and the receipt download is unavailable while its range holds a corrected delivery.
- **Take 0197 back before 0195, 0194, 0193, 0178, 0176 or 0175.** It relies on all six, and the database does not stop them being taken back first.
- **It can't be taken back once it was used.** The down file stops with `COUNT_CORRECTIONS_RECORDED` when a counted delivery was
  corrected, because the older schema can't hold those entries and the log is never deleted. Go forward with a new migration.
- **Known limit:** when a count changed the number in another place (a bottle found or missing there), the delivery stays refused,
  also after a new count at home. The person corrects the number by counting; the delivery itself stays as it was received.
- **Known limit:** the role shown for a person is the one their grant holds now. When a person's role was changed in place, an
  older correction shows the newer role. The person recorded on the entry itself never changes.

### Migration 0198 on a database in use

0198 lets the server make an account for a person without a restaurant. It adds one closed table in a private schema and one
function for the server. For announced accounts only, it changes the sign-up trigger and refuses every owner's command and every
place in a restaurant. No stored row changes, and nothing calls the new function until the join page lands.

- **Keep public sign-up off in Auth**, on every stack. An account that Auth makes without the server is not announced, so it
  counts as a restaurant account and gets a restaurant. `supabase/config.toml` turns it off for the local stack (`[auth]`,
  `enable_signup = false`), and the stack's guard refuses anything else. A hosted project doesn't read that file: turn off
  "Allow new users to sign up" there by hand. Leave the email provider itself on, or nobody can sign in with a password.
  Joining, the accounts that an administrator makes, sign-in, reset and sign-in links for an account that exists work as before.
- **The server announces first.** It calls `open_member_signup` with an id of its own, waits for the answer, and only then makes
  the account with that id. The announcement must be committed first: Auth uses its own connection and can't see one that is
  still open. Announced after the account exists, it is refused with `MEMBER_ACCOUNT_EXISTS`, and the restaurant is already made.
- **A member account can't become a restaurant's.** Nobody has proved its email, so an owner who enters it is told that the
  account can't be used. That person needs another account for the restaurant until email is confirmed for members. Nothing
  checks an actor that an administrator links to a member account by hand: revoke its restaurant grants first.
- **It can't be taken back once it was used.** The down file stops with `MEMBER_ACCOUNTS_DOWN_REQUIRES_NO_ROWS` while an account
  is announced, also one that was never made. Go forward with a new migration. Before that check it takes its locks: it waits
  for the first one only, and stops with `55P03`, having changed nothing, when a sign-up, an invite, an owner's command or any
  page that reads memberships is running in that moment. Run it again, best at a quiet time.
  A sign-up that waits for the file fails and is tried again.

### Migration 0199 on a database in use

0199 lets a person join, with a profile, an age confirmation, a consent and a personal cellar. It adds three closed tables, one
private table of operation keys, and one command and one read for signed-in people. No stored row changes.

- **A person's first join holds the grant lock until it commits,** as creating a restaurant does. A delivery, count, till import
  or move sent in that moment is refused with `40001`, writes nothing and must be sent again.
- **A change to the age rule or the member terms is a new migration** (`member_internal.rules`), landed together with the app's.
- **It can't be taken back once somebody joined.** The down file stops with `MEMBER_PROFILES_DOWN_REQUIRES_NO_ROWS`, also for a
  profile that is closed. Go forward with a new migration. Before that check it takes its
  locks: it waits for the first one only, and stops with `55P03`, having changed nothing, when somebody is at work. Run it again.

### Migration 0200 on a database in use

0200 adds the commands and reads for a member's own profile and for finding other members. It adds functions and one trigger
on `actors`, adds one line to the function that turns off the actor of a deleted account (0182) and changes no stored
row. Adding the trigger holds writes to `actors` until the migration commits.

- **Put 0199 and 0200 on a database together.** Only 0200 closes the profile of an account that is deleted. A profile whose
  account was deleted while 0200 was missing stays open; `select member_internal.end_membership('<actor id>',true);` closes it.
- **Until 0205, closing a membership deletes nothing but the name and the stored answers.** The handle, the age rows and the consent rows
  stay, for nobody else to read, until the owner decides how long they are kept.
- **`close_membership` says whether the server may delete the account** (`deleteAccount`). If that deletion fails, the person
  sends the same command again. Whoever joined again in between leaves again by that.
- **An account that is deleted takes its open profile along,** whoever deletes it: the name goes and the handle stays taken. An
  actor that is only turned off keeps its profile, which nobody can open.
- **It can be taken back at any time.** The down file deletes the stored answers of its own commands, which serve only a request
  that is sent twice. Profiles, age rows and consent rows stay, and 0199's down file still stops while there is a profile.

### Migration 0201 on a database in use

0201 adds blocks and mutes between members, and the switch and the hourly allowance that every write of shared content asks. It
adds four closed tables and one private one, one command and two reads. No stored row changes.

- **Content is off until somebody turns it on.** Each kind of content gets its row in `surface_switches`, switched off, from the
  migration that brings its tables. Until then its write commands answer `SAFETY_NOT_OPEN`. Only `member_profile` starts on.
- **An action without a row in `write_allowances` is refused,** never unlimited.
- **It can't be taken back while anybody is blocked or muted.** The down file stops with `MEMBER_SAFETY_DOWN_REQUIRES_NO_ROWS`: the
  older schema would show those people to each other again without telling them.
- **A command or an account deletion that waits for a down file fails with `42883`** when that file, or the one of another member
  migration, drops a function it was about to call. Nothing is changed. Send it again.

### Migration 0202 on a database in use

0202 adds follows between members: one closed table, four commands and one read. No stored row changes. A profile
for followers now opens to whoever has a yes: somebody its owner accepted, or somebody who followed while it was open to members
or everyone. From here on the version of a profile made by joining
again goes on from the closed one's, so a page left open on the old profile can't save over the new one.

- **It can't be taken back while anybody follows anyone** or waits for an answer. The down file stops with
  `MEMBER_FOLLOWS_DOWN_REQUIRES_NO_ROWS`.
- **A follow that waits for the down file can also be refused with `SAFETY_SLOW_DOWN` or `42P01`,** because its allowance or its
  table is gone. Nothing is changed. The same holds for the actions of later migrations.

### Migration 0203 on a database in use

0203 adds reports: one closed table and one command. No stored row changes, and a report changes nothing that anybody sees.
Nobody can read a report until the moderation desk's reads land.

- **It can't be taken back while there is a report.** The down file stops with `MEMBER_REPORTS_DOWN_REQUIRES_NO_ROWS`.
  Somebody asked for help, and the copy is the only evidence.

### Migration 0204 on a database in use

0204 adds moderators, decisions and suspensions: two closed tables and one command. No stored row changes. It replaces six
helpers of 0200 to 0203, so a hidden name and a suspension count in every command at once. `content_reports` gets a check: a
report about what is not shared names who wrote it. 0203 can't have stored any other.

- **Nobody is a moderator after it.** The app can't make one. As `postgres`, for a member's handle:
  `insert into public.moderator_grants(actor_id) select actor_id from public.member_profiles where handle = '<handle>' and closed_at is null on conflict (actor_id) do update set granted_at = clock_timestamp(), revoked_at = null;`
  To take it back, also from somebody who closed their profile and could join again: `update public.moderator_grants g set revoked_at = clock_timestamp() from public.member_profiles p where p.actor_id = g.actor_id and p.handle = '<handle>';`
- **A suspension belongs to an account.** Closing a membership deletes an account that was made for membership alone. Its
  owner can sign up anew, with the same address, and is then not suspended.
- **It can't be taken back once somebody is a moderator or anything was decided.** The down file stops with
  `MEMBER_MODERATION_DOWN_REQUIRES_NO_ROWS`: hidden names would show again, and suspended people could write again.

### Migration 0205 on a database in use

0205 adds photos: a private bucket, two closed tables and three commands. No stored row changes, and no item can use a photo
until a later migration lets it.

- **The bucket has no storage policy, on purpose.** Only the server's own client moves bytes, after it wrote the file again
  without its location and camera data. Do not add a policy for `member-media`.
- **The backup must know these photos.** `scripts/backup/database-reader.mjs` reads the size and digest of a photo from
  `collection_photos` alone. Add `member_media` there before anybody can upload, or a backup can't check these files.
- **Closing a membership now also deletes photos, when the account goes with it.** They go at once, also if deleting the
  account then fails. An account that stays keeps its photos, and the stored answers of its uploads and deletions.
- **It can't be taken back while there is a photo.** The down file stops with `MEMBER_MEDIA_DOWN_REQUIRES_NO_ROWS`, also while
  only a file is left in the bucket.

### Migration 0206 on a database in use

0206 adds the reads of photos and the removal of their files, and repairs five functions of 0205. No stored row changes. It
stops with `MEMBER_READS_REQUIRES_NO_USED_PHOTOS` if an item already uses a photo: none can before it.

- **Put 0205 and 0206 on a database together.** Between them nobody can load a photo, and no file is ever removed.
- **Files go only when somebody asks.** The app asks after an upload or a delete. On a quiet day nothing does, and a deleted
  photo keeps its file. Rows that wait, without those an open report holds:
  `select count(*) from public.member_media m where m.deleted_at < now() - interval '1 hour' and not member_internal.is_evidence(m.media_id);`
- **Never delete a row of `member_media` by hand.** The row is all that says which file still has to go.
- **The down file refuses nothing**, because 0206 holds no row. It brings the faults of 0205 back, and photos stop loading.

### Migration 0207 on a database in use

0207 adds the reads for one's own reports and suspensions, and for the moderation desk. It adds functions only.

- **The desk stays empty until somebody is a moderator.** 0204 above says how to make one.
- **A later kind that can be reported must be added to `item_facts` and `is_party` in its own migration.** Forgetting `is_party`
  leaves every case of that kind off the desk, for all moderators, and `read_case` answers `SAFETY_NOT_OPEN` for it.

### Migration 0208 on a database in use

0208 adds wine pages and their vintages. It adds two empty tables and replaces four functions of Safety to know the new kind.

- **Wine pages start switched off.** Until the row `wine_page` of `surface_switches` is on, nobody can add a page or a vintage.
  Reading needs no switch, and there is nothing to read.
- **The undo stops once a page exists**, or a report of one, with `WINE_PAGES_DOWN_REQUIRES_NO_ROWS`. From then on, repair forward.

### Migration 0209 on a database in use

0209 adds one empty table and changes nothing that exists.

- **A link works while wine pages are switched off.** It shares nothing, so no switch stops it. Without a page there is nothing to
  link to.
- **The undo stops once a wine was linked**, also after the link was taken back, with `WINE_PAGE_LINKS_DOWN_REQUIRES_NO_ROWS`. From
  then on, repair forward.

### Migration 0210 on a database in use

0210 adds three empty tables for maps of a person's own racks, and a trigger on `physical_bottles`.

- **The trigger acts only on a bottle of a personal cellar** that moves, is opened, finished or retired. It empties the bottle's slot,
  if it has one, and changes no stock. A restaurant's bottles are left out.
- **Nobody sees a map yet.** 0211 adds the reads, and the screens come later. 0211 stores nothing, so its undo never stops. Neither does 0212, which reads
  the history of one bottle.
- **The undo stops once a unit was made or a bottle had a slot**, with `STORAGE_MAPS_DOWN_REQUIRES_NO_ROWS`. From then on, repair forward.

### Migration 0213 on a database in use

0213 adds one empty table for posts, and a trigger on `member_profiles`. It replaces seven functions of
Safety: four know the new kind, and a report, a decision and the check before a write hold more locks.

- **Posts start switched off.** Until the row `post` of `surface_switches` is on, nobody can write one. Reading and deleting need no
  switch. Switch it on only once people can report and block from the pages, and a moderator can hide a post.
- **A profile that closes erases the words of its posts and takes the photos off them**, in the same transaction. That can't be undone.
  A photo that is on a rack too stays there if the account stays, and one that an open report names is kept for the case.
- **The undo stops once a post exists**, also a deleted one, or a report of one, with `POSTS_DOWN_REQUIRES_NO_ROWS`. From then on,
  repair forward.

### Migration 0214 on a database in use

0214 adds one empty table for comments, and a trigger on `member_profiles`. It replaces eight functions of 0213 and the moderator's
own-interest check of Safety, so they know comments.

- **Comments start switched off.** The row `comment` of `surface_switches` is separate from the row `post`. Reading and deleting need no
  switch. Switch it on only once a comment can be reported from the page, and a moderator can hide one.
- **A profile that closes erases the words of its comments**, in the same transaction. That can't be undone.
- **A block between a writer and the author of the post hides the writer's comments below it from everybody**, not only from the two.
- **The undo stops once a comment exists**, also a deleted one, or a report of one, with `COMMENTS_REACTIONS_DOWN_REQUIRES_NO_ROWS`.
  From then on, repair forward.

### Migration 0216 on a database in use

0216 adds three empty tables for chats between two people, and a trigger on `member_profiles`. It replaces four functions of 0214,
so they know messages: a later migration that replaces `item_facts`, `can_see`, `could_open` or `is_party` starts from these.

- **Messages start switched off.** The row `message` of `surface_switches` is separate from `post` and `comment`. Reading, leaving and
  deleting need no switch.
- **A profile that closes leaves its chats**, in the same transaction, and joining again brings none back. Unlike a post, what it wrote
  stays for the other person. Its owner can delete each message before or after.
- **Nobody reads chats for an operator.** A moderator opens one message, and only once somebody reported it.
- **The undo stops once a chat exists**, also one that both people left, or a report of a message, with
  `CONVERSATIONS_DOWN_REQUIRES_NO_ROWS`. From then on, repair forward.

### Opening the Inbox

The Inbox and its place in the menu come with the code. Until the switch is on, a message is refused with a reason in words.

1. The database is at 0216 or later, and the code that runs has `/pilot/inbox` and `/pilot/safety/desk`.
2. On a local stack a message was sent, reported and hidden, for this commit.
3. Somebody is a moderator and looks at the desk. 0204 above says how to make one.
4. As `postgres`:
   `update public.surface_switches set is_on = true, changed_at = clock_timestamp() where kind = 'message' and exists (select 1 from public.moderator_grants g where g.revoked_at is null and member_internal.moderator_refusal(g.actor_id) is null);`
   It must say `UPDATE 1`. `UPDATE 0` means that nobody can work at the desk.

To stop new messages at once: `update public.surface_switches set is_on = false, changed_at = clock_timestamp() where kind = 'message';`
Chats stay readable, and deleting, leaving, reporting and blocking go on.

Two things are not there yet, so promise neither:

- **Sharing a wine in a message.** `send_message` takes a wine, and the form sends none.
- **Reporting from the inbox after a block.** Somebody can write, and block the other before that person opens the chat. The chat is
  gone then. `read_received_messages` still lists the message for 30 days, but no screen shows that list. A chat that was open on
  the page stays there to be reported.

### Opening the Feed: posts first, then comments

The Feed's pages and its place in the menu (Home) come with the code. Writing stays off until the owner of the database switches it
on, once per environment. No migration does this.

1. The database is at 0242 or later, and the code that runs has `/pilot/feed` and `/pilot/safety/desk`.
2. `e2e/pilot-feed.test.ts` passed for this commit on a local stack. There a post and a comment are each
   reported and hidden, and the photo is asked for again after hiding, blocking and deleting.
3. On a local stack a moderator opened a suspended person's other posts from the case, reported one and hid it, for this commit.
   Nothing by a producer's page was in that list. Two things can be missing. When one of the two blocked the other, the list is
   empty, and another moderator has to look. And posts for followers only are in it only for a moderator who follows that person.
4. Somebody is a moderator and looks at the desk. 0204 above says how to make one. They know these two:
   - **A suspension takes nothing down.** The person can't post or send any more, and what they posted stays, with its photos, and so
     does a photo that they put on a club. Hide each item that has to go.
   - **A block takes no photo off a club.** Somebody who blocked the organiser who added it still sees it, as a visitor does. No page
     says who added it, and a photo that went at that moment would.
5. Posts, as `postgres`:
   `update public.surface_switches set is_on = true, changed_at = clock_timestamp() where kind = 'post' and exists (select 1 from public.moderator_grants g where g.revoked_at is null and member_internal.moderator_refusal(g.actor_id) is null);`
   It must say `UPDATE 1`. `UPDATE 0` means that nobody can work at the desk: no moderator, or only one who closed their
   profile, is suspended or has no age answer.
6. Comments later, by a second statement. First a moderator did step 3 with a suspended person's comments, for this commit:
   opened the list of them from the case (`read_person_comments`), reported one and hid it. Then the same `update` with
   `kind = 'comment'`. It must say `UPDATE 1` too.

To stop new posts and comments at once: `update public.surface_switches set is_on = false, changed_at = clock_timestamp() where kind in ('post', 'comment');`
What was written stays readable. Deleting, sharing a post with fewer people, reporting and blocking go on. Until step 5 the page
opens, and a post is refused with a reason in words.

### Migration 0215 on a database in use

0215 adds five generated columns to `wine_pages`, three internal tables (every word once, each word
with one letter left out, and the words of every page) and two reading
functions, and the gate before a label photo is read.

- **It rewrites `wine_pages` and locks it while it runs**, and then makes the words of every page. Reading and adding wines wait for
  that long. Adding fifty thousand pages with their words took about half a minute on a laptop.
- **A search stops after four seconds** and the page says that it could not load. On fifty thousand pages the slowest search we tried took
  about 0.4 seconds on a laptop, and half a second with fifty thousand more pages whose words all begin or end the same.
- **Known limit: one search may use all of its four seconds.** Many starts of one word (`aa`, `aaa` and so on), typed where tens of
  thousands of pages were made with words that all begin that way, are not bounded otherwise. The time limit then stops the search. How
  many pages one person can add in an hour is limited.
- **Finding needs no switch.** It shows what `wine_page` let people add. Adding stays off until that switch is on.
- **It switches no label reader on.** There is none: `/api/pilot/label` refuses a photo with `LABEL_READER_OFF` before it reads it.
  Nobody may call `start_label_reading` either: the migration that comes with a reader grants it to `authenticated`.
- **The undo loses nothing that somebody wrote.** The words are made again from the pages. It stops with
  `FIND_WINES_DOWN_REQUIRES_NO_READING` while somebody started to read a label in the last hour.

### Migration 0217 on a database in use

0217 adds three empty tables for lessons, and a trigger on `member_profiles`. It replaces `item_facts`, `can_see`, `could_open` and
`is_party` of 0216, so they know lessons.

- **Writing lessons starts switched off**, by the row `lesson` of `surface_switches`. Reading, finishing and removing need no switch.
- **Only a moderator writes, and in the name of Terroir.** Any moderator can revise or remove any of these lessons. From 0243 on the team of a producer's page
  writes lessons too, in the name of the page ("Migration 0243" below).
- **A moderator who published a version of a lesson can't decide a report about it.** Two moderators are not enough by themselves: if
  one publishes a lesson and the other revises it, nobody is left to judge it. Each lesson needs a moderator who never published any
  version of it. Agree on one who doesn't write or revise lessons.
- **Removing a lesson erases the words of all its versions.** That can't be undone. Hiding it at the desk can.
- **A profile that closes loses its finished lessons**, in the same transaction. The lessons it wrote stay, because they are Terroir's.
- **The undo stops once a lesson exists**, also a removed one, or a report of one or a decision about one, with `LESSONS_DOWN_REQUIRES_NO_ROWS`. From then on,
  repair forward.

To let moderators write lessons, once per environment. The database is at 0217 or later, the code that runs has `/pilot/learn` and
`/pilot/safety/desk`, and two people are moderators, one of whom won't write or revise lessons
(0204 above says how). As `postgres`:
`update public.surface_switches set is_on = true, changed_at = clock_timestamp() where kind = 'lesson' and (select count(*) from public.moderator_grants g where g.revoked_at is null and member_internal.moderator_refusal(g.actor_id) is null) > 1;`
It must say `UPDATE 1`. `UPDATE 0` means that fewer than two moderators can work at the desk. It can't tell who will write.

To see the lessons that no moderator can judge now, which should be none:
`select l.lesson_id from public.lessons l where l.removed_at is null and not exists (select 1 from public.moderator_grants g where g.revoked_at is null and member_internal.moderator_refusal(g.actor_id) is null and not member_internal.is_party(g.actor_id, 'lesson', l.lesson_id));`
A new moderator who has written none of them puts it right.

To stop new lessons and revisions at once: `update public.surface_switches set is_on = false, changed_at = clock_timestamp() where kind = 'lesson';`
What was published stays readable, and can still be finished, reported, hidden and removed.

### Migration 0218 on a database in use

0218 adds one empty table for the wines a member watches, an index on the wines that a lesson names, and a trigger on
`member_profiles`. It replaces no function.

- **It has no switch.** A watch is private and publishes nothing. A story shows only what is already open to everyone.
- **A story holds what Terroir has today**: when the wine was added, when a member added a vintage of it, and each lesson by Terroir that names
  the wine. What is hidden, removed or replaced leaves every story at once, and comes back when it is shown again. Reviews and posts joined with 0234,
  tastings and lessons by a producer's page with 0244.
- **Only the watcher can see a watch.** It isn't in a report, and a moderator can't read it.
- **What a member adds to a wine they watch is new to them too.** Nothing in the database says to a story who added it.
- **A profile that closes loses its watches**, in the same transaction.
- **The undo stops while anybody watches a wine**, with `WINE_WATCHES_DOWN_REQUIRES_NO_ROWS`. From then on, repair forward.
  The undo also deletes the kept answers of these commands.

### Migration 0219 on a database in use

0219 adds three empty tables for listings, enquiries and offers, and triggers on `physical_bottles`, `member_blocks`,
`member_profiles` and `member_consents`. It needs 0218, and replaces `item_facts`, `can_see`, `could_open` and `is_party` as 0218 has
them, so they know listings and enquiries.

- **Listings and enquiries start switched off**, by the rows `listing` and `listing_enquiry` of `surface_switches`. The first covers
  listing a bottle, the second asking, answering and offering. Reading, ending a listing, declining and taking back need no switch.
- **A listing changes no stock.** The trigger on `physical_bottles` only marks the listing of a bottle that was opened or taken out,
  and ends its waiting offers. It refuses no stock change. A stock change of a listed bottle waits for an offer on it that is being accepted.
- **Nothing here takes a payment or ships.** The two people finish the sale outside Terroir. The bottle stays in the seller's
  collection until they take it out as sold (0227). An accepted offer opens a chat between them, in the tables of 0216. Writing in it needs the switch `message`.
- **The wording that both sides agree to is test text** (`market-terms-test-1`). The owner supplies the real one before people outside
  the team use Market. It is in `market_terms()` and in the app's `MARKET_TERMS`, and both change together.
- **The undo stops once a listing exists**, also one that ended, or a report or a decision about one, with
  `MARKET_LISTINGS_DOWN_REQUIRES_NO_ROWS`. From then on, repair forward.

To open Market, once per environment. The database is at 0242 or later (before it, the id of a comment that isn't shown told whose listing closed), the code that runs has `/pilot/market` and
`/pilot/safety/desk`, messages are switched on ("Opening the Inbox" above), and somebody is a moderator and looks at the desk. As `postgres`:
`update public.surface_switches set is_on = true, changed_at = clock_timestamp() where kind in ('listing', 'listing_enquiry') and exists (select 1 from public.moderator_grants g where g.revoked_at is null and member_internal.moderator_refusal(g.actor_id) is null);`
It must say `UPDATE 2`. `UPDATE 0` means that nobody can work at the desk.

To stop new listings, enquiries and offers at once: `update public.surface_switches set is_on = false, changed_at = clock_timestamp() where kind in ('listing', 'listing_enquiry');`
What was listed stays readable, and can still be ended, reported, hidden and blocked.

### Migration 0220 on a database in use

0220 adds seven empty tables for producer pages, an index on the producer's name of every wine page, and triggers on `member_profiles`
and `member_blocks`. It stands in front of `item_facts`, `can_see`, `could_open` and `is_party`, which
keep their text as `item_facts_but_pages` and so on and answer for every other kind. A later migration that adds a kind replaces those.

- **Adding, claiming, editing and inviting start switched off**, by the row `producer_page` of `surface_switches`. Reading, withdrawing,
  saying no, leaving and the moderators' decisions need no switch.
- **Accepting a claim hands the page to that person.** Nothing proves who somebody is: the moderator reads the statement, checks it
  outside Terroir, and writes down why. Only moderators read it later.
- **A moderator who ever claimed a page or worked on it can't decide its claims.** About a report of it, neither can whoever added it.
  Somebody else has to.
- **A page can't be deleted.** Hiding it at the desk takes it out of every list and from every reader but its team. A manager can still change its words, but nobody
  can claim it, be invited or join.
- **The undo stops once a page exists**, or a report or a decision about one, with `PRODUCER_PAGES_DOWN_REQUIRES_NO_ROWS`. From then on,
  repair forward.

To open producer pages, once per environment. The database is at 0220 or later, the code that runs has `/pilot/producers` and
`/pilot/safety/desk`, and two people are moderators (0204 above says how). As `postgres`:
`update public.surface_switches set is_on = true, changed_at = clock_timestamp() where kind = 'producer_page' and (select count(*) from public.moderator_grants g where g.revoked_at is null and member_internal.moderator_refusal(g.actor_id) is null) > 1;`
It must say `UPDATE 1`. `UPDATE 0` means that fewer than two moderators can work at the desk.

To stop new pages, claims and edits at once: `update public.surface_switches set is_on = false, changed_at = clock_timestamp() where kind = 'producer_page';`
What is there stays readable, and can still be reported and hidden.

### Migration 0221 on a database in use

0221 adds one function, `pilot_import_cellar`, and changes no table and no row. It runs as the caller, so it can do only what
the owner already can: list wines and receive bottles.

- **The database goes first.** The code that runs before it doesn't call the function.
- **An import isn't one undo.** Each row with bottles is a delivery of its own and is taken back like any other. Try a new file on a
  restaurant without stock.
- **The same file never counts twice at one venue.** A file that was edited and saved again is another file: its bottles are added on top.
- **The undo is always possible.** What was imported stays.

### Migration 0222 on a database in use

0222 adds three empty tables, for reviews of a wine, their earlier versions and the prices that members saw, and one trigger on
`member_profiles`. It replaces `item_facts_but_pages`, `can_see_but_pages`, `could_open_but_pages` and `is_party_but_pages` (0220), which
learn the kinds `wine_review` and `wine_price`. A later migration that adds a kind replaces those again, from the text in 0222.

- **The database goes first.** Until it is there, the code answers "not ready" and the wine page shows no reviews.
- **Writing starts switched off**, by the rows `wine_review` and `wine_price` of `surface_switches`. Reading and deleting one's own need no switch.
- **An average shows from five people.** Reviews by whoever works or worked for the producer are labelled and never count.
- **A price names nobody to readers.** A moderator who gets a report sees who added it.
- **The undo stops once a review or a price was ever written**, also a deleted one, or a report or a decision about one, with
  `WINE_REVIEWS_DOWN_REQUIRES_NO_ROWS`. From then on, repair forward.

To open reviews and prices, once per environment. The database is at 0222 or later, the code that runs shows them on `/pilot/wines` and
has `/pilot/safety/desk`, and two people are moderators (0204 above says how). As `postgres`:
`update public.surface_switches set is_on = true, changed_at = clock_timestamp() where kind in ('wine_review', 'wine_price') and (select count(*) from public.moderator_grants g where g.revoked_at is null and member_internal.moderator_refusal(g.actor_id) is null) > 1;`
It must say `UPDATE 2`. `UPDATE 0` means that fewer than two moderators can work at the desk.

To stop new reviews and prices at once: `update public.surface_switches set is_on = false, changed_at = clock_timestamp() where kind in ('wine_review', 'wine_price');`
What is there stays readable, and can still be deleted, reported and hidden.

### Migration 0223 on a database in use

0223 lets people find the wines of the X-Wines catalog and add a page from one. It keeps a tidied copy of each entry beside the catalog.

- **The database goes first.** The code that runs before it asks for pages only, or refuses an entry, and works on.
- **It reads the whole catalog once**, about two minutes for 100,000 wines, and holds `xwines_catalog` and `wine_pages` while it does.
  On an empty catalog it takes no time, and the copy is made while the catalog is loaded with `scripts/seed-xwines.ts`.
- **A new load of the catalog** changes the facts of pages that came from it, never their names or vintages. Rows that say the same cost nothing.
- **A list that was open during the change** may ask to start again: its place in the list has a new form.
- **The undo stops once a page came from an entry**, with `XWINES_SEARCH_DOWN_REQUIRES_NO_ROWS`. From then on, repair forward.

### Migration 0224 on a database in use

0224 adds one function that reads an X-Wines entry, `public_wine_entry`, and changes no table and no row. The database goes first.
Until it is there, the code answers "not ready" for an entry. The undo is always possible.

### Migration 0225 on a database in use

0225 changes how four access checks are written: `pilot_stock_scope_visible`, `scope_visible`, `scope_capability` and
`current_actor_id`. A page of bottles, receipts or places asks them once for each row, and a connection now keeps their plan. They answer
as before, but for one case: a signed-in id that is no uuid can get "no" where it always got an error. It locks no table and changes no
row, so it can go in while people work.

- **It borrows a role.** `scope_authorizer` owns three of the functions. The migration grants that role to the account that runs it and takes
  it back in the same transaction, as 0164 did. It stops with `SCOPE_CHECK_PLANS_ROLE_ALREADY_BORROWED` when the account has such a grant
  of its own already: find out who gave it first.
- **Take it back at a quiet time.** The down file puts the older functions back. It waits for every transaction that has read
  `actors`, such as a backup. Meanwhile nearly every request waits behind it, and one that waits for more than 8 seconds fails. So run
  `set lock_timeout = '5s';` first, and try again later when the file stops with `55P03`. A read that starts in that moment can also stop
  once with a syntax error: ask again. Reading gets slower and nothing else changes.

### Migration 0226 on a database in use

0226 adds one function that reads one's own bottles of a wine, `read_my_bottles_of_wine`, and changes no table and no row. It locks
nothing, and its undo never stops. Code that asks for it goes live after the database.

### Migration 0227 on a database in use

0227 lets a person take a sealed bottle out of their own collection, and put it back. It adds one function for signed-in people and
one kind of stock operation. No stored row changes. Four check constraints on the stock tables are made again with the new words, and
the database reads those tables once while it does so. Nobody can record stock in that moment, so apply it at a quiet time.

- **A bottle that is out is retired, as after a count.** It leaves every list and number of the collection, its slot is emptied, and its
  listing says that the bottle is gone. Its history stays, and shows the leaving with its reason.
- **Putting it back can be refused for good.** A later count of the same delivery in that place settles the number, and so does one
  elsewhere that found more of it than recorded. Then the person records the bottle again as a new one.
- **It can't be taken back once it was used.** The down file stops with `PERSONAL_BOTTLE_OUT_DOWN_REQUIRES_NO_ROWS` when anybody took
  a bottle out, because the older schema can't hold those entries and the log is never deleted. Go forward with a new migration.
- **Take 0227 back before 0197, 0193, 0178, 0176 or 0175.** It relies on all five, and the database does not stop them being taken
  back first.

### Migration 0228 on a database in use

0228 lets a person correct the year of a wine in their own collection. It adds one table, one view, two functions for signed-in people and
one kind of stock operation. No stored row changes. It makes the list of operation kinds again, and the database reads
`stock_operations` once while it does so. It also replaces the views `pilot_stock_bottles`, `stock_cellar` and `pilot_receipt_history`
with the same columns, and it points a new key at `actors`. In that moment nobody can record or read stock. Somebody who
joins or sets up a restaurant waits too, and so does a change to an account. Apply it at a quiet time.

- **A restaurant sees no difference.** For a row with a venue the views ask nothing new.
- **What a person typed first is kept.** The year that stands is on the wine's release and in the newest correction. An app that reads
  `collection_identity_assertions` for the year shows the old one: it has to read `collection_wines`. That view shows the corrected year
  to the owner alone, so a job without a signed-in person reads the release.
- **Never change the release of a wine in a personal collection by hand.** Its owner could then no longer correct the year: each try fails
  with `COLLECTION_YEAR_BINDING` until the release has its year back.
- **A listing follows a corrected year from 0233 on.** Before that it keeps the year that it was saved with, so don't offer the command in the app.
- **It can't be taken back once it was used.** The down file stops with `PERSONAL_WINE_YEAR_DOWN_REQUIRES_NO_ROWS` when anybody
  corrected a year, because the older schema can't hold those entries and the log is never deleted. Go forward with a new migration.
- **Its down file may stop with `55P03`.** It waits for `stock_operations` only. When somebody is at work in another table it needs, it
  stops there and has changed nothing: run it again.
- **Take 0228 back before 0227, and before 0197, 0193, 0178, 0176 or 0175.** It relies on all of them, and the database does not
  stop them being taken back first.

### Migration 0229 on a database in use

0229 adds the notices of the Inbox: two empty tables, a trigger on `member_profiles` and one on `member_blocks`. It replaces the functions
behind a follow and a comment, which give notices from then on, and the counts of the Inbox. Nothing that was done before gives one.

- **It waits for people who join, change or close a profile, or block somebody**, and they wait for it, for the moment in which the triggers
  go in.
- **Nobody can switch notices off.** What they are about has its own switch: while comments are off, there are no notices of comments.
- **A notice shows only what its reader may see at that moment.** A list that got shorter is no fault: something was deleted or hidden,
  somebody was blocked or muted, or a person withdrew their consent. The row is still there, and it comes back when that ends. Only the
  notices of a follow don't come back after a block, because the block ended the follow.
- **Known limit: one read asks about 200 notices at most.** When 200 new ones on top can't be shown, a page is empty and still leads on, and
  the number of new ones leaves out those below. A deleted comment doesn't count for the 200, and somebody who was blocked counts once.
- **The number of new ones takes longer the more there are**, up to about 0.2 seconds for a hundred or more.
- **A profile that closes takes its notices along.** What it did stays in the other people's rows, and no list shows it.
- **A later trigger on these two tables** must have a name that sorts before `member_profiles_zz_notices_trg` and
  `member_blocks_zz_notices_trg`, and must not give or forget a notice. A migration that needs that adds it to `end_notices`, which then
  locks the notices of everybody concerned at once. Two triggers that each took such a lock would stop two people who close their
  profiles at the same moment. The suite of 0229 checks both rules.
- **The undo stops once anybody has a notice or has marked theirs as seen**, with `NOTICES_DOWN_REQUIRES_NO_ROWS`. From then on, repair forward.

### Migration 0230 on a database in use

0230 adds one function that reads one's own bottles that are gone, `read_my_gone_bottles`, and changes no table and no row. It locks
nothing, and its undo never stops. Code that asks for it goes live after the database.

### Migration 0231 on a database in use

0231 adds wines to posts, the list of the posts that name a wine, and what a visitor reads. It adds one empty table and replaces functions of the
feed, and the one that copies an item for a report. No stored row changes, and no old post gets a wine. It locks `posts`, `wine_pages` and
`wine_page_editions` for the moment in which the keys go in, so a post or a new wine page waits that long.

- **Anybody on the internet can read a post for everyone from then on**, with its photos and comments, once the app asks for it. The three
  functions for that, `public_feed`, `public_post` and `public_comments`, are for the app server alone, and they don't check an age: the app does
  that first. Never grant them to `anon` or `authenticated`.
- **Hiding a wine page takes its name off every post**, also for the writer, and empties its list. The posts stay, and all comes back with the page.
- **A mute works for members only.** A visitor has none, and nobody can be hidden from somebody who reads without signing in.
- **A post with wines can't be written while a page is hidden or unknown**: `FEED_WINE_NOT_FOUND`, and nothing is saved.
- **The undo stops once a post names a wine**, with `POST_WINES_DOWN_REQUIRES_NO_ROWS`, because the older feed can't show it. A post that is deleted
  takes its wines along.

### Migration 0232 on a database in use

0232 lets the team of a producer's page write posts as the page. It adds two columns to `posts` and one to `producer_history`, all empty, and replaces
functions of the feed, of reports and of the producer pages. No stored row changes. It locks `posts`, `producer_pages`, `producer_claims` and
`producer_history` for the moment in which the columns go in, and reads `posts` and `producer_history` once for their new checks.

- **Readers never learn who wrote for a page**, and the team learns it from its history alone. `posts.author_member_id` holds it, so never give out
  that column, a count by it, or a list that goes by it. A moderator who opens a report sees the name, and can warn or suspend that person.
- **Somebody whom the writer blocked sees the page's posts**, comments below them and can report them. That is meant: a gap would tell them who wrote it.
- **Hiding a page hides its posts** from everybody but its team. Ending a team over a false claim hides what that team wrote for good, also once another
  team runs the page. A team that just ends leaves its posts, and nobody can delete them then: a moderator hides one that has to go.
- **Somebody who closes their profile leaves the page's posts.** They belong to the page.
- **Switch `producer_page` and `post` off in a statement each.** Writing for a page holds both, so one statement for the two can end in a deadlock
  while people write, and then it turned nothing off.
- **The undo stops once there is such a post**, also a deleted one, or a row about one in a team's history, with `PRODUCER_POSTS_DOWN_REQUIRES_NO_ROWS`.

### Migration 0233 on a database in use

0233 gives Market its notices and lets a listing follow a corrected year. It adds a column to `listing_offers`, a small table and a trigger on
`collection_year_corrections`, and replaces functions of 0219. No stored row changes. It locks `listing_offers` for a moment and reads it once.

- **Notices begin with this migration.** What happened in Market before gives none. A notice is written when the command commits, never earlier.
- **`member_internal.coming_notices` is empty whenever nobody is in the middle of a command.** Market puts its notices there, and the commit gives and
  removes them. A row that stays there was written by hand, or while triggers were off. The next commit gives it: delete it first if it isn't right.
- **A listing that hasn't ended follows a corrected year at once**, and the offers that wait are closed. A correction from before this migration
  doesn't reach a listing that was there already: its seller saves it once. An accepted offer stands, and both sides read that the wine changed.
- **Two limits, both far off.** A correction takes about 2 milliseconds for each listing of that wine, and the commit a third of a millisecond for
  each notice, or five times that while the table of notices is still small. A call of the app is stopped after 8 seconds: some 4,000 listings of
  one wine by one person, with 20 offers waiting on each. And the commit holds one lock for each person it tells. With some 12,000 people waiting
  on one bottle there is no room for more, and taking that bottle out is refused.
- **The undo stops once an accepted offer was marked so**, with `MARKET_FOLLOW_UPS_DOWN_REQUIRES_NO_ROWS`. The notices that Market gave stay in the Inbox.
  A command of Market that is running while the undo goes in can fail once. It saves nothing, and works when it is sent again.
- **Take 0233 back before 0229 or 0228.** It relies on both, and the database does not stop them being taken back first.

### Migration 0234 on a database in use

0234 puts reviews and posts into the story of a wine. It adds two indexes and two inner functions and replaces two functions of 0218. No stored row
changes. Nobody can save a review or a post while the indexes are built: 0.15 seconds for 200,000 of each here.

- **People see what is there already.** Whoever watches a wine finds each review and post since their last look as new, also from before this migration.
- **One limit, far off.** The list of watched wines takes about a millisecond for each new entry that it counts, and it counts at most a hundred for a
  wine. A call of the app is stopped after 8 seconds: some 7,000 new entries in one person's list. Each wine's own page still opens then, and
  marking it as read there takes its entries out of the count. Reviews of a wine whose pages were merged take longer. 0238 and 0244 moved this limit
  much further off ("Migration 0244" below).
- **The undo loses nothing and refuses nothing.** Reviews and posts stay where they were written and are gone from the stories. It waits for
  `wine_reviews` only. When somebody is saving or reading posts at that moment, it stops with `55P03` and has changed nothing: run it again.

### Migration 0235 on a database in use

0235 adds clubs: four empty tables, a trigger on `member_blocks` and one on `member_profiles`, and three functions for the app. It replaces four
functions of 0220 and 0232, two of 0229 and one of 0203. No stored row changes. It holds `member_blocks` and `member_profiles` for a moment.

- **Clubs start switched off**: the row `club` in `surface_switches`. While it is off nobody starts, joins or changes one. Leaving, closing and
  putting somebody out still work.
- **`public_clubs` is for the app server alone**, and it doesn't check an age: the app does that first. Never grant it to `anon` or `authenticated`.
- **Nobody may learn why they can't get in.** A removal and a block with an organiser read the same, so never give out `club_removals`, `club_endings`
  or a count of them. An organiser isn't told either that an invite does nothing because of somebody else's block.
- **A moderator who is or was in the club in the last 30 days can't judge a report about it.** A club that is hidden stays with those who are in it, and
  they can only leave, say no or close it.
- **A club is never deleted.** One that is closed is read by those who were in it then, and by nobody else. To take its words away, hide it.
- **A club with very many people waiting closes slowly.** Each request and invite ends on its own. 5,000 took 2 to 4 seconds on a small machine, and so did
  turning such a club private. Where a statement may take 8 seconds, about 10,000 is the most: put people out or let them in first. Every page of a club
  with 6,000 people in it, or of 50,000 clubs, took less than 0.2 seconds.
- **Many clubs or many people can't fill the server's table of locks.** It has room for a few thousand, and a person can be in more clubs than that. So a
  club is locked by its row, and more than 500 people who are told at once take one lock: other notices wait for that moment.
- **The undo stops once there was a club**, also a closed one, with `CLUBS_DOWN_REQUIRES_NO_ROWS`.

### Migration 0236 on a database in use

0236 adds the tastings of a club: four empty tables, a trigger on `member_blocks` and one on `member_profiles`, and three functions for the app. It replaces six
functions of 0235 and `give_notices` of 0233. No stored row changes. It holds `member_blocks` and `member_profiles` for a moment.

- **Tastings and their notes start switched off**: the rows `club_event` and `event_note` in `surface_switches`. While the first is off nobody plans one, changes one or
  says yes. While the second is off nobody writes a note. Saying no, keeping somebody out, cancelling and deleting a note still work.
- **`public_club_events` is for the app server alone**, and it doesn't check an age: the app does that first. Never grant it to `anon` or `authenticated`.
- **The address is for organisers and for who is going.** Only the table `club_events` holds it. Never copy it into a notice, a report or a log.
- **A covered wine is told to the organisers alone.** `event_wines.shown_at` is null for it. A query for support that lists wines has to leave those out.
- **A moment that was stored doesn't move.** When a country changes its clocks by a new law, the server's time zones change with an update of the database, and
  the tastings planned before keep the old moment. To find them: `select event_id from public.club_events e where e.starts_at > now() and e.starts_local <> e.starts_at at time zone e.time_zone`.
  An organiser saves such a tasting once more, also with the same words. That moves it, and tells everybody who is going or waits.
- **A club that closes tells everybody in each of its coming tastings**, and nobody else's notice is written until that is done. 60,000 notices took 5.5 seconds here,
  and a statement may take 8. If a club has more than that (people going and waiting, added up over its coming tastings), its organisers first cancel some of them.
- **The undo stops once a tasting was planned**, also a cancelled one, with `CLUB_EVENTS_DOWN_REQUIRES_NO_ROWS`.

### Migration 0237 on a database in use

0237 lets a person write down what they know of a bottle's past. It adds one empty table and one function for signed-in people, and replaces two functions that read a
bottle's history. No stored row changes. It points new keys at `physical_bottles` and `actors`, and holds both for a moment: nobody can record stock then, join or change an account.

- **A claim is the owner's word and never evidence.** It has no part in stock, and nobody else sees one before 0245, where a seller can show it with a listing. Show it as their word wherever it is read.
- **Nothing in `bottle_claims` is ever changed or deleted**, also when the profile closes. A row can hold words about other people, such as who gave the bottle. So
  treat the table as private, and never copy it into a log or an export for somebody else.
- **The undo stops once anybody said something**, with `BOTTLE_CLAIMS_DOWN_REQUIRES_NO_ROWS`. Its down file may stop with `55P03`: it has changed nothing then, run it again.
- **Take 0237 back before 0228, 0227 or 0212.** It replaces what they made. The down files of 0228 and 0227 stop with `cannot change
  return type of existing function`. Nothing stops the one of 0212: it drops both functions, and then a
  claim can be written and not read.

### Migration 0238 on a database in use

0238 changes how 22 small functions of `member_internal` are written: those that `can_see` asks to know whether a person may see a post, a chat, a review, a listing
or a club. A list asks them for each row, and a connection now keeps their plans, as since 0225 for the checks of the cellar. They answer as before. It locks no
table and changes no row, so it can go in while people work.

- **A later migration that changes one of these functions starts from the text in 0238**, and leaves it in PL/pgSQL. In SQL again it would still be right, and slow.
- **Take it back at a quiet time.** The down file puts the older functions back. It waits for every read of a member that runs. Meanwhile nearly every request
  waits behind it, and one that waits for more than 8 seconds fails. So run `set lock_timeout = '5s';` first, and try again later when the file stops with `55P03`. A
  read that starts in that moment can also stop once with a syntax error: ask again. Reading gets slower and nothing else changes.

### Migration 0239 on a database in use

0239 lets a member say that two pages are one wine, and a moderator join them or check a page. It adds three empty tables, four functions for signed-in people and one
column of `wine_pages`, which is false on every page. It holds `wine_pages` and `member_profiles` for a moment while it does that.

- **Nothing takes a merge back.** Every post, review, listing, link and note about the page that went is from then on about the page that stays. A wrong merge needs a
  migration that says what belongs to which wine. `wine_merge_decisions` keeps who decided what and when.
- **No row of another lane moves.** They keep the id they have, and `wine_now`, `wine_ids` and `wine_edition_ids` find them. So never delete a page or a vintage that was
  merged, and never read `wine_id` or `edition_id` of a table without one of those.
- **Something that must follow the page that stays belongs in `merge_wine_pages`.** A later migration replaces that function and adds it there.
- **A newer X-Wines catalog doesn't change a page that was checked.** Its facts are what the moderator saw. The other pages follow the catalog as before.
- **Load a newer catalog when no moderator works.** A merge and a load can wait for each other when both reach two pages that are one already. Postgres then stops one
  of them with `40P01`, and nothing of it is done: do that one again.
- **The names of the page that went find nothing yet**, and a member who types them adds a second page again. `merged_names` in the consumer plan is to change that.
- **The undo stops once anybody suggested or checked something**, with `WINE_MERGES_DOWN_REQUIRES_NO_ROWS`. Its down file may stop with `55P03`: it has changed nothing then, run it again.

### Migration 0240 on a database in use

0240 adds three functions that read: one's own posts, comments and followed wines, one's own reviews and prices, and every line of one's own bottles. It changes no
table and no row, locks nothing, and its undo never stops. Code that asks for them goes live after the database.

- **One bottle whose stored history has a gap stops the whole file of bottles**, with `BOTTLE_HISTORY_INCOMPLETE`, as it stops the page of that bottle. Mend that history; the file never leaves
  it out in silence.
- **A file of bottles that was begun before one of the person's collections closed can stop** with `BOTTLES_REQUEST_INVALID`. Begun again, it has the bottles of the others.

### Migration 0241 on a database in use

0241 changes what readers can notice of a suspension that was decided on something without its writer's name: a post by a producer's page, a price, or anything by
a "Former member". It changes no table and no row, locks nothing, and its undo never stops. Nothing in the app has to change with it.

- **Listings of somebody who is suspended over such an item alone are open again at once.** Buyers can ask and offer there, and until the suspension ends the seller
  can only decline an offer or end the listing. A suspension over something with their name on it pauses them as before.
- **A report about a price reads `acted`** where it read `reversed`, when the suspension over it was lifted early. So does one about somebody who had left before
  the lift.
- **The undo turns both back at once.**

### Migration 0242 on a database in use

0242 adds the lists that moderation needs before posts and comments are switched on ("Opening the Feed" above). It changes no table and adds one row, the
allowance `moderate`. It locks nothing.

- **Everybody can open one person's posts as a list**, visitors too. It shows what they could open one by one. Posts by a producer's page are left out for
  everybody, and nothing says so.
- **Only a moderator can open one person's comments as a list.** Somebody with very many comments below posts that the moderator can't open takes longest: 18,000 of
  them, below 5,000 such posts, took 1.5 seconds on a test machine.
- **A moderator's reports count under `moderate`, 120 an hour.** The other twenty are for members, and for them nothing changes.
- **The id of a comment that isn't shown changes once.** A page that somebody had open still finds its place with the real one.
- **Before the undo, switch `comment`, `listing` and `listing_enquiry` off.** After it, comments that aren't shown give their real id again. The undo may stop with
  55P03 while somebody writes. Nothing has changed then, and it can be run again. Nothing that somebody wrote is lost. Somebody who was paging through comments just then may have to open the post again.

### Migration 0243 on a database in use

0243 lets the team of a producer's page write lessons as the page. It adds two columns to `lessons`, both empty, and three acts to `producer_history`. No stored
row changes. It locks `lessons`, `producer_pages`, `producer_claims` and `producer_history` for a moment, and reads `lessons` and `producer_history` once for their new checks.

- **Lessons for a page start at once where `lesson` and `producer_page` are both on.** To publish or revise one needs both. Either one off stops it, and `lesson`
  stops Terroir's own too. Removing a lesson needs neither.
- **Readers never learn who wrote for a page**, and the team learns it from its history alone. These columns hold it: `lesson_versions.published_by`,
  `lessons.removed_by`, `producer_history.by_member`, `author_member_id` and `author_actor_id` of `content_reports`, and `member_internal.requests.actor_id`. Never give one out, a count by it, or a list that
  goes by it. A moderator who opens a report doesn't see the name either, and can hide the lesson or dismiss the report.
- **These lessons aren't in a wine's story before 0244**, and somebody who watches the wine isn't told of them.
- **Nobody who is or was with the page can judge a report about its lessons**, a moderator included. The query of 0217 above finds these lessons too.
- **Hiding a page hides its lessons**, from its own team as well. The team still finds their titles in the list of what it wrote, and can remove them. Ending a team over a false claim hides what that team wrote for good.
  A team that just ends leaves its lessons, and nobody can change or remove them then: a moderator hides one that has to go.
- **Switch `producer_page` and `lesson` off in a statement each.** Writing for a page holds both, so one statement for the two can end in a deadlock while people
  write, and then it turned nothing off.
- **The undo stops once there is such a lesson**, also a removed one, or a row about one in a team's history, with `PRODUCER_LESSONS_DOWN_REQUIRES_NO_ROWS`. From
  then on, repair forward.

### Migration 0244 on a database in use

0244 puts tastings and lessons by a producer's page into the story of a wine, and makes the list of watched wines faster. It adds and changes no table, no index
and no row, and it locks none. Three inner functions go and others take their place, so somebody who reads a story in that very moment may see an error once.

- **People see what is there already.** Whoever watches a wine finds each tasting and each page's lesson since their last look as new, also from before this migration.
- **A tasting is in the story for those who find it among the tastings of the wine**, and for nobody else. One for the club alone is there for its members. A
  wine that is still covered is in nobody's story, for the organisers neither, until it is shown. A tasting that is cancelled leaves every story.
- **What a wine's page says of itself is now what its own page says.** A page from the catalog is no longer "Added by a member", and its vintages from the catalog have no entry of
  their own. So some stories get shorter, and that of one such vintage can be empty. After two pages were merged, the page and each year stand under the earliest day.
- **The list of watched wines asks who may read once for each writer, page and club.** With 20,000 new entries by 2,000 people in 200 wines, the most that it counts, it took
  1.7 seconds here instead of 3.9. By 20,000 different people it took about 4, and up to 7.5 in a second test that went through the app. That is close to the 8 seconds after
  which a call is stopped. With 20,000 new reviews of wines whose pages were merged it took 2 seconds instead of 16. Only somebody who reviewed both pages still costs a
  question for each review, and some 10,000 of those in one list would reach the 8 seconds. What a moderator hides leaves the list at once, as before.
- **The undo loses nothing and refuses nothing.** Tastings and lessons stay where they were written and are gone from the stories.

### Migration 0245 on a database in use

0245 lets a seller show lines of a bottle's history with its listing. It adds one empty table and replaces four functions. No stored row changes. It points a new key at
`listings`, and holds that table for a moment, 0.01 seconds with 50,000 listings here. Nobody can list a bottle then, or change or end a listing. Opening or taking out a listed bottle, correcting
its year and closing a profile wait too. Reading, asking and offering go on.

- **A listing holds a copy, and only what its seller ticked.** What the seller corrects or takes back afterwards changes no listing until they save it again. So after a
  complaint about such a line look at `listing_history`, and not at the history of the bottle.
- **The copy leaves out what stays private**: places and racks, costs, notes, amounts, hours, and older words. `listing_history.entry_id` is for the seller alone. Bottles that were
  added together share one, so never give it out: it would show which listings belong together.
- **A claim is the seller's word and no evidence**, on a listing too. Terroir vouches only for the lines without a `confidence`, and of those only for the day it wrote them down.
- **The lines go where the note goes**: into a report, out of sight when the listing ends, and away for good when the seller's profile closes. Hiding a listing hides them.
- **In the text of a report each line of a listing has a name in front now**: the wine, the price, the note, and of the history who says it. A line that starts with `> ` goes on with the
  seller's own words, whatever it claims to be. A copy made before 0245 has neither, so a listing that did not change can show as two versions.
- **The undo stops once a listing shows a line**, also one that ended, with `LISTING_HISTORY_DOWN_REQUIRES_NO_ROWS`. From then on, repair forward. Its down file may stop with `55P03`:
  it has changed nothing then, run it again. A command of Market, a page of a listing or a report that waits while the undo goes in can fail once. It saves nothing, and works when it
  is sent again.
- **Take 0245 back before 0237, 0233 or 0231.** Nothing stops those from going first. Without 0237 a save that names a line fails. Without 0233 it is refused, and a save that
  names none leaves the old lines on show. Without 0231 a report no longer copies the lines, and the undo of 0245 stops because `post_items` is gone.

### Migration 0246 on a database in use

0246 lets a person write to a producer's page, and the page's team answer. It adds two empty tables, a second kind of `conversations`, two reads and thirteen functions in a new
form. No stored row changes. Two keys on `messages` take the place of one, and that holds `messages`, `conversations` and the tables they point at, such as the profiles. With
500,000 messages here it was 0.1 seconds. Nobody can read or write a message then, join, close a profile, or change a page or its team. The file waits for the first table alone. If
another one is busy, it stops with `55P03` and has changed nothing: run it again at a quiet moment.

- **It is on as soon as `message` and `producer_page` both are.** Either of them off stops every such chat, and one is enough. Reading goes on. To turn off both, use a statement each:
  writing in such a chat holds both, so one statement for the two can end in a deadlock while people write, and then it turned nothing off.
- **The person never learns who answered**, and a case must not tell them. An answer names the page to its reader. `page_chats` and the writer of a message say who it was: that is
  for the team and for moderators. Nobody else sees a suspension over an answer. Who wrote it finds it on their own safety page, like any other.
- **A chat belongs to the team that it was begun with** (`page_chats.team_id`, the claim). A later team doesn't find it, and a claim that is taken away takes the answers from
  the person for good. Hiding the page does that only until it is back.
- **`closed_apart` keeps who stood in a block with somebody who closed their profile, and who had muted them**, for those who had written to a page. Nothing reads it but these chats. Never
  show it, and never fill or clean it by hand: it would tell whose a closed profile was.
- **A photo on a producer's page, its posts or its answers has no other use now.** Where one person had put the same photo on a page and on something of their own, both stay, and a
  new place for either is refused with `MEDIA_NOT_FOUND`. This lists them, and is empty while no function puts a photo on a page:
  `select media_id from member_media_uses group by media_id having count(*)>1 and bool_or(member_internal.written_as_page(kind,item_id));`
- **Long lists.** With 20,000 chats of one page the list took 0.06 seconds here, the numbers of the inbox 0.13 and what was received 1.7. For somebody who had muted all of
  those 20,000 people the list took 4.4 and the numbers 4.8, and with a block on each of them what was received took 5.3. A call is stopped after 8.
- **The undo stops once there is such a chat**, with `PAGE_CHATS_DOWN_REQUIRES_NO_ROWS`. From then on, repair forward. Its down file may stop with `55P03`: it has changed nothing then,
  run it again. A command of the inbox that waits while the undo goes in can fail once. It saves nothing, and works when it is sent again.
- **Take 0246 back before any older migration from 0205 on.** Nothing stops most of those from going first, and some put back a function that knows nothing of these chats. Without 0239
  or 0236, for one, a moderator who wrote to a page could read in a case who answered.

### Migration 0247 on a database in use

0247 gives each club a room in the Inbox. It adds two tables, a third kind of `conversations`, one read and twelve functions in a new form, and makes a room for every club there is.
The file holds `conversations`, `clubs`, the profiles and `closed_apart` while it runs. Nobody can start a chat or a club, join or close a profile then. With 3,000 clubs here it took
0.1 seconds. It waits for the first table alone. If another one is busy, it stops with `55P03` and has changed nothing: run it again at a quiet moment.

- **It is on as soon as `message` is.** There is no switch of its own. Turning `message` off stops writing in every room, and reading goes on. Hiding a club takes its room away until the
  club is back. A closed club keeps its room, and nobody writes in it.
- **Nobody is listed in a room.** Who finds it is asked of the club each time. `room_marks` only says how far somebody has read. Deleting a mark makes everything new for that person again, and
  nothing else.
- **Nobody is told what is left out**: not that there is a block or a mute, and not how many messages it takes away. Keep to that in a case and in support.
- **`closed_apart` has more rows from now on**: also for whoever wrote in a room, with who stood in a block with them and who had muted them when they closed their profile. Never show it, and
  never fill or clean it by hand.
- **The time of a message in a room is never earlier than the newest one there**, nor than the last time somebody came into the club. If the clock of the server was ahead for a while, new
  messages and places carry on from that time. Correcting times by hand would change who can read and report what.
- **Somebody who was put out can report what they could read for 30 days.** `club_endings` says so. Its rows go when they are older than that, as before.
- **Long lists.** Somebody in 3,000 clubs waited 1.1 seconds here for the list and 0.9 for the numbers of the inbox. Where somebody had muted the writer of the newest 190,000 messages of a room,
  a page of it took 1.2. What somebody received took 2.2 at most. A call is stopped after 8.
- **The undo stops once somebody has written in a room**, with `CLUB_ROOMS_DOWN_REQUIRES_NO_ROWS`. From then on, repair forward. Its down file may stop with `55P03`: it has changed nothing
  then, run it again. A command of the inbox or a club that waits while the undo goes in can fail once. It saves nothing, and works when it is sent again.
- **Take 0247 back before 0246, 0236 or 0235.** Nothing stops most older ones either, from 0229 on. Without 0246 or 0236 the inbox or the tastings
  fail, and the undo of 0247 stops. Without 0243 or 0232 somebody of a club could judge a report from its room.

### Migration 0248 on a database in use

0248 lets people follow a producer's page. It adds one empty table and one more act to `producer_history`, and replaces ten functions. No stored row changes. It holds `producer_history`,
the profiles and the producers' pages for a moment, and reads `producer_history` once for its new check. Nobody can join, close a profile or change a page or its team then. The file waits
for the first table alone. If another one is busy, it stops with `55P03` and has changed nothing: run it again at a quiet moment.

- **It is on at once.** Following has no switch of its own, and people and pages share one allowance, `follow`. A page's posts for its followers start where `post` and `producer_page` are both on.
- **Nobody but the person learns that they follow a page**: no list, no number, no notice, and no line in a history. A number that goes up by one would tell a team who it was. So never give
  one out, not in support either. A comment below a post for followers tells it, and the person writes that themselves.
- **The team reads what is for followers as long as it runs the page.** Whoever leaves the team, and a manager who is suspended, lose it unless they follow the page. The next team gets it. What a team
  wrote whose claim was false stays shut for everybody.
- **Following the person who wrote a post for a page opens nothing of it**, and no list asks for it. If a list ever does, it takes longer for those people and so says who wrote it.
- **Hiding a page shuts all its posts at once, for its followers too.** Who followed it still does when it comes back.
- **The writer of a post can show it to fewer people, never to more.** They can while they are suspended and while the page is hidden. The history of the team says that the post was changed, and not how.
- **Long lists.** With 3,000 pages and 400,000 posts here, `following` took 0.9 seconds for somebody who follows all the pages, 4,000 people and 400 wines, and the newest posts 0.4. A call is stopped after 8.
- **The undo stops while anybody follows a page**, with `PRODUCER_FOLLOWS_DOWN_REQUIRES_NO_ROWS`, and also while a page's post is for its followers, a deleted one too, or a history holds
  `post_changed`. No row of a history can be changed or deleted. So once a writer has shown a page's post to fewer people, repair forward.
- **Take 0248 back before 0244, 0243, 0242, 0240, 0238 or 0232.** Nothing stops those. Without them who follows a page loses what is for them, or a list of posts fails. After the undo of 0232, 0231, 0214
  or 0205 that of 0248 stops.

## Release approval checklist

- [ ] Clean reviewed commit; `rebuild-preflight.mjs` passes and records exact SHA + inventory hash.
- [ ] Redacted `gitleaks` history and extracted archive scans exit `0`; receipts recorded privately.
- [ ] Target manifest binds isolated candidate IDs under the `$25/month` cap; no protected IDs referenced.
- [ ] Frozen migrations (including `0170`–`0179`, `0182`, `0184`, `0186`, `0187`, `0190`, `0191`, `0192`, `0193`, `0194`, `0195`, `0196`, `0197`, `0198`, `0199`, `0200`, `0201`, `0202`, `0203`, `0204`, `0205`, `0206`, `0207`, `0208`, `0209`, `0210`, `0211`, `0212`, `0213`, `0214`, `0215`, `0216`, `0217`, `0218`, `0219`, `0220`, `0221`, `0222`, `0223`, `0224`, `0225`, `0226`, `0227`, `0228`, `0229`, `0230`, `0231`, `0232`, `0233`, `0234`, `0235`, `0236`, `0237`, `0238`, `0239`, `0240`, `0241`, `0242`, `0243`, `0244`, `0245`, `0246`, `0247` and `0248`) applied cleanly on the isolated candidate database.
- [ ] On a database already in use, no call from before `0187` was left, and the undo check after it was read.
- [ ] Public sign-up is off in Auth: `GET /auth/v1/settings` answers `"disable_signup": true`, also after the last change to Auth's settings.
- [ ] `GET /api/health` returns `200` and `GET /api/health?readiness=1` passes `pilot-readiness.mjs` with `status: "ok"`, matching `releaseSha`, `database: "configured"`, `db: "connected"`, and expected `assistantMode`.
- [ ] Pilot App Router boundaries (`error.tsx`, `loading.tsx`, `not-found.tsx`), synthetic SQL/Auth/HTTP/browser checks, and restore rehearsal recorded.
- [ ] Explicit product-owner approval recorded before promotion or enabling any live LLM provider.

## Turning password reset on

Password reset is off until `TERROIR_PASSWORD_RESET=on` is set on the server. With it off, sign-in shows no
"Forgot your password?" link and `/login/forgot` says who to ask. A hosted project does not read
`supabase/config.toml`, so make its Auth settings match by hand. Before you turn reset on in an environment:

1. Set Auth's site URL to the address people open, with no slash at the end. The emailed link is built from it (`supabase/templates/recovery.html`).
2. Set the recovery email subject and template to the ones in `supabase/config.toml`. A stack that was started before
   that template existed keeps its old email. The local bootstrap installs it only on a new, empty stack.
3. Set the email code (OTP) length to 10 and its expiry to 900 seconds, as in `supabase/config.toml`. The page and the
   email say that a link works for 15 minutes. A local stack that was started before these values keeps its old ones.
4. Set the shortest time between two emails to one address to 60 seconds. The app also sends at most one a minute and
   three in 15 minutes to one address, counted in each server process.
5. Set up a mail service in Auth and send a reset to a test address outside your own team. The app cannot see whether
   mail arrives: a failed send appears only in the server's failure records.
