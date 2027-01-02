import { loadFreshRuntimeEnv, ownerTargetFor } from "../src/test/fixtures/pilot-fresh-env";
import { runOwnerSql, sqlLiteral } from "../src/test/fixtures/pilot-fresh-sql";
import { test as base } from "./two-people";

/** Nobody becomes a moderator in the app: the owner of the database says so (docs/runbooks/rebuild-release.md). */
const asOwner = (sql: string) => runOwnerSql(ownerTargetFor(loadFreshRuntimeEnv()), sql);
const appoint = (handle: string) => asOwner(`insert into public.moderator_grants(actor_id)
  select actor_id from public.member_profiles where handle = ${sqlLiteral(handle)} and closed_at is null
  on conflict (actor_id) do update set granted_at = clock_timestamp(), revoked_at = null;`);
const dismiss = (handle: string) => asOwner(`update public.moderator_grants set revoked_at = clock_timestamp()
  where revoked_at is null and actor_id = (select actor_id from public.member_profiles where handle = ${sqlLiteral(handle)} and closed_at is null);`);

/** `test` with a way to make a member a moderator, by handle. Whoever is still one at the end of the test stops being one. The Safety lane's spec uses it, and through ./open-feed.ts, ./open-producers.ts, ./open-learn.ts and ./open-inbox.ts the Feed's, the Producers', Learn's and the Inbox's. */
export const test = base.extend<{ moderators: { appoint(handle: string): void; dismiss(handle: string): void } }>({
  moderators: async ({}, provide) => {
    const appointed = new Set<string>();
    try {
      await provide({
        appoint(handle) { appointed.add(handle); appoint(handle); },
        dismiss(handle) { dismiss(handle); appointed.delete(handle); },
      });
    } finally {
      for (const handle of appointed) dismiss(handle);
    }
  },
});
