// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OWN_BOTTLES, ownBottleId } from "@/domains/pilot/market/fake-market";
import { MARKET_VIEWS, marketResultSchema, marketViewAnswerSchema, type MarketCommand, type MarketQuery } from "@/domains/pilot/market/port";
import { commandMarket, readMarket } from "./market-http";
import { GET, POST } from "./route";

const ORIGIN = "http://127.0.0.1:3140";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ana, bo] = [uuid(91), uuid(92)];
const state = vi.hoisted(() => ({ on: true, signedIn: null as string | null, authIsDown: false }));
const noted = vi.hoisted(() => vi.fn());
vi.mock("@/lib/observability/note-failure", () => ({ noteFailure: noted }));
vi.mock("@/lib/pilot/fakes", () => ({ pilotFakesOn: () => state.on }));
vi.mock("@/lib/pilot/public-read", () => ({
  openAccountReader: async () => state.authIsDown ? Response.json({ message: "We can't show this right now." }, { status: 503 }) : state.signedIn === null ? Response.json({ message: "Sign in again to continue." }, { status: 401 }) : { accountId: state.signedIn, read: async () => { throw new Error("Nothing here reads the database."); } },
}));

const get = (query: string) => GET(new Request(`${ORIGIN}/api/pilot/market?${query}`));
const send = (body: string, origin: string | null = ORIGIN) => POST(new Request(`${ORIGIN}/api/pilot/market`, { method: "POST", body, headers: origin === null ? {} : { Origin: origin } }));
const run = (command: MarketCommand, accountId = state.signedIn!) => send(JSON.stringify({ version: 1, accountId, operationKey: crypto.randomUUID(), command }));
async function told(response: Response) {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, ...await response.json() as object };
}
async function read<Q extends MarketQuery>(query: Q) {
  const response = await get(new URLSearchParams(query as Record<string, string>).toString());
  expect(response.headers.get("cache-control")).toBe("no-store");
  const answer = marketViewAnswerSchema(query.view).parse(await response.json());
  expect(answer.accountId).toBe(state.signedIn);
  return MARKET_VIEWS[query.view].parse(answer.body) as never as (typeof MARKET_VIEWS)[Q["view"]]["_output"];
}

