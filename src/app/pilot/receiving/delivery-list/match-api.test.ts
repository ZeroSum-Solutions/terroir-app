import { afterEach, describe, expect, it, vi } from "vitest";
import { deliveryCandidate, deliveryId as id, deliveryScope } from "@/domains/pilot/receiving/delivery.fixtures.test-helper";
import { loadMatches } from "./match-api";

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
  it("ignores rows nobody asked about", async () => { expect((await ask(answer({ id: id(11) })).result)?.size).toBe(0); });
});
