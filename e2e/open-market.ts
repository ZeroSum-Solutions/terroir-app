import { loadFreshRuntimeEnv, ownerTargetFor } from "../src/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, runOwnerSql } from "../src/test/fixtures/pilot-fresh-sql";
import { test as base } from "./two-people";

const owner = () => ownerTargetFor(loadFreshRuntimeEnv());
const KINDS = ["listing", "listing_enquiry", "message", "wine_page"].map((kind) => `'${kind}'`).join(", ");

/**
 * `test` with listings, the questions about them, messages and wine pages switched on, which nobody can do in the app
 * (docs/runbooks/rebuild-release.md). Each switch goes back to what it was. Only the Market lane's spec may use it.
 */
export const test = base.extend<{ openMarket: void }>({
  openMarket: [async ({}, provide) => {
    const before = runOwnerQuery(owner(), `select kind || ' ' || is_on::text from public.surface_switches where kind in (${KINDS}) order by kind`);
    const wasOn = before.map((row) => row.split(" ")).filter(([, isOn]) => isOn === "true").map(([kind]) => `'${kind}'`);
    if (before.length !== 4) throw new Error("The switches for the market are not in this database.");
    try {
      runOwnerSql(owner(), `update public.surface_switches set is_on = true where kind in (${KINDS});`);
      await provide();
    } finally {
      runOwnerSql(owner(), `update public.surface_switches set is_on = kind in (${["''", ...wasOn].join(", ")}) where kind in (${KINDS});`);
    }
  }, { auto: true }],
});
