import { describe, expect, it } from "vitest";
import { z } from "zod";

import { actRefusal, reportableKindSchema } from "@/domains/pilot/safety/port";

import {
  HISTORY_MAX, isMarketRefusal, MARKET_ACTS, MARKET_HOURLY_ALLOWANCES, MARKET_PAGE, MARKET_REFUSALS, MARKET_TERMS, MARKET_VIEWS, marketCommandSchema,
  marketQuerySchema, marketRequestSchema, marketResultSchema, marketViewAnswerSchema, matchesMarketResult, priceSchema, type MarketCommand,
} from "./port";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const AT = "2026-12-26T12:00:00.000000Z";
const price = { amountMinor: "18000", currency: "EUR" } as const;
const details = { price, note: "Bought on release. Kept lying down.", historyIds: [id(31), id(32)] };
const commands: MarketCommand[] = [
  { kind: "create_listing", bottleId: id(1), wine: { wineId: id(5), editionId: null }, ...details },
  { kind: "change_listing", listingId: id(2), seenVersion: 3, price: null, note: null, historyIds: [] },
  { kind: "end_listing", listingId: id(2), outcome: "finished", acceptedOfferId: id(4) },
  { kind: "end_listing", listingId: id(2), outcome: "taken_down", acceptedOfferId: null },
  { kind: "reopen_listing", listingId: id(2), acceptedOfferId: id(4) },
  { kind: "enquire", listingId: id(2), words: "Is the label clean?" },
  { kind: "answer_enquiry", enquiryId: id(3) },
  { kind: "make_offer", enquiryId: id(3), seenVersion: 3, price, terms: MARKET_TERMS.version },
  { kind: "withdraw_offer", offerId: id(4) },
  { kind: "accept_offer", offerId: id(4), terms: MARKET_TERMS.version },
  { kind: "decline_offer", offerId: id(4) },
];
const of = (kind: MarketCommand["kind"]) => commands.find((command) => command.kind === kind)!;
const accepts = (command: unknown) => marketCommandSchema.safeParse(command).success;

/** Every field name and every fixed word in a schema, however deep. */
function namesIn(schema: unknown, names = new Set<string>(), done = new Set<unknown>()): Set<string> {
  if (typeof schema !== "object" || schema === null || done.has(schema)) return names;
  done.add(schema);
  if (schema instanceof z.ZodObject) for (const [name, field] of Object.entries(schema.shape)) { names.add(name); namesIn(field, names, done); }
  else if (schema instanceof z.ZodEnum) for (const option of schema.options) names.add(String(option));
  else if (schema instanceof z.ZodLiteral) for (const value of schema.values) names.add(String(value));
  else for (const part of Object.values((schema as z.ZodType).def ?? {})) for (const one of Array.isArray(part) ? part : [part]) namesIn(one, names, done);
  return names;
}

