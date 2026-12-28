// Who sees a post, once in SQL and once in the rules of the port. The rows are those that supabase/tests/0213_posts.sql holds the
// database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { AUDIENCES } from "@/domains/pilot/people/port";
import { canReport, canSee, type SeeFacts } from "@/domains/pilot/safety/port";

const READERS: Record<string, Partial<SeeFacts>> = {
  own: { own: true }, member: {}, follower: { follows: true }, blocked: { blocked: true }, blocker: { blocked: true },
  old_age: { viewer: "not_joined" }, not_joined: { viewer: "not_joined" }, visitor: { viewer: "signed_out" },
};
const STATES: Record<string, Partial<SeeFacts>> = { plain: {}, hidden: { hidden: true }, deleted: { deleted: true }, withdrawn: { withdrawn: true }, off: { withdrawn: true } };
/** Nobody sees a post while its author's account is off, so then the author has nothing as their own. */
const BOTH: Record<string, Partial<SeeFacts>> = { "own, off": { own: false, viewer: "not_joined" } };

const suite = readFileSync("supabase/tests/0213_posts.sql", "utf8");
const rows = [...suite.slice(suite.indexOf("-- matrix\n"), suite.indexOf("-- end of matrix")).matchAll(/\('(\w+)','(\w+)','([yn]{4})','([yn]{4})'\)/g)].map(([, ...row]) => row);

it("has one row for each reader in each state", () => {
  const all = Object.keys(READERS).flatMap((reader) => Object.keys(STATES).map((state) => `${reader}, ${state}`));
  expect(rows.map(([reader, state]) => `${reader}, ${state}`).sort()).toEqual(all.sort());
});

it.each(rows)("%s, %s: the rules say the same as the database", (reader, state, sees, reports) => {
  const four = (rule: (facts: SeeFacts) => boolean) => AUDIENCES.map((audience) => (rule({
    viewer: "member", own: false, audience, hidden: false, deleted: false, blocked: false, withdrawn: false, follows: false, ...READERS[reader], ...STATES[state], ...BOTH[`${reader}, ${state}`],
  }) ? "y" : "n")).join("");
  expect([four(canSee), four(canReport)]).toEqual([sees, reports]);
});
