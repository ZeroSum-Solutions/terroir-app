import { loadFreshRuntimeEnv, ownerTargetFor } from "../src/test/fixtures/pilot-fresh-env";
import { runOwnerQuery } from "../src/test/fixtures/pilot-fresh-sql";
import { test as base } from "./two-people";

/**
 * `test` with a count of every restaurant in the database, which the app tells nobody: one that had nobody to open it would be in
 * no answer of the app. It only reads, and the specs run one at a time. Only the People lane's spec may use it.
 */
export const test = base.extend<{ restaurants: () => string[] }>({
  restaurants: async ({}, provide) => {
    await provide(() => runOwnerQuery(ownerTargetFor(loadFreshRuntimeEnv()), "select id from public.tenants where kind = 'business' order by id"));
  },
});
