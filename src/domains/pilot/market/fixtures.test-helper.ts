import { expect } from "vitest";

import type { MarketWorld } from "./fake";
import type { SharedEntry, Wine } from "./fake-store";
import {
  MARKET_TERMS, MARKET_VIEWS, marketRequestSchema, marketResultSchema, matchesMarketResult,
  type MarketCommand, type MarketQuery, type MarketRead, type MarketRefusalCode, type MarketResult, type Price,
} from "./port";

export type Command<K extends MarketCommand["kind"]> = Extract<MarketCommand, { kind: K }>;
const nobody = "00000000-0000-4000-8000-000000000000";
export const uuid = () => crypto.randomUUID() as string;
export const euros = (whole: number): Price => ({ amountMinor: `${whole}00`, currency: "EUR" });
export const wine = (name = "Les Terrasses"): Wine => ({ wineId: uuid(), editionId: uuid(), producer: "Clos Exemple", name, vintage: 2019, style: "red" });
export const received: SharedEntry = { kind: "added", source: "receipt", when: "2026-03-01", words: null, confidence: null };
export const claim: SharedEntry = { kind: "bought", source: "paper", when: "2019", words: "From the estate, by the case.", confidence: "sure" };
export const terms = MARKET_TERMS.version;

/** One account's hands on the port. Every answer must fit its schema and prove its request. A refusal is thrown as its code. */
export function hands(world: MarketWorld, accountId: string | null, memberId = "") {
  const port = world.reader(accountId);
  async function run(command: MarketCommand, operationKey = uuid()): Promise<MarketResult> {
    const request = marketRequestSchema.parse({ version: 1, accountId: accountId ?? nobody, operationKey, command });
    const answer = await port.run(request);
    if (!answer.ok) throw new Error(answer.refusal);
    expect(matchesMarketResult(request, marketResultSchema.parse(answer.value))).toBe(true);
    return answer.value;
  }
  async function read<Q extends MarketQuery>(query: Q): Promise<MarketRead<Q["view"]>> {
    const answer = await port.read(query);
    if (!answer.ok) throw new Error(answer.refusal);
    expect(MARKET_VIEWS[query.view].parse(answer.value)).toEqual(answer.value);
    return answer.value;
  }
  const idOf = async (command: MarketCommand, name: "listingId" | "enquiryId" | "offerId") => (await run(command) as unknown as Record<string, string>)[name];
  return {
    accountId: accountId ?? nobody, memberId, run, read,
    list: (bottleId: string, change: Partial<Command<"create_listing">> = {}) =>
      idOf({ kind: "create_listing", bottleId, price: euros(180), note: "Kept lying down.", historyIds: [], ...change }, "listingId"),
    ask: (listingId: string, words = "Is it still there?") => idOf({ kind: "enquire", listingId, words }, "enquiryId"),
    answer: async (enquiryId: string) => (await run({ kind: "answer_enquiry", enquiryId }) as Extract<MarketResult, { kind: "answer_enquiry" }>).chatId,
    offer: (enquiryId: string, price = euros(150), seenVersion = 1) => idOf({ kind: "make_offer", enquiryId, seenVersion, price, terms }, "offerId"),
    accept: (offerId: string) => run({ kind: "accept_offer", offerId, terms }),
    change: (listingId: string, seenVersion: number, change: Partial<Command<"change_listing">> = {}) =>
      run({ kind: "change_listing", listingId, seenVersion, price: euros(180), note: "Kept lying down.", historyIds: [], ...change }),
    end: (listingId: string, outcome: "finished" | "taken_down" = "taken_down") => run({ kind: "end_listing", listingId, outcome }),
    state: async (id: string) => (await read({ view: "listing", id })).state,
    offerState: async (enquiryId: string) => (await read({ view: "enquiry", id: enquiryId })).offer?.state,
    browse: async (query: { wineId?: string; sellerId?: string } = {}) => (await read({ view: "browse", ...query })).rows.map(({ listingId }) => listingId),
  };
}
export type Hands = ReturnType<typeof hands>;
export const refused = (work: Promise<unknown>, code: MarketRefusalCode) => expect(work).rejects.toThrow(new Error(code));
