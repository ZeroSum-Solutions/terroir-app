// @vitest-environment node
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { REVIEWS_REFUSALS, reviewsRequestSchema } from "@/domains/pilot/reviews/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { setAgeCookie } from "@/lib/pilot/age-cookie";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100", SERVER_KEY = "synthetic-server-key";
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const [WRITE, READ, RECORDS, PUBLIC, ME] = ["write_wine_review", "read_wine_reviews", "read_wine_review_records", "public_wine_reviews", "read_my_membership"].map(rpc);
const [reviewId, wineId, editionId, memberId, operationKey, third, priceId] = ["a1", "a2", "a3", "b1", "e1", "c3", "d1"].map((end) => `00000000-0000-4000-8000-0000000000${end}`);

const raise = (message: string, code = "42501", status = 403) => () => Response.json({ code, message, details: null, hint: null }, { status });
const says = (value: unknown) => () => Response.json(value);
const missing = (name: string) => raise(`Could not find the function public.${name}`, "PGRST202", 404);
const asked = () => calls.map(({ what }) => what);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, ...await response.json() as object };
};
const get = async (query: string, cookie = "") => told(await GET(new Request(`${ORIGIN}/api/pilot/reviews${query}`, { headers: cookie ? { cookie } : {} })));
const send = (body: BodyInit, headers: Record<string, string> = { Origin: ORIGIN }) => POST(new Request(`${ORIGIN}/api/pilot/reviews`, { method: "POST", headers, body, duplex: "half" } as RequestInit));
const written = (command: object, more: object = {}) => JSON.stringify({ version: 1, accountId: alice.id, operationKey, command, ...more });
const post = async (command: object, more?: object) => told(await send(written(command, more)));
const signIn = async () => (await signInAs(alice)).access;
function saidYes(): string {
  const response = NextResponse.json({});
  expect(setAgeCookie(response)).toBe(true);
  return response.headers.getSetCookie()[0].split(";")[0];
}

const at = "2026-12-28T10:00:00.000000Z";
const write = { kind: "write_review", wineId, editionId, halfStars: 9, text: "Cherry and smoke.", audience: "everyone" };
const addPrice = { kind: "add_price", wineId, editionId: null, price: { amountMinor: "4200", currency: "EUR" }, shop: "Example Cellars", seenOn: "2026-12-20" };
const saved = { version: 1, operationKey, replayed: false, outcome: "done" };
const UNSURE = "We don't know if this went through. Try again in a moment.";
const NOTHING = expect.stringContaining("this try changed nothing") as string;

const row = {
  reviewId, editionId, vintage: 2018, halfStars: 9, text: "Cherry and smoke.", writtenAt: at, changedAt: null, byProducer: false,
  author: { state: "member", memberId, handle: "alice_example", displayName: "Alice Example" }, own: null,
};
const range = { currency: "EUR", low: "3950", high: "4200", count: 2 };
const bodies = {
  reviews: { wineId, editionId: null, rating: { count: 6, average: 4.4 }, mine: null, rows: [row], next: "next page" },
  prices: { wineId, editionId: null, ranges: [{ editionId, vintage: 2018, ...range }], rows: [{ priceId, editionId, vintage: 2018, price: addPrice.price, shop: "Example Cellars", seenOn: "2026-12-20", own: false }], next: null },
  person: { memberId, rows: [{ ...row, wine: null }], next: null },
  totals: { rows: [{ wineId, rating: { count: 1, average: null }, prices: [range] }] },
  records: {
    rows: [
      { kind: "review", reviewId, wineId, editionId, wine: null, hidden: false, halfStars: 9, text: "Cherry and smoke.", audience: "only_me", writtenAt: at, changedAt: at, current: true },
      { kind: "earlier_version", reviewId, halfStars: 8, text: null, at },
      { kind: "price", priceId, wineId, editionId: null, wine: null, hidden: true, price: addPrice.price, shop: "Example Cellars", seenOn: "2026-12-20", addedAt: at },
    ],
    next: "next page",
  },
};
const whole = (view: keyof typeof bodies, more: object = {}) => ({ version: 1, accountId: alice.id as string | null, view, body: bodies[view], ...more });
const membership = (more: object) => ({ version: 1, view: "me", accountId: alice.id, ...more });
const joined = (ageConfirmed: boolean) => replies.set(ME, says(membership({
  state: "joined", marked: false, tenantId: third, profile: { memberId, handle: "alice_example", displayName: "Alice Example", audience: "members", profileVersion: 1 }, ageConfirmed, consent: "given",
})));

