// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MARKET_REFUSALS, MARKET_TERMS, marketRequestSchema } from "@/domains/pilot/market/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100", SERVER_KEY = "synthetic-server-key";
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const [listingId, bottleId, enquiryId, offerId, chatId, memberId, buyerId, wineId, operationKey, third] =
  ["a1", "a2", "a3", "a4", "a5", "b1", "b2", "c1", "e1", "f3"].map((end) => `00000000-0000-4000-8000-0000000000${end}`);

const raise = (message: string, code = "42501", status = 403) => () => Response.json({ code, message, details: null, hint: null }, { status });
const says = (value: unknown) => () => Response.json(value);
const missing = (name: string) => raise(`Could not find the function public.${name}`, "PGRST202", 404);
const asked = () => calls.map(({ what }) => what);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, ...await response.json() as object };
};
const get = async (query: string) => told(await GET(new Request(`${ORIGIN}/api/pilot/market${query}`)));
const send = (body: BodyInit, headers: Record<string, string> = { Origin: ORIGIN }) => POST(new Request(`${ORIGIN}/api/pilot/market`, { method: "POST", headers, body, duplex: "half" } as RequestInit));
const written = (command: object, more: object = {}) => JSON.stringify({ version: 1, accountId: alice.id, operationKey, command, ...more });
const post = async (command: object, more?: object) => told(await send(written(command, more)));
const signIn = async () => (await signInAs(alice)).access;

const at = "2026-12-28T10:00:00.000000Z", price = { amountMinor: "18000", currency: "EUR" }, terms = MARKET_TERMS.version;
const details = { price, note: "Kept lying down.", historyIds: [] };
const enquire = { kind: "enquire", listingId, words: "Is it still there?" };
const UNSURE = "We don't know if this went through. Try again in a moment.";
const NOTHING = expect.stringContaining("this try changed nothing") as string;
const INVALID = { status: 400, code: "MARKET_REQUEST_INVALID", message: "Something in this request isn't right." };

const person = (id: string, handle: string) => ({ state: "member", memberId: id, handle, displayName: "Sample Member" });
const card = {
  listingId, sizeMl: 750, price, wine: { wineId, editionId: null, producer: "Clos Exemple", name: "Les Terrasses", vintage: null, style: null },
  seller: person(memberId, "seller_sample"), state: "open", listedAt: at, expiresAt: at, bottleGone: false,
};
const own = { bottleId, hidden: false, outcome: null, enquiries: 1, waitingOffers: 0, acceptedOfferId: null };
const enquiry = { enquiryId, listingId, side: "buying", listing: card, buyer: person(buyerId, "buyer_sample"), hidden: false, words: "Hello", askedAt: at, chatId: null, offer: null };
const bodies = {
  browse: { rows: [card], next: "next page" },
  listing: { ...card, listingVersion: 1, note: null, history: [], own: null, enquiryId: null },
  mine: { rows: [{ ...card, own }], next: null },
  enquiries: { rows: [enquiry], next: null },
  enquiry,
  bottle: { bottleId, sizeMl: 750, wine: card.wine, vintageMissing: false, state: "ready", listingId: null },
};

