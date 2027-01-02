import { loadFreshRuntimeEnv, ownerTargetFor } from "../src/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, runOwnerSql, sqlLiteral } from "../src/test/fixtures/pilot-fresh-sql";
import { test as base } from "./moderator";

/** Every route that changes something, for the spec to send to. */
export { actionRows } from "../src/test/contracts/agent-action-map.data";

const owner = () => ownerTargetFor(loadFreshRuntimeEnv());
const actor = (accountId: string) => `(select id from public.actors where auth_user_id = ${sqlLiteral(accountId)})`;

/**
 * `test` with every part that people write in switched on, which nobody can do in the app (docs/runbooks/rebuild-release.md), a way
 * to make a member a moderator, and a way to let a member serve at the fixture's first restaurant. An account made to join
 * Terroir can't be given work at a restaurant, but a restaurant's account can join. `employ` makes the first into the second. All
 * of it is undone at the end of the test, with the links they made there, because the fixture then removes that restaurant.
 * Only ./pilot-readers.test.ts may use it.
 */
export const test = base.extend<{ everyPart: void; employ: (accountId: string) => void }>({
  everyPart: [async ({}, provide) => {
    const off = runOwnerQuery(owner(), "select kind from public.surface_switches where not is_on order by kind").map(sqlLiteral).join(", ");
    const turn = (on: boolean) => { if (off) runOwnerSql(owner(), `update public.surface_switches set is_on = ${on} where kind in (${off});`); };
    try {
      turn(true);
      await provide();
    } finally {
      turn(false);
    }
  }, { auto: true }],

  employ: async ({ fixture }, provide) => {
    const business = sqlLiteral(fixture.ids.businesses.a), venue = sqlLiteral(fixture.ids.venues.a1), employed = new Set<string>();
    try {
      await provide((accountId) => {
        employed.add(accountId);
        runOwnerSql(owner(), `delete from member_internal.accounts where account_id = ${sqlLiteral(accountId)};
insert into public.scope_grants(actor_id, tenant_id, tenant_kind, scope_kind, venue_id, role_label, can_view_catalog, can_service, granted_by_actor_id)
  values (${actor(accountId)}, ${business}, 'business', 'venue', ${venue}, 'staff', true, true, ${actor(fixture.actors.a1Cost.id)});`);
      });
    } finally {
      for (const accountId of employed) runOwnerSql(owner(), `delete from public.wine_page_links where owner_tenant_id = ${business} and linked_by = ${actor(accountId)};
delete from public.scope_grants where tenant_id = ${business} and actor_id = ${actor(accountId)};
insert into member_internal.accounts(account_id) values (${sqlLiteral(accountId)}) on conflict do nothing;`);
    }
  },
});
