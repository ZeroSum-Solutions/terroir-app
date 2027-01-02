import type { DemoSoFar, DemoStep } from "@/lib/pilot/demo";
import { demoBottles } from "../collection/demo";
import { demoWine } from "../wines/demo";
import { MARKET_TERMS, marketResultSchema, type MarketResult, type MarketCommand } from "./port";

function told<K extends MarketResult["kind"]>({ answerTo }: DemoSoFar, step: string, kind: K): Extract<MarketResult, { kind: K }> {
  const answer = marketResultSchema.parse(answerTo(`market/${step}`));
  if (answer.kind !== kind) throw new Error(`market/${step} was no ${kind}`);
  return answer as Extract<MarketResult, { kind: K }>;
}
const list = (bottle: (soFar: DemoSoFar) => string, wine: "hill_red" | "lantern_white", amountMinor: string, note: string): DemoStep<MarketCommand>["command"] => (soFar) =>
  ({ kind: "create_listing", bottleId: bottle(soFar), wine: demoWine(soFar, wine), price: { amountMinor, currency: "USD" }, note, historyIds: [] });

/**
 * One sale that is agreed, and one listing that waits for somebody. No money moves, here or anywhere. A listing ends after 30 days,
 * and a second run doesn't bring it back: Mira can list it again, or the local database is built anew.
 */
export const demo: DemoStep<MarketCommand>[] = [
  { name: "mira_lists_a_red", by: "mira", command: list((soFar) => demoBottles(soFar, "twelve_reds")[11], "hill_red", "2600", "One of a case of twelve. Kept lying down, in the dark.") },
  { name: "joss_asks", by: "joss", command: (soFar) => ({ kind: "enquire", listingId: told(soFar, "mira_lists_a_red", "create_listing").listingId, words: "Could I collect it at the weekend?" }) },
  {
    name: "joss_offers", by: "joss",
    command: (soFar) => ({
      kind: "make_offer", enquiryId: told(soFar, "joss_asks", "enquire").enquiryId, seenVersion: told(soFar, "mira_lists_a_red", "create_listing").listingVersion,
      price: { amountMinor: "2300", currency: "USD" }, terms: MARKET_TERMS.version,
    }),
  },
  { name: "mira_agrees", by: "mira", command: (soFar) => ({ kind: "accept_offer", offerId: told(soFar, "joss_offers", "make_offer").offerId, terms: MARKET_TERMS.version }) },
  { name: "mira_lists_a_white", by: "mira", command: list((soFar) => demoBottles(soFar, "three_whites")[2], "lantern_white", "1900", "One more than I will drink.") },
];