describe("commands", () => {
  it("takes every command, and none with a missing or an extra field", () => {
    for (const command of commands) {
      expect(marketCommandSchema.parse(command)).toEqual(command);
      expect(accepts({ ...command, sellerId: id(9) }), command.kind).toBe(false);
      for (const name of Object.keys(command)) expect(accepts({ ...command, [name]: undefined }), `${command.kind} ${name}`).toBe(false);
    }
  });

  it("never lets the caller say who is asking, or what the history says", () => {
    const request = { version: 1, accountId: id(8), operationKey: id(9), command: of("create_listing") };
    expect(marketRequestSchema.safeParse(request).success).toBe(true);
    expect(marketRequestSchema.safeParse({ ...request, version: 2 }).success).toBe(false);
    for (const extra of [{ actorId: id(7) }, { memberId: id(7) }]) expect(marketRequestSchema.safeParse({ ...request, ...extra }).success).toBe(false);
    for (const extra of [{ wineId: id(7) }, { wine: undefined }, { history: [] }, { sizeMl: 750 }]) expect(accepts({ ...of("create_listing"), ...extra })).toBe(false);
  });

  it.each([
    ["1", true], ["999999999999", true], ["0", false], ["-5", false], ["012", false], ["12.50", false], ["1e3", false], ["1000000000000", false], [18000, false],
  ])("reads the amount %j: %s", (amountMinor, good) => {
    expect(priceSchema.safeParse({ amountMinor, currency: "EUR" }).success).toBe(good);
  });

  it("needs a known currency with an amount", () => {
    for (const currency of ["eur", "XXX", "", null, undefined]) expect(priceSchema.safeParse({ amountMinor: "100", currency }).success).toBe(false);
  });

  it("tidies a person's words and refuses broken ones", () => {
    expect(marketCommandSchema.parse({ ...of("enquire"), words: "  One.\nTwo. " })).toMatchObject({ words: "One.\nTwo." });
    expect(accepts({ ...of("enquire"), words: "x".repeat(1000) })).toBe(true);
    for (const words of ["", "  ", "a\u0000b", "a\tb", "a\u001bb", "a\u007fb", "a\u0085b", "a\ud800b", "x".repeat(1001)]) {
      expect(accepts({ ...of("enquire"), words })).toBe(false);
      expect(accepts({ ...of("create_listing"), note: words })).toBe(false);
    }
  });

  it("takes ids, versions and amounts only as they were given out", () => {
    for (const seenVersion of [0, 1.5]) expect(accepts({ ...of("change_listing"), seenVersion })).toBe(false);
    expect(accepts({ ...of("accept_offer"), terms: "Not a version" })).toBe(false);
    expect(accepts({ ...of("reopen_listing"), listingId: "ABCDEF00-0000-4000-8000-000000000000" })).toBe(false);
    expect(priceSchema.safeParse({ ...price, worth: "1" }).success).toBe(false);
  });

  it("shows each history entry once, and a limited number of them", () => {
    const many = Array.from({ length: HISTORY_MAX + 1 }, (_, n) => id(100 + n));
    expect(accepts({ ...of("create_listing"), historyIds: many.slice(1) })).toBe(true);
    expect(accepts({ ...of("create_listing"), historyIds: many })).toBe(false);
    expect(accepts({ ...of("create_listing"), historyIds: [id(31), id(31)] })).toBe(false);
  });
});

describe("answers to commands", () => {
  const answered = { version: 1, operationKey: id(9), replayed: false } as const;
  const answers: Record<string, object> = {
    create_listing: { bottleId: id(1), listingId: id(2), listingVersion: 1, expiresAt: AT }, change_listing: { listingId: id(2), listingVersion: 4, expiresAt: AT },
    end_listing: { listingId: id(2) }, reopen_listing: { listingId: id(2) }, enquire: { listingId: id(2), enquiryId: id(3) },
    answer_enquiry: { enquiryId: id(3), chatId: id(5) }, make_offer: { enquiryId: id(3), offerId: id(4) }, withdraw_offer: { offerId: id(4) },
    accept_offer: { offerId: id(4), chatId: id(5) }, decline_offer: { offerId: id(4) },
  };

  it("proves only the request it answers", () => {
    for (const command of commands) {
      const request = marketRequestSchema.parse({ version: 1, accountId: id(8), operationKey: id(9), command });
      const result = marketResultSchema.parse({ ...answered, kind: command.kind, ...answers[command.kind] });
      expect(matchesMarketResult(request, result), command.kind).toBe(true);
      expect(matchesMarketResult({ ...request, operationKey: id(10) }, result), command.kind).toBe(false);
      for (const name of ["bottleId", "listingId", "enquiryId", "offerId"].filter((one) => one in command)) {
        expect(matchesMarketResult(request, { ...result, [name]: id(99) }), `${command.kind} ${name}`).toBe(false);
      }
      for (const other of commands.filter(({ kind }) => kind !== command.kind)) {
        expect(matchesMarketResult({ ...request, command: other }, result), `${command.kind} for ${other.kind}`).toBe(false);
      }
    }
  });

  it("keeps no words and no price in an answer, because answers are kept", () => {
    for (const [kind, answer] of Object.entries(answers)) {
      expect(marketResultSchema.safeParse({ ...answered, kind, ...answer }).success, kind).toBe(true);
      expect(marketResultSchema.safeParse({ ...answered, kind, ...answer, words: "Hello" }).success, kind).toBe(false);
      for (const name of Object.keys(answer)) expect(marketResultSchema.safeParse({ ...answered, kind, ...answer, [name]: undefined }).success, `${kind} ${name}`).toBe(false);
    }
    const names = [...namesIn(marketResultSchema)];
    expect(names).toEqual(expect.arrayContaining(["chatId", "listingVersion", "decline_offer"]));
    expect(names.filter((name) => /words|note|price|amount|history/.test(name))).toEqual([]);
  });
});

