// Who sees a listing in each of its states and what asking about it answers, once in SQL and once in the fake of the port. The rows are
// those that supabase/tests/0219_market_listings.sql holds the database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createMarketWorld } from "@/domains/pilot/market/fake";
import { hands, wine } from "@/domains/pilot/market/fixtures.test-helper";

const READERS = ["seller", "enquirer", "member", "blocked", "old_age", "suspended", "not_joined"];
const STATES = ["open", "agreed", "bottle_gone", "expired", "ended", "hidden", "paused"];

const suite = readFileSync("supabase/tests/0219_market_listings.sql", "utf8");
const rows = [...suite.slice(suite.indexOf("-- matrix\n"), suite.indexOf("-- end of matrix")).matchAll(/\('(\w+)','(\w+)','(\w+)','(\w+)'\)/g)].map(([, ...row]) => row);

it("has one row for each reader in each state", () => {
  const all = READERS.flatMap((reader) => STATES.map((state) => `${reader}, ${state}`));
  expect(rows.map(([reader, state]) => `${reader}, ${state}`).sort()).toEqual(all.sort());
});

it.each(rows)("%s, %s: the fake says the same as the database", async (reader, state, opens, asks) => {
  const world = createMarketWorld();
  const join = async (name: string) => { const { accountId, memberId } = await world.addMember(name); return hands(world, accountId, memberId); };
  const seller = await join("Seller"), enquirer = await join("Enquirer");
  const other = reader === "not_joined" ? hands(world, await world.addAccount()) : await join("Other");
  const { bottleId } = await world.addBottle(seller.accountId, { wine: wine() });
  const listingId = await seller.list(bottleId), enquiryId = await enquirer.ask(listingId);

  if (state === "agreed") await seller.accept(await enquirer.offer(enquiryId));
  if (state === "bottle_gone") await world.useBottle(bottleId);
  if (state === "ended") await seller.end(listingId);
  if (state === "expired") await world.expire(listingId);
  if (state === "hidden") await world.hide("listing", listingId);
  if (state === "paused") await world.set(seller.accountId, { suspended: true });
  if (reader === "blocked") await world.block(seller.accountId, other.accountId);
  if (reader === "old_age") await world.set(other.accountId, { ageConfirmed: false });
  if (reader === "suspended") await world.set(other.accountId, { suspended: true });

  const who = reader === "seller" ? seller : reader === "enquirer" ? enquirer : other;
  const said = (work: Promise<string>) => work.catch((error: Error) => error.message);
  expect(await said(who.state(listingId))).toBe(opens);
  expect(await said(who.ask(listingId).then(() => "done"))).toBe(asks);
});
