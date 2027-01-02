import { loadFreshRuntimeEnv, ownerTargetFor } from "../src/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, runOwnerSql } from "../src/test/fixtures/pilot-fresh-sql";
import { test as base } from "./moderator";

const owner = () => ownerTargetFor(loadFreshRuntimeEnv());
const switchLessons = (on: boolean) => runOwnerSql(owner(), `update public.surface_switches set is_on = ${on} where kind = 'lesson';`);

/**
 * `test` with lessons switched on, which nobody can do in the app (docs/runbooks/rebuild-release.md), and a way to make a member
 * a moderator, because only a moderator publishes a lesson by Terroir. The switch goes back to what it was. Only the Learn lane's
 * spec may use it.
 */
export const test = base.extend<{ openLearn: void }>({
  openLearn: [async ({}, provide) => {
    const [before] = runOwnerQuery(owner(), "select is_on::text from public.surface_switches where kind = 'lesson'");
    if (before === undefined) throw new Error("The switch for lessons is not in this database.");
    try {
      switchLessons(true);
      await provide();
    } finally {
      switchLessons(before === "true");
    }
  }, { auto: true }],
});