describe("reads", () => {
  const wine = { wineId: id(40), editionId: id(41), producer: "Clos Exemple", name: "Les Terrasses", vintage: 2019, style: "red" };
  const person = { state: "member", memberId: id(50), handle: "vera_01", displayName: "Vera" };
  const card = { listingId: id(2), sizeMl: 750, price, wine, seller: person, state: "open", listedAt: AT, expiresAt: AT, bottleGone: false };
  const own = { bottleId: id(1), hidden: false, outcome: null, enquiries: 2, waitingOffers: 1, acceptedOfferId: null, historyIds: [] };
  const listing = { ...card, listingVersion: 1, note: null, history: [], own: null, enquiryId: null };
  const good = (view: keyof typeof MARKET_VIEWS, body: unknown) => MARKET_VIEWS[view].safeParse(body).success;

  it("asks for each view with its own fields only", () => {
    const asks = (query: unknown) => marketQuerySchema.safeParse(query).success;
    for (const query of [
      { view: "browse" }, { view: "browse", wineId: id(40), sellerId: id(50), after: "x" }, { view: "listing", id: id(2) }, { view: "mine" },
      { view: "enquiries", side: "buying" }, { view: "enquiries", side: "selling", listingId: id(2) }, { view: "enquiry", id: id(3) }, { view: "bottle", id: id(1) },
    ]) expect(asks(query)).toBe(true);
    for (const query of [
      { view: "browse", sort: "price" }, { view: "browse", maxPrice: "100" }, { view: "enquiries" }, { view: "listing" }, { view: "listing", id: "LISTING" }, { view: "offers" },
      { view: "browse", after: "" }, { view: "browse", after: "x".repeat(201) }, { view: "browse", after: "x\u0000" }, { view: "mine", id: id(1) },
    ]) expect(asks(query)).toBe(false);
  });

  it("never gives another reader the bottle's id or an entry's id", () => {
    expect(good("listing", listing)).toBe(true);
    expect(good("listing", { ...listing, own })).toBe(true);
    expect(good("listing", { ...listing, own, enquiryId: id(3) })).toBe(false);
    expect(good("listing", { ...listing, bottleId: id(1) })).toBe(false);
    const entry = { kind: "gift", source: "memory", when: "2019-05", words: "From the estate.", confidence: "likely" };
    expect(good("listing", { ...listing, history: [entry, { ...entry, when: null }] })).toBe(true);
    for (const extra of [{ entryId: id(31) }, { place: "Hall cupboard" }, { costMinor: "100" }]) expect(good("listing", { ...listing, history: [{ ...entry, ...extra }] })).toBe(false);
    expect(good("browse", { rows: [{ ...card, own }], next: null })).toBe(false);
  });

  it("never refuses words that are already stored, and refuses anything it doesn't know", () => {
    const odd = { ...wine, producer: " ", name: "x".repeat(2000), vintage: "non_vintage", style: null };
    const entry = { kind: "other", source: "unknown", when: "2019", words: "\u001b", confidence: "unsure" };
    expect(good("listing", { ...listing, wine: odd, seller: { state: "former" }, price: null, note: "a\u0000b", history: [entry] })).toBe(true);
    expect(good("listing", { ...listing, history: [{ ...entry, when: "last spring" }] })).toBe(false);
    // Words without a confidence would be a receipt's own note, which nobody else may read.
    expect(good("listing", { ...listing, history: [{ ...entry, kind: "added", source: "receipt", confidence: null }] })).toBe(false);
    expect(good("listing", { ...listing, history: [{ ...entry, kind: "added", source: "receipt", confidence: null, words: null }] })).toBe(true);
    expect(good("listing", { ...listing, history: Array.from({ length: HISTORY_MAX + 1 }, () => entry) })).toBe(false);
    const page = { rows: [card], next: null };
    expect(good("browse", { ...page, rows: [{ ...card, wine: { ...wine, editionId: null, vintage: null } }] })).toBe(true);
    for (const row of [
      { ...card, wine: { ...wine, marketValue: "1" } }, { ...card, listedAt: "2026-12-26T12:00:00Z" }, { ...card, listedAt: "2026-12-26T12:00:00.000000+01:00" },
    ]) expect(good("browse", { ...page, rows: [row] })).toBe(false);
    expect(good("browse", { ...page, total: 5 })).toBe(false);
    expect(good("browse", { ...page, rows: Array.from({ length: MARKET_PAGE + 1 }, () => card) })).toBe(false);
  });

  it("gives nothing beside the named fields, at any depth", () => {
    const offer = { offerId: id(4), price, state: "waiting", madeAt: AT, settledAt: null, wineChanged: false };
    const enquiry = { enquiryId: id(3), listingId: id(2), side: "buying", listing: card, buyer: person, hidden: false, words: "Hello", askedAt: AT, chatId: null, offer };
    const bottle = { bottleId: id(1), sizeMl: 750, wine, vintageMissing: false, state: "ready", listingId: null };
    const { historyIds: _form, ...inList } = own;
    const more = { tenantId: id(7) };
    expect([good("enquiry", enquiry), good("bottle", bottle), good("mine", { rows: [{ ...card, own: inList }], next: null })]).toEqual([true, true, true]);
    for (const wrong of [{ ...enquiry, ...more }, { ...enquiry, offer: { ...offer, ...more } }, { ...enquiry, buyer: { ...person, ...more } }]) expect(good("enquiry", wrong)).toBe(false);
    expect(good("bottle", { ...bottle, ...more })).toBe(false);
    expect(good("listing", { ...listing, own: { ...own, ...more } })).toBe(false);
    expect(good("mine", { rows: [{ ...card, own: { ...inList, ...more } }], next: null })).toBe(false);
  });

  it("says when an offer was settled, and only then", () => {
    const offer = { offerId: id(4), price, state: "waiting", madeAt: AT, settledAt: null, wineChanged: false };
    const enquiry = { enquiryId: id(3), listingId: id(2), side: "selling", listing: card, buyer: person, hidden: false, words: "Hello", askedAt: AT, chatId: id(5), offer };
    expect(good("enquiry", enquiry)).toBe(true);
    expect(good("enquiry", { ...enquiry, chatId: null })).toBe(true);
    expect(good("enquiry", { ...enquiry, listing: null, offer: null })).toBe(true);
    expect(good("enquiry", { ...enquiry, offer: { ...offer, settledAt: AT } })).toBe(false);
    expect(good("enquiry", { ...enquiry, offer: { ...offer, state: "accepted" } })).toBe(false);
    expect(good("enquiry", { ...enquiry, offer: { ...offer, state: "accepted", settledAt: AT } })).toBe(true);
  });

  it("marks only an offer that was accepted as one for another year", () => {
    const offer = { offerId: id(4), price, state: "accepted", madeAt: AT, settledAt: AT, wineChanged: true };
    const enquiry = { enquiryId: id(3), listingId: id(2), side: "buying", listing: card, buyer: person, hidden: false, words: "Hello", askedAt: AT, chatId: id(5), offer };
    expect(good("enquiry", enquiry)).toBe(true);
    expect(good("enquiry", { ...enquiry, offer: { ...offer, state: "waiting", settledAt: null } })).toBe(false);
  });

  it("gives a hidden enquiry without its words, and to the buyer alone", () => {
    const enquiry = { enquiryId: id(3), listingId: id(2), side: "buying", listing: card, buyer: person, hidden: true, words: null, askedAt: AT, chatId: null, offer: null };
    expect(good("enquiry", enquiry)).toBe(true);
    for (const change of [{ words: "Hello" }, { hidden: false }, { side: "selling" }]) expect(good("enquiry", { ...enquiry, ...change })).toBe(false);
  });

  it("offers a bottle for listing only with its wine, and names the listing it has", () => {
    const bottle = { bottleId: id(1), sizeMl: 750, wine, vintageMissing: false, state: "ready", listingId: null };
    expect(good("bottle", bottle)).toBe(true);
    expect(good("bottle", { ...bottle, wine: null })).toBe(false);
    expect(good("bottle", { ...bottle, wine: null, state: "wine_needed" })).toBe(true);
    expect(good("bottle", { ...bottle, state: "listed" })).toBe(false);
    expect(good("bottle", { ...bottle, state: "listed", listingId: id(2) })).toBe(true);
    expect(good("bottle", { ...bottle, listingId: id(2) })).toBe(false);
    expect(good("bottle", { ...bottle, vintageMissing: true })).toBe(false);
    expect(good("bottle", { ...bottle, wine: { ...wine, editionId: null, vintage: null }, vintageMissing: true })).toBe(true);
    expect(good("bottle", { ...bottle, wine: null, state: "wine_needed", vintageMissing: true })).toBe(false);
  });

  it("names the account a read was made for", () => {
    const answer = { version: 1, accountId: id(8), view: "browse", body: { rows: [card], next: null } };
    expect(marketViewAnswerSchema("browse").safeParse(answer).success).toBe(true);
    expect(marketViewAnswerSchema("mine").safeParse(answer).success).toBe(false);
    for (const wrong of [{ accountId: undefined }, { version: 2 }, { view: "mine" }, { extra: 1 }]) {
      expect(marketViewAnswerSchema("browse").safeParse({ ...answer, ...wrong }).success).toBe(false);
    }
  });
});

