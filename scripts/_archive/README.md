# Retired audit probes

The October 16, 2026 cleanup removed `v2-scratch/`. Its 11 legacy probes had no
current callers. Their shared helper loaded the retired `.env.local` setup and
required a missing `scripts/audit/tenant-ids.json` fixture.

Git commit `a336728b693fc03315924f0c02cba35de482c35e` retains the original files.
Inspect them with `git show <commit>:scripts/_archive/v2-scratch/<file>` if needed.
Current application code and acceptance tests remain in place.