beforeEach(() => {
  Object.assign(state, { on: true, signedIn: ana, authIsDown: false });
  noted.mockClear();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("the Market route", () => {
  it("is not ready without the fakes switch, whoever asks", async () => {
    state.on = false;
    for (const response of [await get("view=browse"), await run({ kind: "enquire", listingId: uuid(1), words: "Hello" })]) {
      expect(await told(response)).toMatchObject({ status: 503, code: "not_ready" });
    }
  });

  it("loads the invented market for no other way in either", async () => {
    state.on = false;
    const command = { version: 1, accountId: ana, operationKey: uuid(1), command: { kind: "end_listing", listingId: uuid(2), outcome: "finished" } };
    for (const response of [
      await readMarket(new Request(`${ORIGIN}/api/pilot/market?view=browse`)),
      await commandMarket(new Request(`${ORIGIN}/api/pilot/market`, { method: "POST", body: JSON.stringify(command), headers: { Origin: ORIGIN } })),
    ]) expect(await told(response)).toMatchObject({ status: 503, code: "not_ready" });
  });

  it("answers only signed-in people, and only this app's own pages for a command", async () => {
    const command = JSON.stringify({ version: 1, accountId: ana, operationKey: uuid(1), command: { kind: "end_listing", listingId: uuid(2), outcome: "finished" } });
    for (const origin of [null, "null", "https://elsewhere.example"]) expect(await told(await send(command, origin))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    state.signedIn = null;
    expect((await get("view=browse")).status).toBe(401);
    expect((await send(command)).status).toBe(401);
  });

  it("refuses a query or a body that isn't one of the port's", async () => {
    for (const query of ["", "view=everything", "view=mine&view=mine", "view=mine&extra=1", "view=listing", "view=browse&after="]) {
      expect(await told(await get(query)), query).toMatchObject({ status: 400, code: "MARKET_REQUEST_INVALID" });
    }
    for (const body of ["", "{", "[]", "{}", JSON.stringify({ version: 1, accountId: ana, operationKey: uuid(1), command: { kind: "pay" } })]) {
      expect(await told(await send(body)), body.slice(0, 20)).toMatchObject({ status: 400, code: "MARKET_REQUEST_INVALID" });
    }
    const right = JSON.stringify({ version: 1, accountId: ana, operationKey: uuid(1), command: { kind: "end_listing", listingId: uuid(2), outcome: "finished" } });
    expect(await told(await send(right.padEnd(16_384)))).toMatchObject({ status: 404 });
    expect(await told(await send(right.padEnd(16_385)))).toMatchObject({ status: 400, code: "MARKET_REQUEST_INVALID" });
    expect(noted).not.toHaveBeenCalled();
  });

  it("gives a refusal its status and words, and stops a page of somebody else's account", async () => {
    expect(await told(await get(`view=listing&id=${uuid(1)}`))).toMatchObject({ status: 404, code: "MARKET_NOT_FOUND" });
    expect(await told(await run({ kind: "enquire", listingId: uuid(1), words: "Hello" }, bo))).toMatchObject({ status: 409, code: "ACCOUNT_CHANGED" });
  });

  it("says that nobody knows when the market itself fails", async () => {
    const market = await import("@/domains/pilot/market/fake-market");
    vi.spyOn(market, "inventedMarket").mockRejectedValue(new Error("Broken"));
    expect(await told(await get("view=mine"))).toMatchObject({ status: 503, code: "MARKET_UNAVAILABLE", message: expect.not.stringContaining("saved") });
    expect(await told(await run({ kind: "enquire", listingId: uuid(1), words: "Hello" }))).toMatchObject({ status: 503, message: expect.stringContaining("We don't know") });
    expect(noted).toHaveBeenCalledTimes(2);
  });

  it("says that nothing was saved when the market was never reached", async () => {
    state.authIsDown = true;
    expect(await told(await run({ kind: "enquire", listingId: uuid(1), words: "Hello" }))).toMatchObject({ status: 503, code: "MARKET_UNAVAILABLE", message: expect.stringContaining("nothing was saved") });
    state.authIsDown = false;
    const broken = new Request(`${ORIGIN}/api/pilot/market`, { method: "POST", headers: { Origin: ORIGIN }, body: new ReadableStream({ start(body) { body.error(new Error("Cut off")); } }), duplex: "half" } as RequestInit);
    expect(await told(await POST(broken))).toMatchObject({ status: 503, code: "MARKET_UNAVAILABLE", message: expect.stringContaining("nothing was saved") });
    expect(noted).toHaveBeenCalledTimes(1);
  });
});

describe("the invented market", () => {
  it("gives each person who signs in bottles of their own, one for every state of the form", async () => {
    for (const person of [ana, bo]) {
      state.signedIn = person;
      const bottles = await Promise.all((Object.keys(OWN_BOTTLES).map(Number) as (keyof typeof OWN_BOTTLES)[]).map((number) => read({ view: "bottle", id: ownBottleId(person, number) })));
      expect(bottles.map((bottle) => bottle.state)).toEqual(["ready", "ready", "wine_needed", "bottle_gone", "listed"]);
      expect(bottles.map((bottle) => bottle.vintageMissing)).toEqual([false, true, false, false, false]);
      expect((await read({ view: "mine" })).rows).toHaveLength(1);
    }
    expect(await told(await get(`view=bottle&id=${ownBottleId(ana, 1)}`))).toMatchObject({ status: 404 });
  });

  it("is one market, so what one person lists another can ask about", async () => {
    const made = marketResultSchema.parse(await (await run({ kind: "create_listing", bottleId: ownBottleId(ana, 1), price: null, note: null, historyIds: [] })).json());
    const listingId = (made as { listingId: string }).listingId;
    state.signedIn = bo;
    expect((await read({ view: "browse" })).rows.map((row) => row.listingId)).toContain(listingId);
    expect(await told(await run({ kind: "enquire", listingId, words: "Is it still there?" }))).toMatchObject({ status: 200, listingId });
    state.signedIn = ana;
    expect(await read({ view: "enquiries", side: "selling", listingId })).toMatchObject({ rows: [{ words: "Is it still there?" }] });
  });
});