describe("what Market never does", () => {
  const MONEY = /pay|paid|checkout|cart|basket|buy_|purchase|order|ship|deliver|dispatch|courier|fee|tax|vat|escrow|deposit|refund|invoice|charge|commission/i;

  it("has no field, command or state for taking money or sending a bottle", () => {
    const names = [marketRequestSchema, marketResultSchema, marketQuerySchema, ...Object.values(MARKET_VIEWS)].flatMap((schema) => [...namesIn(schema)]);
    // The walk reaches the deepest names, so an empty list below means something.
    expect(names).toEqual(expect.arrayContaining(["amountMinor", "taken_down", "settledAt", "bottle_gone", "historyIds", "wine_needed", "EUR"]));
    expect(names.filter((name) => MONEY.test(name))).toEqual([]);
    expect(Object.keys(MARKET_REFUSALS).filter((name) => MONEY.test(name))).toEqual([]);
  });

  it("says so to both sides, and nowhere suggests a value", () => {
    expect(MARKET_TERMS.words).toMatch(/^The seller handles the sale\./);
    expect(MARKET_TERMS.words).toMatch(/Terroir takes no money, holds no bottle and sends nothing\.$/);
    for (const text of [MARKET_TERMS.words, ...Object.values(MARKET_REFUSALS).map(({ message }) => message)]) {
      expect(text).not.toMatch(MONEY);
      expect(text).not.toMatch(/worth|value|valuation|market price|bargain|deal/i);
    }
  });
});

