# 0175 restaurant setup: two-session schedules

These files are driven by hand or by an external controller, with separate persistent backends and an observer.
`db:test:concurrency` runs only `source_contract.test.py`, which checks the text of the migration and of these files.
It does not run the schedules.

Use them only on the local candidate stack, as the database owner. `fixture.sql` commits one synthetic Auth account with
one restaurant. `teardown.sql` deletes exactly the rows the fixture made and prints `left_behind` (it must be 0).
The held files deliberately omit COMMIT or ROLLBACK, so the controller can keep the transaction open. Never send them
through a runner that commits when the file ends.

| Schedule | Steps | Required observation |
|---|---|---|
| REPEATABLE READ refusal | `repeatable-read.sql` (one backend). | Read and write setup calls each raise 25001 `SETUP_READ_COMMITTED_REQUIRED` before any table row is read or locked. The notice `RR_REFUSED both` appears. |
| Actor SHARE admits stock writes | H runs `hold-actor-key-share.sql` and stays open. Then A runs `setup-call.sql`. | A's setup write returns `update_venue` while H is still open. The SHARE lock does not conflict with the KEY SHARE that a stock write's actor foreign key takes. |
| Actor SHARE holds off a disable | A stays open. M runs `disable-actor.sql`. The observer runs `observe.sql`. | M is `active`, waits on `Lock` and is blocked by `terroir-0175-A`, and has not returned. After A rolls back, M returns `disable_done`. Roll M back. |

Last recorded run: local candidate stack, against the amended 0175 on this branch. Every observation above held,
and teardown left 0 rows. The late-archive checks (business or venue archived between the owner check and the
tenant or venue lock) are not here: they run as pgTAP in `../restaurant_onboarding.test.sql`.
