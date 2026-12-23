import { afterEach, describe, expect, it, vi } from "vitest";
import { deliveryCandidate, deliveryId as id, deliveryScope } from "@/domains/pilot/receiving/delivery.fixtures.test-helper";
import { FAKE_BUSINESS_A, FAKE_USER, FAKE_VENUE_A1, fakeScopeClient } from "@/test/fixtures/pilot-scope-client";
import { matchDelivery } from "@/app/api/pilot/receiving/match/match-http";
import { pauseReads, READ_LIMIT_MS } from "@/lib/pilot/read-fetch";
import { loadMatches } from "./match-api";

const listApproved = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeScopeClient() }));
vi.mock("@/adapters/pilot/receiving-catalog", () => ({ createApprovedCatalogAdapter: () => ({ listApproved }) }));

const scope = { ...deliveryScope, businessName: "Business", venueName: "Venue", role: "staff" };
const suggestion = { candidate: deliveryCandidate, differs: [] as string[], confirmable: true };
const answer = (overrides: Record<string, unknown> = {}, scoped: Record<string, unknown> = scope) => Response.json({ scope: scoped, matches: [{ id: id(10), preselected: true, suggestions: [suggestion], ...overrides }] });
const ask = (response: Response | Error) => { const fetcher = vi.fn(async () => { if (response instanceof Error) throw response; return response; }); vi.stubGlobal("fetch", fetcher); return { fetcher, result: loadMatches(scope, [{ id: id(10), text: "Same label" }]) }; };
afterEach(() => vi.unstubAllGlobals());

describe("loading suggestions", () => {
  it("asks for this venue and returns the suggestions by row", async () => {
    const { fetcher, result } = ask(answer());
    expect((await result)?.get(id(10))).toEqual({ id: id(10), preselected: true, suggestions: [suggestion] });
    expect(fetcher).toHaveBeenCalledWith(`/api/pilot/receiving/match?businessId=${scope.businessId}&venueId=${scope.venueId}`, expect.objectContaining({ method: "POST", body: JSON.stringify({ rows: [{ id: id(10), text: "Same label" }] }) }));
  });
  it("never takes a conflicting or doubled wine as chosen, whatever the answer says", async () => {
    expect((await ask(answer({ suggestions: [{ ...suggestion, differs: ["vintage"] }] })).result)?.get(id(10))?.preselected).toBe(false);
    expect((await ask(answer({ suggestions: [{ ...suggestion, confirmable: false }] })).result)?.get(id(10))?.preselected).toBe(false);
    expect((await ask(answer({ suggestions: [] })).result)?.get(id(10))?.preselected).toBe(false);
  });
  it("is unavailable for a missing route, a bad answer, another venue or no network", async () => {
    for (const response of [Response.json({}, { status: 404 }), Response.json({ matches: "x" }), answer({}, { ...scope, venueId: id(99) }), new Error("offline")]) expect(await ask(response).result).toBeNull();
  });
  it.each(["the answer", "its body"])("is unavailable when %s never comes, so a row doesn't wait for good", async (part) => {
    vi.useFakeTimers();
    try {
      const never = new Promise<never>(() => {}), fetcher = vi.fn((_url: string, _init: RequestInit) => part === "the answer" ? never : Promise.resolve({ ok: true, json: () => never })); vi.stubGlobal("fetch", fetcher);
      let result: unknown = "waiting"; void loadMatches(scope, [{ id: id(10), text: "Same label" }]).then((value) => { result = value; });
      await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1); expect(result).toBe("waiting");
      await vi.advanceTimersByTimeAsync(1); expect(result).toBeNull(); expect(fetcher.mock.calls[0][1].signal?.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  /** Fails when stopped, as a browser does. */
  const network = () => { const sent: { init: RequestInit; answer: () => void }[] = []; vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise<Response>((resolve, reject) => { init.signal!.addEventListener("abort", () => reject(init.signal!.reason)); sent.push({ init, answer: () => resolve(answer()) }); }))); return sent; };
  const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
  it("stops the request when the caller does", async () => {
    const sent = network(), caller = new AbortController(), result = loadMatches(scope, [{ id: id(10), text: "Same label" }], caller.signal); await turn();
    caller.abort(); expect(sent[0].init.signal!.aborted).toBe(true); expect(await result).toBeNull(); expect(sent).toHaveLength(1);
  });
  it("stops for a sign-out, sends nothing during it, and never asks again by itself", async () => {
    const sent = network(), result = loadMatches(scope, [{ id: id(10), text: "Same label" }]); await turn();
    const resume = pauseReads(), later = loadMatches(scope, [{ id: id(10), text: "Same label" }]); await turn();
    try { expect(sent).toHaveLength(1); expect(sent[0].init.signal!.aborted).toBe(true); } finally { resume(); }
    await turn(); expect(sent).toHaveLength(1); expect(await result).toBeNull(); expect(await later).toBeNull();
    const again = loadMatches(scope, [{ id: id(10), text: "Same label" }]); await turn(); sent[1].answer(); expect((await again)?.size).toBe(1);
  });
  it("reads what the real handler answers", async () => {
    listApproved.mockResolvedValue([{ ...deliveryCandidate, vintageKind: "year", vintageYear: 2019, businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1, releaseId: id(20), wineId: id(21), producerId: id(22) }]);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => matchDelivery(new Request(`http://localhost${url}`, init))));
    const here = { ...scope, actorUserId: FAKE_USER, businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 };
    const matches = await loadMatches(here, [{ id: id(10), text: "Same producer Same label 2019 750 ml" }]);
    expect(matches?.get(id(10))).toMatchObject({ preselected: true, suggestions: [{ differs: [], candidate: { packageId: deliveryCandidate.packageId } }] });
  });
  it("ignores rows nobody asked about", async () => { expect((await ask(answer({ id: id(11) })).result)?.size).toBe(0); });
});
