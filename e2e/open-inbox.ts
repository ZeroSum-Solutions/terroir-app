import { loadFreshRuntimeEnv, ownerTargetFor } from "../src/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, runOwnerSql } from "../src/test/fixtures/pilot-fresh-sql";
import { test as base } from "./two-people";

const owner = () => ownerTargetFor(loadFreshRuntimeEnv());

/**
 * `test` with messages and wine pages switched on, which nobody can do in the app (docs/runbooks/rebuild-release.md). Each
 * switch goes back to what it was. Only the Inbox lane's spec may use it.
 */
export const test = base.extend<{ openInbox: void }>({
  openInbox: [async ({}, provide) => {
    const before = runOwnerQuery(owner(), "select kind || ' ' || is_on::text from public.surface_switches where kind in ('message', 'wine_page') order by kind");
    const wasOn = before.map((row) => row.split(" ")).filter(([, isOn]) => isOn === "true").map(([kind]) => `'${kind}'`);
    if (before.length !== 2) throw new Error("The switches for messages and wine pages are not in this database.");
    try {
      runOwnerSql(owner(), "update public.surface_switches set is_on = true where kind in ('message', 'wine_page');");
      await provide();
    } finally {
      runOwnerSql(owner(), `update public.surface_switches set is_on = kind in (${["''", ...wasOn].join(", ")}) where kind in ('message', 'wine_page');`);
    }
  }, { auto: true }],
});
