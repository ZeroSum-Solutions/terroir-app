import { loadFreshRuntimeEnv, ownerTargetFor } from "../src/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, runOwnerSql, sqlLiteral } from "../src/test/fixtures/pilot-fresh-sql";
import { test as base } from "./two-people";

const owner = () => ownerTargetFor(loadFreshRuntimeEnv());
const switchPages = (on: boolean) => runOwnerSql(owner(), `update public.surface_switches set is_on = ${on} where kind = 'wine_page';`);
const actor = (accountId: string) => `(select id from public.actors where auth_user_id = ${sqlLiteral(accountId)})`;
const mayServe = (accountId: string, may: boolean) =>
  `update public.scope_grants set can_service = ${may} where tenant_kind = 'business' and revoked_at is null and actor_id = ${actor(accountId)};`;

/**
 * `test` with what nobody can do in the app: switch wine pages on, and let one of the two `people`, who work at a restaurant,
 * serve its stock. All of it is undone at the end of the test, with the links that they made, because the shared fixture
 * then removes their restaurant. Only the Wines lane's spec may use it.
 */
export const test = base.extend<{ winePages: { letServe(accountId: string): void } }>({
  winePages: async ({}, provide) => {
    const serving: string[] = [];
    const [before] = runOwnerQuery(owner(), "select is_on::text from public.surface_switches where kind = 'wine_page'");
    if (before !== "true" && before !== "false") throw new Error("The switch for wine pages is not in this database.");
    try {
      switchPages(true);
      await provide({ letServe(accountId) { serving.push(accountId); runOwnerSql(owner(), mayServe(accountId, true)); } });
    } finally {
      switchPages(before === "true");
      for (const accountId of serving) runOwnerSql(owner(), `delete from public.wine_page_links where linked_by = ${actor(accountId)};\n${mayServe(accountId, false)}`);
    }
  },
});
