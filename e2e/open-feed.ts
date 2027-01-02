import { loadFreshRuntimeEnv, ownerTargetFor } from "../src/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, runOwnerSql } from "../src/test/fixtures/pilot-fresh-sql";
import { test as base } from "./moderator";

const KINDS = "'comment', 'post', 'producer_page', 'wine_page'";
const owner = () => ownerTargetFor(loadFreshRuntimeEnv());

/**
 * `test` with posts, comments, wine pages and producer pages switched on, which nobody can do in the app (docs/runbooks/rebuild-release.md), and a way to
 * make a member a moderator. Each switch goes back to what it was. Only the Feed lane's spec may use it.
 */
export const test = base.extend<{ openFeed: void }>({
  openFeed: [async ({}, provide) => {
    const before = runOwnerQuery(owner(), `select kind || ' ' || is_on::text from public.surface_switches where kind in (${KINDS}) order by kind`);
    const wasOn = before.map((row) => row.split(" ")).filter(([, isOn]) => isOn === "true").map(([kind]) => `'${kind}'`);
    if (before.length !== 4) throw new Error("The switches for posts, comments, wine pages and producer pages are not in this database.");
    try {
      runOwnerSql(owner(), `update public.surface_switches set is_on = true where kind in (${KINDS});`);
      await provide();
    } finally {
      runOwnerSql(owner(), `update public.surface_switches set is_on = kind in (${["''", ...wasOn].join(", ")}) where kind in (${KINDS});`);
    }
  }, { auto: true }],
});
