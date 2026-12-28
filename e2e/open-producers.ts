import { loadFreshRuntimeEnv, ownerTargetFor } from "../src/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, runOwnerSql } from "../src/test/fixtures/pilot-fresh-sql";
import { test as base } from "./moderator";

const owner = () => ownerTargetFor(loadFreshRuntimeEnv());
const switchPages = (on: boolean) => runOwnerSql(owner(), `update public.surface_switches set is_on = ${on} where kind = 'producer_page';`);

/**
 * `test` with producer pages switched on, which nobody can do in the app (docs/runbooks/rebuild-release.md), and a way to make a
 * member a moderator. The switch goes back to what it was. Only the Producers lane's spec may use it.
 */
export const test = base.extend<{ openProducers: void }>({
  openProducers: [async ({}, provide) => {
    const [before] = runOwnerQuery(owner(), "select is_on::text from public.surface_switches where kind = 'producer_page'");
    if (before === undefined) throw new Error("The switch for producer pages is not in this database.");
    try {
      switchPages(true);
      await provide();
    } finally {
      switchPages(before === "true");
    }
  }, { auto: true }],
});
