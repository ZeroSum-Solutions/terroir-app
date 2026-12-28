// Who reads a wine's story and who watches the wine, once in SQL and once in the fake of the port. The rows are those that
// supabase/tests/0218_wine_watches.sql holds the database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { FakeStory, type FakePerson } from "@/domains/pilot/story/fake";

const id = (n: number) => `f2180000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const READER = 1, WINE = 2;
/** Null is a visitor. A block, a consent that was taken back and a suspension change nothing here: a watch shares nothing, and what is in a story is open to everyone. */
const READERS: Record<string, { account: number | null; joins?: Partial<FakePerson> }> = {
  member: { account: READER, joins: {} }, blocked: { account: READER, joins: {} }, withdrawn: { account: READER, joins: { withdrawn: true } }, suspended: { account: READER, joins: {} },
  old_age: { account: READER, joins: { ageConfirmed: false } }, not_joined: { account: READER }, visitor: { account: null },
};
const STATES = ["plain", "hidden", "unknown"];

const suite = readFileSync("supabase/tests/0218_wine_watches.sql", "utf8");
const rows = [...suite.slice(suite.indexOf("-- matrix\n"), suite.indexOf("-- end of matrix")).matchAll(/\('(\w+)','(\w+)','(\w+)','(\w+)'\)/g)].map(([, ...row]) => row);

it("has one row for each reader in each state", () => {
  const all = Object.keys(READERS).flatMap((reader) => STATES.map((state) => `${reader}, ${state}`));
  expect(rows.map(([reader, state]) => `${reader}, ${state}`).sort()).toEqual(all.sort());
});

it.each(rows)("%s, %s: the fake says the same as the database", async (reader, state, reads, watches) => {
  const story = new FakeStory(), { account, joins } = READERS[reader];
  if (joins) story.join({ accountId: id(READER), memberId: id(11), handle: "reader", displayName: "Reader", ...joins });
  if (state !== "unknown") story.addWine(id(WINE), "Clos Exemple", "Cuvée").hidden = state === "hidden";
  story.put({
    id: id(WINE), date: story.stamp(), wines: [{ wineId: id(WINE), editionId: null, at: story.stamp() }], shows: { kind: "wine_statement", text: "This wine was added to Terroir.", rating: null },
    source: { state: "outside", source: "Added by a member", link: null, confidence: "low" },
  });
  // As the route asks: an account that has not joined reads as a visitor.
  const read = await story.as(account === null || !joins ? null : id(account)).read({ view: "story", wineId: id(WINE) });
  expect(read.ok ? read.value.rows.map((entry) => (entry.vintages.length === 0 ? "page" : "vintage")).join(" ") : read.refusal).toBe(reads);
  const watched = await story.as(account === null ? null : id(account)).run({ version: 1, accountId: id(READER), operationKey: id(90), command: { kind: "watch", wineId: id(WINE) } });
  expect(watched.ok ? watched.value.outcome : watched.refusal).toBe(watches);
});