beforeEach(() => {
  resetFakeAuth();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVER_KEY);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("what a person does in Market", () => {
  it.each([
    ["save_listing", { kind: "create_listing", bottleId, wine: { wineId: bottleId, editionId: null }, ...details }, { bottleId, listingId, listingVersion: 1, expiresAt: at }],
    ["save_listing", { kind: "change_listing", listingId, seenVersion: 1, ...details }, { listingId, listingVersion: 2, expiresAt: at }],
    ["end_listing", { kind: "end_listing", listingId, outcome: "finished", acceptedOfferId: offerId }, { listingId }],
    ["end_listing", { kind: "reopen_listing", listingId, acceptedOfferId: offerId }, { listingId }],
    ["send_enquiry", enquire, { listingId, enquiryId }],
    ["answer_enquiry", { kind: "answer_enquiry", enquiryId }, { enquiryId, chatId }],
    ["make_offer", { kind: "make_offer", enquiryId, seenVersion: 1, price, terms }, { enquiryId, offerId }],
    ["settle_offer", { kind: "withdraw_offer", offerId }, { offerId }],
    ["settle_offer", { kind: "accept_offer", offerId, terms }, { offerId, chatId }],
    ["settle_offer", { kind: "decline_offer", offerId }, { offerId }],
  ])("goes whole to %s, with their token and their key: $kind", async (fn, command, more) => {
    const token = await signIn(), name = rpc(fn), answer = { version: 1, operationKey, replayed: false, kind: command.kind, ...more };
    replies.set(name, says(answer));
    expect(await post(command)).toEqual({ status: 200, ...answer });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [name, token]]);
    expect(calls[1].body).toEqual({ p_operation_key: operationKey, p_command: command });
    // An answer to another request is no answer.
    const about = (["bottleId", "listingId", "enquiryId", "offerId"] as const).filter((key) => key in command);
    for (const wrong of [{ ...answer, operationKey: third }, { ...answer, kind: "elsewhere" }, ...about.map((key) => ({ ...answer, [key]: third }))]) {
      replies.set(name, says(wrong));
      expect(await post(command)).toMatchObject({ status: 503, code: "MARKET_UNCONFIRMED", message: UNSURE });
    }
    // Someone else signed in since the page was opened: nothing of theirs is touched.
    calls.length = 0;
    expect(await post(command, { accountId: third })).toEqual({ status: 409, code: "ACCOUNT_CHANGED", message: MARKET_REFUSALS.ACCOUNT_CHANGED.message });
    expect(asked()).toEqual(["GET user"]);
    replies.set(name, missing(fn));
    expect(await post(command)).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(name, () => Response.json({ code: "PGRST202", message: "Could not find the function", details: null, hint: `Perhaps you meant to call the function public.${fn}(p_key)` }, { status: 404 }));
    expect(await post(command)).toMatchObject({ status: 503, code: "MARKET_UNAVAILABLE", message: NOTHING });
  });

  it("keeps the words of every refusal", async () => {
    await signIn();
    for (const [code, { status, message }] of Object.entries(MARKET_REFUSALS)) {
      replies.set(rpc("send_enquiry"), raise(code));
      expect(await post(enquire)).toEqual({ status, code, message });
    }
  });

  it("says that nothing changed only when that is sure", async () => {
    await signIn();
    replies.set(rpc("send_enquiry"), raise("deadlock detected", "40P01", 500));
    expect(await post(enquire)).toMatchObject({ status: 503, code: "MARKET_UNAVAILABLE", message: NOTHING });
    for (const unsure of [raise("canceling statement", "57014", 500), raise("something nobody named", "P0001", 400)]) {
      replies.set(rpc("send_enquiry"), unsure);
      expect(await post(enquire)).toMatchObject({ status: 503, code: "MARKET_UNCONFIRMED", message: UNSURE });
    }
  });

  it("asks nothing of the database for a visitor, another site or a broken request", async () => {
    expect(await post(enquire)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    for (const headers of [{ Origin: "https://elsewhere.example" }, { Origin: "null" }, {}] as Record<string, string>[]) expect(await told(await send(written(enquire), headers))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    for (const command of [{ kind: "pay" }, { ...enquire, words: " " }, { ...enquire, memberId }, { kind: "toString" }, { kind: "create_listing", bottleId, wine: { wineId: bottleId, editionId: null }, ...details, price: { amountMinor: "1.5", currency: "EUR" } }]) {
      expect(await post(command)).toMatchObject({ status: 400, code: "MARKET_REQUEST_INVALID" });
    }
    for (const body of ["", "{", "[]", written(enquire).padEnd(16385)]) expect(await told(await send(body))).toMatchObject({ status: 400, code: "MARKET_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });

  it("takes the longest listing there can be, with every letter of the note escaped", async () => {
    await signIn();
    const historyIds = Array.from({ length: 20 }, (_, index) => `${third.slice(0, -2)}${10 + index}`);
    const command = { kind: "change_listing", listingId, seenVersion: Number.MAX_SAFE_INTEGER, price: { amountMinor: "9".repeat(12), currency: "EUR" }, note: "é".repeat(1000), historyIds };
    const body = written(command).replaceAll("é", "\\u00e9");
    expect(marketRequestSchema.safeParse(JSON.parse(body)).error).toBeUndefined();
    replies.set(rpc("save_listing"), raise("MARKET_HISTORY_CHANGED"));
    expect(await told(await send(body))).toMatchObject({ status: 409, code: "MARKET_HISTORY_CHANGED" });
    expect(calls.at(-1)?.body).toEqual({ p_operation_key: operationKey, p_command: command });
  });

  it("gives up on a body that never ends, before it calls anything", async () => {
    await signIn();
    vi.useFakeTimers();
    try {
      const answer = send(new ReadableStream({ start: (stream) => { stream.enqueue(new TextEncoder().encode("{")); } }));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await told(await answer)).toMatchObject({ status: 408, code: "REQUEST_TIMEOUT" });
    } finally { vi.useRealTimers(); }
    expect(calls).toEqual([]);
  });
});

describe("reading Market", () => {
  /** What the database answers: member_internal.safety_answer puts the account and the view around the body. */
  const seen = (view: string, body: object, accountId = alice.id) => says({ version: 1, accountId, view, body });
  const READS = [
    ["browse", "?view=browse", "read_listings", { p_wine: null, p_seller: null, p_after: null }],
    ["browse", `?view=browse&wineId=${wineId}&sellerId=${memberId}&after=next%20page`, "read_listings", { p_wine: wineId, p_seller: memberId, p_after: "next page" }],
    ["listing", `?view=listing&id=${listingId}`, "read_listing", { p_listing: listingId }],
    ["mine", "?view=mine&after=next", "read_my_listings", { p_after: "next" }],
    ["enquiries", `?view=enquiries&side=buying&listingId=${listingId}`, "read_enquiries", { p_side: "buying", p_listing: listingId, p_after: null }],
    ["enquiry", `?view=enquiry&id=${enquiryId}`, "read_enquiry", { p_enquiry: enquiryId }],
    ["bottle", `?view=bottle&id=${bottleId}`, "read_bottle_to_list", { p_bottle: bottleId }],
  ] as const;

  it.each(READS)("answers under the reader's own token, and never with the server's key: %s %s", async (view, query, fn, args) => {
    const token = await signIn();
    replies.set(rpc(fn), seen(view, bodies[view]));
    expect(await get(query)).toEqual({ status: 200, version: 1, accountId: alice.id, view, body: bodies[view] });
    expect(calls.at(-1)).toMatchObject({ what: rpc(fn), token, body: args });
    expect(calls.map((call) => call.token)).not.toContain(SERVER_KEY);
    // More than the port allows, such as what the bottle cost, never reaches a screen.
    replies.set(rpc(fn), seen(view, { ...bodies[view], cost: price }));
    expect(await get(query)).toMatchObject({ status: 503 });
    // Nor does an answer for somebody else, or one without its account.
    replies.set(rpc(fn), seen(view, bodies[view], third));
    expect(await get(query)).toMatchObject({ status: 503 });
    replies.set(rpc(fn), says(bodies[view]));
    expect(await get(query)).toMatchObject({ status: 503 });
    replies.set(rpc(fn), missing(fn));
    expect(await get(query)).toMatchObject({ status: 503, code: "not_ready" });
  });

  it("doesn't take one thing for another", async () => {
    await signIn();
    for (const [fn, body, query] of [
      ["read_listing", { ...bodies.listing, listingId: third }, `?view=listing&id=${listingId}`],
      ["read_enquiry", { ...enquiry, enquiryId: third }, `?view=enquiry&id=${enquiryId}`],
      ["read_bottle_to_list", { ...bodies.bottle, bottleId: third }, `?view=bottle&id=${bottleId}`],
      ["read_enquiries", bodies.enquiries, "?view=enquiries&side=selling"],
      ["read_enquiries", bodies.enquiries, `?view=enquiries&side=buying&listingId=${third}`],
    ] as const) {
      replies.set(rpc(fn), seen(new URLSearchParams(query).get("view")!, body));
      expect(await get(query), query).toMatchObject({ status: 503 });
    }
  });

  it("has nothing for a visitor, and asks the database nothing", async () => {
    for (const [, query] of READS) expect(await get(query)).toEqual({ status: 401, code: "SETUP_AUTH_REQUIRED", message: MARKET_REFUSALS.SETUP_AUTH_REQUIRED.message });
    expect(calls).toEqual([]);
  });

  it("passes on what the database refuses, in words for a read", async () => {
    await signIn();
    for (const code of ["PEOPLE_NOT_JOINED", "PEOPLE_AGE_NEEDED", "SETUP_ACTOR_DISABLED"]) {
      replies.set(rpc("read_listings"), raise(code));
      expect(await get("?view=browse")).toEqual({ status: 403, code, message: expect.not.stringContaining("saved") });
    }
    replies.set(rpc("read_bottle_to_list"), raise("SAFETY_NOT_OPEN"));
    expect(await get(`?view=bottle&id=${bottleId}`)).toEqual({ status: 403, code: "SAFETY_NOT_OPEN", message: MARKET_REFUSALS.SAFETY_NOT_OPEN.message });
    replies.set(rpc("read_listings"), raise("MARKET_REQUEST_INVALID", "22023", 400));
    expect(await get("?view=browse&after=x")).toEqual(INVALID);
    replies.set(rpc("read_listing"), raise("MARKET_NOT_FOUND"));
    expect(await get(`?view=listing&id=${listingId}`)).toEqual({ status: 404, code: "MARKET_NOT_FOUND", message: MARKET_REFUSALS.MARKET_NOT_FOUND.message });
  });

  it.each(["", "?view=toString", "?view=listing", "?view=listing&id=1", `?view=listing&id=${listingId}&id=${third}`, "?view=mine&extra=1", "?view=browse&after=", "?view=browse&after=next%00", "?view=mine&after=%00", "?view=enquiries&side=buying&after=next%00", "?view=enquiries", "?view=mine&after=a&after=b"])(
    "is refused when no screen asks it: %s", async (query) => {
      await signIn();
      expect(await get(query)).toEqual(INVALID);
      expect(calls).toEqual([]);
    });
});
