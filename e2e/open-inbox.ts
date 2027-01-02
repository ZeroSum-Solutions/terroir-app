import { loadFreshRuntimeEnv, ownerTargetFor } from "../src/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, runOwnerSql } from "../src/test/fixtures/pilot-fresh-sql";
import { test as base } from "./moderator";

const owner = () => ownerTargetFor(loadFreshRuntimeEnv());
const KINDS = ["club", "message", "producer_page", "wine_page"].map((kind) => `'${kind}'`).join(", ");

/**
 * `test` with messages and what they are about or written to switched on: clubs, producer pages and wine pages. Nobody can do that
 * in the app (docs/runbooks/rebuild-release.md). And a way to make a member a moderator. Each switch goes back to what it was.
 * Only the Inbox lane's spec may use it.
 */
export const test = base.extend<{ openInbox: void }>({
  openInbox: [async ({}, provide) => {
    const before = runOwnerQuery(owner(), `select kind || ' ' || is_on::text from public.surface_switches where kind in (${KINDS}) order by kind`);
    const wasOn = before.map((row) => row.split(" ")).filter(([, isOn]) => isOn === "true").map(([kind]) => `'${kind}'`);
    if (before.length !== 4) throw new Error("The switches for messages, clubs, producer pages and wine pages are not in this database.");
    try {
      runOwnerSql(owner(), `update public.surface_switches set is_on = true where kind in (${KINDS});`);
      await provide();
    } finally {
      runOwnerSql(owner(), `update public.surface_switches set is_on = kind in (${["''", ...wasOn].join(", ")}) where kind in (${KINDS});`);
    }
  }, { auto: true }],
});
