import { afterEach, describe, expect, it, vi } from "vitest";

import { MARKET_REFUSALS, type MarketCommand } from "@/domains/pilot/market/port";

import { loadMarket, MARKET_API, sendMarket } from "./market-api";
import { bea, pretendMarket, sam, terrasses, uuid } from "./market-test-helpers";

afterEach(() => vi.unstubAllGlobals());

const key = uuid(50);
const command = { kind: "enquire", listingId: uuid(60), words: "Is it still there?" } as const satisfies MarketCommand;
const saved = { version: 1, operationKey: key, replayed: false, kind: "enquire", listingId: uuid(60), enquiryId: uuid(61) };
const answering = (body: unknown, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status })));
const send = () => sendMarket(sam, key, command);
const load = () => loadMarket({ view: "mine" }, sam, new AbortController().signal);

describe("sending a command", () => {
  it("counts only an answer that proves this very command", async () => {
    answering(saved);
    expect(await send()).toEqual({ ok: true, value: saved });
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect([url, init?.method, JSON.parse(init?.body as string)]).toEqual([MARKET_API, "POST", { version: 1, accountId: sam, operationKey: key, command }]);
    for (const wrong of [{ ...saved, operationKey: uuid(51) }, { ...saved, listingId: uuid(62) }, { ...saved, kind: "make_offer" }, { ...saved, extra: 1 }, {}]) {
      answering(wrong);
      expect(await send()).toMatchObject({ ok: false, code: "unknown" });
    }
  });

  it("says that nobody knows after a lost answer, a time limit or a server fault", async () => {
    for (const status of [408, 500, 502, 503, 504]) {
      answering({ code: "MARKET_UNAVAILABLE", message: "Bad gateway" }, status);
      expect(await send()).toMatchObject({ code: "unknown", words: expect.stringContaining("we don’t know if this was saved") });
    }
    vi.stubGlobal("fetch", vi.fn(async () => { throw new DOMException("Too slow", "TimeoutError"); }));
    expect(await send()).toMatchObject({ code: "unknown" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 200 })));
    expect(await send()).toMatchObject({ code: "unknown" });
  });

  it("gives up on a connection that never answers", async () => {
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    vi.stubGlobal("fetch", vi.fn((_: string, { signal }: RequestInit) => new Promise((__, fail) => { signal!.addEventListener("abort", () => fail(signal!.reason)); })));
    const sending = send();
    limit.abort(new DOMException("Too slow", "TimeoutError"));
    expect(await sending).toMatchObject({ code: "unknown" });
    expect(timeout).toHaveBeenCalledWith(20_000);
    timeout.mockRestore();
  });

  it("uses this app's own words for a refusal, never the server's", async () => {
    answering({ code: "MARKET_ENQUIRED", message: "<b>Internal</b>" }, 409);
    expect(await send()).toEqual({ ok: false, code: "MARKET_ENQUIRED", words: MARKET_REFUSALS.MARKET_ENQUIRED.message });
    answering({ message: "Sign in again to continue." }, 401);
    expect(await send()).toMatchObject({ code: "SETUP_AUTH_REQUIRED" });
    answering({ code: "not_ready", message: "This part of Terroir is not ready yet." }, 503);
    expect(await send()).toMatchObject({ code: "not_ready", words: "This part of Terroir is not ready yet. Nothing was saved." });
    for (const gate of [{ message: "Request not allowed." }, { code: "NOT_ALLOWED", message: "Request not allowed." }]) {
      answering(gate, 403);
      expect(await send()).toMatchObject({ code: "refused", words: expect.stringContaining("nothing was changed") });
    }
  });
});

describe("a read", () => {
  it("gives the body of the view that was asked for, for this account alone", async () => {
    const { world } = await pretendMarket();
    const { bottleId } = await world.addBottle(sam, { wine: terrasses });
    expect(await loadMarket({ view: "bottle", id: bottleId }, sam, new AbortController().signal)).toMatchObject({ ok: true, value: { state: "ready", wine: terrasses } });
    expect(await loadMarket({ view: "mine" }, bea, new AbortController().signal)).toMatchObject({ ok: false, code: "ACCOUNT_CHANGED" });
    answering({ version: 1, accountId: sam, view: "browse", body: { rows: [], next: null } });
    expect(await load()).toMatchObject({ ok: false, code: "unknown" });
  });

  it("asks only for what is given", async () => {
    answering({ version: 1, accountId: sam, view: "browse", body: { rows: [], next: null } });
    expect(await loadMarket({ view: "browse", wineId: uuid(70), after: undefined }, sam, new AbortController().signal)).toMatchObject({ ok: true });
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(`${MARKET_API}?view=browse&wineId=${uuid(70)}`);
  });

  it("keeps the refusals that a screen has a way out for", async () => {
    for (const code of ["SETUP_AUTH_REQUIRED", "PEOPLE_NOT_JOINED", "MARKET_NOT_FOUND"] as const) {
      answering({ code, message: "From the server." }, MARKET_REFUSALS[code].status);
      expect(await load()).toEqual({ ok: false, code, words: MARKET_REFUSALS[code].message });
    }
    for (const [code, words] of [["PEOPLE_AGE_NEEDED", "Confirm that you are"], ["SETUP_ACTOR_DISABLED", "turned off"], ["MARKET_REQUEST_INVALID", "This address isn’t right"]] as const) {
      answering({ code, message: "From the server." }, MARKET_REFUSALS[code].status);
      expect(await load()).toEqual({ ok: false, code, words: expect.stringContaining(words) });
    }
    answering({ message: "Sign in again to continue." }, 401);
    expect(await load()).toMatchObject({ code: "SETUP_AUTH_REQUIRED" });
  });

  it("never speaks of saving", async () => {
    for (const code of Object.keys(MARKET_REFUSALS) as (keyof typeof MARKET_REFUSALS)[]) {
      answering({ code, message: "From the server." }, MARKET_REFUSALS[code].status);
      const sent = await load();
      expect(sent).toMatchObject({ ok: false, words: expect.not.stringMatching(/saved|changed/i) });
    }
    answering({ code: "not_ready", message: "This part of Terroir is not ready yet." }, 503);
    expect(await load()).toMatchObject({ code: "not_ready", words: "This part of Terroir is not ready yet." });
  });

  it("throws only for the caller's own stop", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect(await load()).toMatchObject({ code: "unknown" });
    const stop = new AbortController();
    stop.abort(new Error("Left the page"));
    await expect(loadMarket({ view: "mine" }, sam, stop.signal)).rejects.toThrow("Left the page");
  });

  it("throws for it also while the words of a refusal are on their way", async () => {
    const stop = new AbortController();
    vi.stubGlobal("fetch", vi.fn(async (_: string, { signal }: RequestInit) => new Response(new ReadableStream({
      start(body) { signal!.addEventListener("abort", () => body.error(signal!.reason)); },
    }), { status: 404 })));
    const read = loadMarket({ view: "mine" }, sam, stop.signal);
    await new Promise((done) => setTimeout(done));
    stop.abort(new Error("Left the page"));
    await expect(read).rejects.toThrow("Left the page");
  });
});