beforeEach(() => {
  resetFakeAuth();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVER_KEY);
  vi.stubEnv("TERROIR_AGE_COOKIE_SECRET", "a synthetic secret of enough length");
  vi.spyOn(console, "error").mockImplementation(() => {});
  replies.set(ME, says(membership({ state: "not_joined", marked: false })));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("what a person writes about a wine", () => {
  it.each([
    ["write_wine_review", write, { reviewId }],
    ["write_wine_review", { kind: "delete_review", reviewId }, { reviewId }],
    ["write_wine_price", addPrice, { priceId }],
    ["write_wine_price", { kind: "delete_price", priceId }, { priceId }],
  ])("goes whole to %s, with their token and their key: $kind", async (fn, command, more) => {
    const token = await signIn(), name = rpc(fn), answer = { ...saved, kind: command.kind, ...more };
    replies.set(name, says(answer));
    expect(await post(command)).toEqual({ status: 200, ...answer });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [name, token]]);
    expect(calls[1].body).toEqual({ p_operation_key: operationKey, p_command: command });
    // An answer to another request is no answer. Only a new one can't know its id beforehand.
    const other = "reviewId" in more ? { reviewId: third } : { priceId: third };
    for (const wrong of [{ ...answer, operationKey: third }, { ...answer, kind: "elsewhere" }, ...(command.kind.startsWith("delete") ? [{ ...answer, ...other }] : [])]) {
      replies.set(name, says(wrong));
      expect(await post(command)).toMatchObject({ status: 503, code: "REVIEWS_UNCONFIRMED", message: UNSURE });
    }
    // Someone else signed in since the page was opened: nothing of theirs is touched.
    calls.length = 0;
    expect(await post(command, { accountId: third })).toEqual({ status: 409, code: "ACCOUNT_CHANGED", message: REVIEWS_REFUSALS.ACCOUNT_CHANGED.message });
    expect(asked()).toEqual(["GET user"]);
    replies.set(name, missing(fn));
    expect(await post(command)).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(name, () => Response.json({ code: "PGRST202", message: "Could not find the function", details: null, hint: `Perhaps you meant to call the function public.${fn}(p_key)` }, { status: 404 }));
    expect(await post(command)).toMatchObject({ status: 503, code: "REVIEWS_UNAVAILABLE", message: NOTHING });
  });

  it("keeps the words of a refusal, its own and those of People", async () => {
    await signIn();
    for (const [code, { status, message }] of Object.entries(REVIEWS_REFUSALS)) {
      replies.set(WRITE, raise(code));
      expect(await post(write)).toEqual({ status, code, message });
    }
    replies.set(WRITE, raise("PEOPLE_NOT_FOUND"));
    expect(await post(write)).toMatchObject({ status: 404, message: PEOPLE_REFUSALS.PEOPLE_NOT_FOUND.message });
  });

  it("says that nothing changed only when that is sure", async () => {
    await signIn();
    replies.set(WRITE, raise("deadlock detected", "40P01", 500));
    expect(await post(write)).toMatchObject({ status: 503, code: "REVIEWS_UNAVAILABLE", message: NOTHING });
    for (const unsure of [raise("canceling statement", "57014", 500), raise("something nobody named", "P0001", 400)]) {
      replies.set(WRITE, unsure);
      expect(await post(write)).toMatchObject({ status: 503, code: "REVIEWS_UNCONFIRMED", message: UNSURE });
    }
  });

  it("asks nothing of the database for a visitor, another site or a broken request", async () => {
    expect(await post(write)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    for (const headers of [{ Origin: "https://elsewhere.example" }, {}] as Record<string, string>[]) expect(await told(await send(written(write), headers))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    for (const command of [{ kind: "write_review" }, { ...write, actorId: third }, { ...write, halfStars: 4.5 }, { ...write, text: " " }, { ...addPrice, price: { amountMinor: "0", currency: "EUR" } }, { ...addPrice, seenOn: "2026-02-30" }, { kind: "toString" }]) {
      expect(await post(command)).toMatchObject({ status: 400, code: "REVIEWS_REQUEST_INVALID" });
    }
    for (const body of [written(write).padEnd(16385), "{"]) expect(await told(await send(body))).toMatchObject({ status: 400, code: "REVIEWS_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });

  it("takes the longest review there can be, with every letter escaped", async () => {
    await signIn();
    const command = { ...write, text: "🍷".repeat(1000) };
    const body = written(command).replace(/"([^"]*)"/gu, (_, inside: string) => `"${Array.from({ length: inside.length }, (_unit, index) => `\\u${inside.charCodeAt(index).toString(16).padStart(4, "0")}`).join("")}"`);
    expect(reviewsRequestSchema.safeParse(JSON.parse(body)).error).toBeUndefined();
    expect(body.length).toBeGreaterThan(13_000);
    replies.set(WRITE, says({ ...saved, kind: "write_review", reviewId }));
    expect(await told(await send(body))).toMatchObject({ status: 200 });
    expect(calls.at(-1)?.body).toEqual({ p_operation_key: operationKey, p_command: command });
  });
});

describe("reading reviews and prices", () => {
  const READS = [
    ["reviews", `?view=reviews&wineId=${wineId}`, { view: "reviews", wineId }],
    ["reviews", `?view=reviews&wineId=${wineId}&editionId=${editionId}&after=next%20page`, { view: "reviews", wineId, editionId, after: "next page" }],
    ["prices", `?view=prices&wineId=${wineId}`, { view: "prices", wineId }],
    ["person", `?view=person&memberId=${memberId}`, { view: "person", memberId }],
    ["totals", `?view=totals&wineIds=${wineId},${third}`, { view: "totals", wineIds: [wineId, third] }],
  ] as const;

  it.each(READS)("answers a member under their own token, and never with the server's key: %s %s", async (view, query, asks) => {
    const token = await signIn();
    joined(true);
    replies.set(READ, says(whole(view)));
    expect(await get(query)).toEqual({ status: 200, ...whole(view) });
    expect(calls.at(-1)).toMatchObject({ what: READ, token, body: { p_query: asks } });
    expect(calls.map((call) => call.token)).not.toContain(SERVER_KEY);
    // An answer for somebody else, for nobody, of another view, or with more in it than the port allows is no answer.
    for (const more of [{ accountId: third }, { accountId: null }, { view: "elsewhere" }, { body: { ...bodies[view], hidden: true } }]) {
      replies.set(READ, says(whole(view, more)));
      expect(await get(query)).toMatchObject({ status: 503 });
    }
    replies.set(READ, missing("read_wine_reviews"));
    expect(await get(query)).toMatchObject({ status: 503, code: "not_ready" });
  });

  it.each(READS)("answers a visitor after their age, and an account that has not joined with its own name on it: %s %s", async (view, query, asks) => {
    replies.set(PUBLIC, says(whole(view, { accountId: null })));
    expect(await get(query)).toMatchObject({ status: 403, code: "age_needed" });
    expect(calls).toEqual([]);
    expect(await get(query, saidYes())).toEqual({ status: 200, ...whole(view, { accountId: null }) });
    expect(calls).toEqual([expect.objectContaining({ what: PUBLIC, body: { p_query: asks } })]);
    await signIn();
    expect(await get(query, saidYes())).toEqual({ status: 200, ...whole(view) });
    expect(asked()).not.toContain(READ);
    // The public function knows nobody. One that names an account answered something else.
    replies.set(PUBLIC, says(whole(view)));
    expect(await get(query, saidYes())).toMatchObject({ status: 503 });
  });

  it("doesn't take one person, or a wine that nobody asked for, for another", async () => {
    replies.set(PUBLIC, says(whole("person", { accountId: null, body: { ...bodies.person, memberId: third } })));
    expect(await get(`?view=person&memberId=${memberId}`, saidYes())).toMatchObject({ status: 503 });
    replies.set(PUBLIC, says(whole("totals", { accountId: null })));
    expect(await get(`?view=totals&wineIds=${third}`, saidYes())).toMatchObject({ status: 503 });
    // A page that was merged answers for the one it became.
    replies.set(PUBLIC, says(whole("reviews", { accountId: null, body: { ...bodies.reviews, wineId: third } })));
    expect(await get(`?view=reviews&wineId=${wineId}`, saidYes())).toMatchObject({ status: 200 });
  });

  it("asks a member's age, whatever the browser said, and says nothing about saving when a read is refused", async () => {
    await signIn();
    joined(false);
    replies.set(READ, raise("PEOPLE_AGE_NEEDED"));
    expect(await get(READS[0][1], saidYes())).toMatchObject({ status: 403, code: "PEOPLE_AGE_NEEDED" });
    expect(asked()).not.toContain(PUBLIC);
    joined(true);
    replies.set(READ, raise("REVIEWS_REQUEST_INVALID"));
    expect(await get(READS[0][1])).toMatchObject({ status: 400, message: "Something in this request isn't right." });
    replies.set(READ, raise("REVIEWS_WINE_NOT_FOUND"));
    expect(await get(READS[0][1])).toMatchObject({ status: 404, code: "REVIEWS_WINE_NOT_FOUND" });
  });

  it.each([["", null], ["&after=next%20page", "next page"]])("gives a member their own reviews and prices for a copy, and asks nobody's age: %s", async (more, after) => {
    const query = `?view=records${more}`, token = await signIn();
    replies.set(RECORDS, says(whole("records")));
    expect(await get(query)).toEqual({ status: 200, ...whole("records") });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [RECORDS, token]]);
    expect(calls[1].body).toEqual({ p_after: after });
    for (const wrong of [{ accountId: third }, { accountId: null }, { view: "person" }, { body: { ...bodies.records, memberId } }]) {
      replies.set(RECORDS, says(whole("records", wrong)));
      expect(await get(query)).toMatchObject({ status: 503 });
    }
    replies.set(RECORDS, missing("read_wine_review_records"));
    expect(await get(query)).toMatchObject({ status: 503, code: "not_ready" });
  });

  it("has no copy for a visitor or for an account without a profile, and never asks as for a visitor instead", async () => {
    for (const cookie of ["", saidYes()]) expect(await get("?view=records", cookie)).toMatchObject({ status: 401, message: "Sign in again to continue." });
    expect(calls).toEqual([]);
    await signIn();
    for (const [code, status] of [["PEOPLE_NOT_JOINED", 403], ["SETUP_ACTOR_DISABLED", 403], ["SETUP_AUTH_REQUIRED", 401]] as const) {
      replies.set(RECORDS, raise(code));
      expect(await get("?view=records", saidYes())).toMatchObject({ status, code });
    }
    replies.set(RECORDS, raise("REVIEWS_REQUEST_INVALID", "22023", 400));
    expect(await get("?view=records&after=elsewhere")).toEqual({ status: 400, code: "REVIEWS_REQUEST_INVALID", message: "Something in this request isn't right." });
    expect(new Set(asked())).toEqual(new Set(["GET user", RECORDS]));
    // Nobody knows who this is while Auth is down. That is no reason to sign in again.
    replies.set("GET user", () => Response.json({ message: "down" }, { status: 500 }));
    expect(await get("?view=records")).toMatchObject({ status: 503, message: "We can't show this right now. Try again in a moment." });
  });

  const many = Array.from({ length: 21 }, (_, index) => `${wineId.slice(0, -2)}${10 + index}`).join(",");
  it.each(["", "?view=toString", "?view=reviews", "?view=reviews&wineId=1", `?view=reviews&wineId=${wineId}&wineId=${third}`, `?view=reviews&wineId=${wineId}&accountId=1`, `?view=prices&wineId=${wineId}&after=`, `?view=reviews&wineId=${wineId}&after=next%00`, `?view=person&memberId=${third}&after=%00`, `?view=records&memberId=${third}`, "?view=records&after=%00",
    "?view=totals", "?view=totals&wineIds=", `?view=totals&wineIds=${wineId},${wineId}`, `?view=totals&wineIds=${many}`, `?view=totals&wineIds=${wineId}&wineIds=${third}`])("is refused when no screen asks it: %s", async (query) => {
    await signIn();
    expect(await get(query, saidYes())).toEqual({ status: 400, code: "REVIEWS_REQUEST_INVALID", message: "Something in this request isn't right." });
    expect(calls).toEqual([]);
  });
});