describe("refusals and limits", () => {
  it("says each refusal in plain sentences, and never that there is a block", () => {
    for (const [code, { status, message }] of Object.entries(MARKET_REFUSALS)) {
      expect(message, code).toMatch(/^[A-Z][^_]+\.$/);
      expect(message, code).not.toMatch(/block|scope|tenant|actor|grant|[A-Z]{3}/);
      expect(status, code).toBeGreaterThanOrEqual(400);
      expect(status, code).toBeLessThan(500);
    }
    const { MARKET_NOT_FOUND, MARKET_REQUEST_INVALID, MARKET_KEY_CONFLICT, SAFETY_SLOW_DOWN } = MARKET_REFUSALS;
    expect([MARKET_NOT_FOUND, MARKET_REQUEST_INVALID, MARKET_KEY_CONFLICT, SAFETY_SLOW_DOWN].map(({ status }) => status)).toEqual([404, 400, 409, 429]);
    expect([isMarketRefusal("MARKET_NOT_FOUND"), isMarketRefusal("toString"), isMarketRefusal("SAFETY_CASE_CHANGED")]).toEqual([true, false, false]);
  });

  it("knows every refusal that Safety gives a person who may not act", () => {
    const may = { signedIn: true, joined: true, ageConfirmed: true, consented: true, suspended: false, switchedOn: true, underAllowance: true };
    const codes = (Object.keys(may) as (keyof typeof may)[]).map((fact) => actRefusal({ ...may, [fact]: !may[fact] }));
    expect(codes).not.toContain(null);
    for (const code of codes) expect(isMarketRefusal(code!), code!).toBe(true);
  });

  it("limits every command that adds or shows something, never one that takes back, and writes only kinds that can be reported", () => {
    expect(commands.map(({ kind }) => kind).filter((kind) => !(kind in MARKET_ACTS))).toEqual(["end_listing", "end_listing", "withdraw_offer", "decline_offer"]);
    const uses = Object.entries(MARKET_ACTS).map(([command, { action }]) => `${command}: ${action}`);
    expect(uses).toEqual([
      "create_listing: listing", "change_listing: listing", "reopen_listing: listing", "enquire: enquiry", "make_offer: offer", "answer_enquiry: answer", "accept_offer: answer",
    ]);
    for (const { action, kind } of Object.values(MARKET_ACTS)) {
      expect(MARKET_HOURLY_ALLOWANCES[action]).toBeGreaterThan(0);
      expect(action).toMatch(/^[a-z][a-z_]{2,40}$/);
      expect(reportableKindSchema.safeParse(kind).success).toBe(true);
    }
  });
});
