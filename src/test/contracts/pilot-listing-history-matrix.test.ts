// What a listing shows of a bottle's past, once in SQL and once in the ports and the fake of Market. The rows are those that
// supabase/tests/0245_listing_history.sql holds the database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { CLAIM_WORDS_MAX, ENTRY_SOURCES } from "@/domains/pilot/bottles/port";
import { createMarketWorld } from "@/domains/pilot/market/fake";
import { claim, hands, received, wine } from "@/domains/pilot/market/fixtures.test-helper";
import { HISTORY_MAX, sharedHistorySchema } from "@/domains/pilot/market/port";

const suite = readFileSync("supabase/tests/0245_listing_history.sql", "utf8");
const migration = readFileSync("supabase/migrations/0245_listing_history.sql", "utf8");
const part = (name: string) => suite.slice(suite.indexOf(`\n-- ${name}\n`) + name.length + 5, suite.indexOf(`-- end of ${name}`)).split("\n").map((line) => line.trim()).filter(Boolean);

const sources = part("sources").map((line) => line.match(/^\('([a-z_]+)','([a-z]+)'\)[,;]$/)!.slice(1));

it("gives every kind that Terroir records the source of the port", () => {
  expect(Object.fromEntries(sources)).toEqual(Object.fromEntries(Object.entries(ENTRY_SOURCES).filter(([kind]) => kind !== "claim")));
});

it("shows each of them as the port has it", () => {
  for (const [kind, source] of sources) expect(sharedHistorySchema.safeParse({ kind, source, when: "2026-03-10", words: null, confidence: null }).success).toBe(true);
});

it("has the port's limits in the table", () => {
  expect(migration).toContain(`check(line between 1 and ${HISTORY_MAX})`);
  expect(migration).toContain(`check(char_length(words) between 1 and ${CLAIM_WORDS_MAX})`);
});

const changes = part("changes").map((line) => line.match(/^\('([^']+)','([^']*)','([^']*)',(true|false)\)[,;]$/)!.slice(1));

it.each(changes)("%s (%s, then %s): the fake says the same as the database", async (_, was, isNow, seen) => {
  const world = createMarketWorld();
  const join = async (name: string) => { const { accountId, memberId } = await world.addMember(name); return hands(world, accountId, memberId); };
  const seller = await join("Seller"), buyer = await join("Buyer");
  const level = { ...claim, kind: "inspected", source: "bottle", words: "A good level" };
  const { bottleId, entryIds } = await world.addBottle(seller.accountId, { wine: wine(), history: [claim, claim, level, received] });
  const names = ["a", "a2", "b", "r"];
  const ids = (text: string) => text.split("|").filter(Boolean).map((name) => entryIds[names.indexOf(name)]);

  const listingId = await seller.list(bottleId, { historyIds: ids(was) });
  await buyer.offer(await buyer.ask(listingId));
  await seller.change(listingId, 1, { historyIds: ids(isNow) });

  const { listingVersion, own } = await seller.read({ view: "listing", id: listingId });
  expect(listingVersion).toBe(seen === "true" ? 2 : 1);
  expect(own?.waitingOffers).toBe(seen === "true" ? 0 : 1);
  expect(own?.historyIds).toEqual(entryIds.filter((entryId) => ids(isNow).includes(entryId)));
});
