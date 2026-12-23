# 0182 deleted accounts: two-session schedules

`node scripts/db/account-race.mjs` runs these files through separate sessions on the local candidate stack.
`db:test:concurrency` runs only `source_contract.test.py`, which checks the text of the migration and of these files.
It does not run the schedules.

`fixture.sql` commits three synthetic Auth accounts and one restaurant, and records on each account the id of the
restaurant the sign-up trigger made for it. `teardown.sql` deletes only the recorded restaurants and the businesses made
under the two fixed setup keys with the fixture's own names, and prints `left_behind` (it must be 0). If any other row points at an account, an
actor, a restaurant or a business of the fixture, or a business under a fixed key has other names, it stops with `RACE_0182_LINKED_ELSEWHERE` and deletes nothing. Look at
that row and remove the link by hand. The runner first proves this with `link-restaurant.sql`, `link-business.sql` and
`link-same-key.sql`. The runner tears down before the first schedule and after each
one. If it is killed, run it again: it starts with the teardown. The held files deliberately omit COMMIT or ROLLBACK,
so the runner can keep the transaction open. Never send them through a runner that commits when the file ends.

In every schedule the second session must be seen waiting for the first in `observe.sql` before the first one commits.
Without that observation the schedule fails, because it would prove nothing.

| Schedule | First, stays open | Second, must wait | After both commit |
|---|---|---|---|
| Deletion, then own restaurant | `delete-account.sql` | `create-own.sql` answers `42501 SETUP_ACTOR_DISABLED` | `check-refused.sql`: no actor |
| Own restaurant, then deletion | `create-own.sql` is accepted | `delete-account.sql` | `check-turned-off.sql`: the new actor is off |
| Deletion, then access from an owner | `delete-account.sql` | `invite.sql` answers `22023 TEAM_ACCOUNT_UNAVAILABLE` | `check-refused.sql`: no actor |
| Access from an owner, then deletion | `invite.sql` is accepted | `delete-account.sql` | `check-turned-off.sql`: the new actor is off |
| Deletion, then turned on | `delete-account.sql` | `turn-on.sql` answers `stays off` | `check-stays-off.sql`: off |
| Turned on, then deletion | `turn-on.sql` answers `on` | `delete-account.sql` | `check-stays-off.sql`: off |

Last recorded run: 2026-12-23 on the local stack, from a temporary checkout that also held the later migrations the stack
already has (the driver refuses a checkout whose migrations differ from the stack's). All three refusals and all six
schedules passed, with 0 rows left behind.
