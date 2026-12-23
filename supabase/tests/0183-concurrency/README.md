# 0183 stock levels: two-session schedules

These files are driven by hand or by an external controller, with separate persistent backends and an observer.
`db:test:concurrency` runs only `source_contract.test.py`, which checks the text of the migration and of these files.
It does not run the schedules.

Use them only on the local candidate stack, as the database owner. `fixture.sql` commits one synthetic Auth account with
one restaurant and one wine. A saved level is history that no role can delete, so no schedule may commit one: the held
files omit COMMIT and ROLLBACK, and the controller rolls back every backend, A first. `teardown.sql` then deletes exactly
the rows the fixture made and prints `left_behind` (it must be 0).

| Schedule | Steps | Required observation |
|---|---|---|
| Two people, one wine | A runs `save.sql` with `who=A account=1`, and stays open. B runs it with `who=B account=2`. The observer runs `observe.sql`. | B waits on `Lock`, blocked by `terroir-0183-A`. A's answer is `saved` at version 1. After A rolls back, B answers `saved` at version 1: it read the version only after the wait. Roll B back. |
| One person, two tabs | The same with `account=1` for both. | B waits on the advisory lock of its own account, blocked by `terroir-0183-A`. After A rolls back, B answers `saved` at version 1. Roll B back. |
| Way back during a save | A runs `save.sql` and stays open. D runs `begin;` and then the down file. | D stops at the grant gate or waits, and drops nothing while A is open. Roll A and D back. |
| A save, then the account is deleted | A runs `save.sql` with `account=2` and stays open. D runs `begin;`, `select set_config('application_name','terroir-0183-D',true);` and `update auth.users set deleted_at=now() where id='f1839000-0000-4000-8000-000000000002';`. | D waits on `Lock`, blocked by `terroir-0183-A`: 0182 turns the actor off, and the save holds it. After A rolls back, D goes through. Roll D back. |
| The account is deleted, then a save | D first, the same statements, and stays open. A runs `save.sql` with `account=2`. | A waits on `Lock`, blocked by `terroir-0183-D`. Commit D (the one commit a schedule makes; it writes no level). A is refused with `SETUP_ACTOR_DISABLED`. |

Start each backend with `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v who=A -v account=1` and load a file with `\i`, so the
session stays open after it.

What needs a committed first save (one of two is told `STOCK_LEVEL_STALE`, the same request sent twice at once is saved
once, one key with two contents is refused) is in `src/adapters/pilot/stock-levels/stock-levels-live.test.ts`. That suite
keeps its rows.

Last recorded run: 2026-12-23, local candidate stack with 0182 and 0183 applied, by an external controller under the stack lock.
All five schedules gave the observation above, D in "Way back during a save" with `SCOPE_GRANTS_RETRY_TRANSACTION`, and
`left_behind` was 0 after each.
