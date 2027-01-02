// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BOTTLES_REFUSALS, bottlesViewAnswerSchema, matchBottleReceipt, type BottleRequest } from "@/domains/pilot/bottles/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100", READ = "POST /rest/v1/rpc/read_personal_bottle_history", RUN = "POST /rest/v1/rpc/pilot_commit_physical_service", OF_WINE = "POST /rest/v1/rpc/read_my_bottles_of_wine", OUT = "POST /rest/v1/rpc/take_out_personal_bottle", GONE = "POST /rest/v1/rpc/read_my_gone_bottles", RECORDS = "POST /rest/v1/rpc/read_my_bottle_records", YEAR = "POST /rest/v1/rpc/correct_personal_wine_year", CLAIM = "POST /rest/v1/rpc/record_bottle_claim";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [bottleId, operationKey, tenantId, lotId, wineId, actorId, eventId, undoesKey, other, placeId] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(id);
const BOTTLE = `GET /rest/v1/physical_bottles?select=owner_tenant_id%2Clot_id%2Cwine_id%2Ccaptured_capacity_ml&id=eq.${bottleId}`;
const CONTEXT = `GET /rest/v1/personal_contexts?select=owner_actor_id&id=eq.${tenantId}`;

const raise = (message: string, code = "22023", status = 400, hint: string | null = null) => () => Response.json({ code, message, details: null, hint }, { status });
const says = (value: unknown) => () => Response.json(value);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = await response.json() as object;
  expect(body).not.toHaveProperty("status");
  return { ...body, status: response.status };
};
const get = async (query: string) => told(await GET(new Request(`${ORIGIN}/api/pilot/bottles${query}`)));
const whole = (command: object, more: object = {}) => ({ version: 1, accountId: alice.id, operationKey, command, ...more });
const sent = (command: object, more?: object, headers: Record<string, string> = { Origin: ORIGIN }) => new Request(`${ORIGIN}/api/pilot/bottles`, {
  method: "POST", headers, body: JSON.stringify(whole(command, more)),
});
const post = async (command: object, more?: object) => told(await POST(sent(command, more)));
const signIn = async () => (await signInAs(alice)).access;

const place = { locationId: placeId, path: ["Cellar"] };
const history = {
  bottle: {
    bottleId, wine: { producerName: "Clos Exemple", wineName: "Cuvée Modèle", vintageKind: "year", vintageYear: 2019 }, capacityMl: 750,
    state: { status: "sealed", remainingMl: 750, version: 0 }, gone: false, canService: true, place, slot: null, page: null,
  },
  sameWine: 1, rows: [{ kind: "added", entryId: other, at: "2026-12-01T10:00:00.000000Z", count: 1, place, note: "" }], next: null,
};
const row = { owner_tenant_id: tenantId, lot_id: lotId, wine_id: wineId, captured_capacity_ml: 750 };
const seen = { bottleId, expectedVersion: 4 };
const open = { kind: "open", ...seen, preservation: "argon" };
const pour = { kind: "pour", ...seen, remainingMl: 600, amountMl: 150 };
const takeOut = { kind: "take_out", ...seen, reason: "other", note: "Swapped it\nfor another" };
const correctYear = { kind: "correct_year", bottleId, vintageKind: "year", vintageYear: 2018, seen: { vintageKind: "year", vintageYear: 2019 } };
const claim = { kind: "gift", when: "2019-05", words: "From a cousin", source: "memory", confidence: "sure" };
const claimCommands = [{ kind: "add_claim", bottleId, claim }, { kind: "correct_claim", bottleId, entryId: other, claim: { ...claim, when: null, words: null } }, { kind: "take_back_claim", bottleId, entryId: other }];
const same = { version: 1, operationKey, actorId, tenantId, venueId: null, bottleId, lotId, wineId, capturedCapacityMl: 750, expectedVersion: 4 };
/** The ledger repeats the command in its own order of the fields (`service_canonical`, 0155). */
const ORDER = ["version", "operationKey", "actorId", "tenantId", "venueId", "bottleId", "lotId", "wineId", "capturedCapacityMl", "expectedVersion", "expectedRemainingMl",
  "expectedStatus", "kind", "preservationMethod", "amountMl", "reason", "reversalOfOperationKey", "restoreMl", "confirmsSameBottlePresent"];
const repeated = (ledger: object, more: object = {}) => JSON.stringify({ ...same, ...ledger, ...more }, ORDER);
const answerOf = (status: string, remainingMl: number, more: object = {}, post: object = {}) => ({
  version: 1, kind: "physical_service", actorId, tenantId, venueId: null, operationKey, canonicalPayload: "", eventId, replayed: false,
  postState: { tenantId, venueId: null, bottleId, lotId, wineId, capturedCapacityMl: 750, status, remainingMl, stateVersion: 5, ...post }, ...more,
});

beforeEach(() => {
  resetFakeAuth();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.spyOn(console, "error").mockImplementation(() => {});
  replies.set(READ, says(history));
  replies.set(BOTTLE, says([row]));
  replies.set(CONTEXT, says([{ owner_actor_id: actorId }]));
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("what a person does with a bottle", () => {
  it.each([
    [open, { expectedRemainingMl: 750, expectedStatus: "sealed", kind: "open", preservationMethod: "argon" }, "open", 750],
    [pour, { expectedRemainingMl: 600, expectedStatus: "open", kind: "pour", amountMl: 150 }, "open", 450],
    [{ ...pour, kind: "waste", reason: "corked" }, { expectedRemainingMl: 600, expectedStatus: "open", kind: "waste", amountMl: 150, reason: "corked" }, "open", 450],
    [{ kind: "close", ...seen }, { expectedRemainingMl: 0, expectedStatus: "open", kind: "close" }, "closed", 0],
    [{ ...pour, kind: "undo", undoesKey, sameBottleHere: true },
      { expectedRemainingMl: 600, expectedStatus: "open", kind: "undo", reversalOfOperationKey: undoesKey, restoreMl: 150, confirmsSameBottlePresent: true }, "open", 750],
  ])("becomes one command of the ledger, with their token and their key: $0.kind", async (command, ledger, status, remainingMl) => {
    const token = await signIn();
    const canonicalPayload = repeated(ledger);
    const receipt = (toStatus: string, toMl: number, more: object = {}, post: object = {}) => answerOf(toStatus, toMl, { canonicalPayload, ...more }, post);
    replies.set(RUN, says(receipt(status, remainingMl)));
    const { status: answered, ...answer } = await post(command) as { status: number };
    expect(answered).toBe(200);
    expect(matchBottleReceipt(whole(command) as BottleRequest, answer)).toEqual({
      version: 1, operationKey, replayed: false, command, entryId: eventId, state: { status, remainingMl, version: 5 },
    });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [READ, token], [BOTTLE, token], [CONTEXT, token], [RUN, token]]);
    expect(calls[4].body).toEqual({ p_tenant_id: tenantId, p_venue_id: null, p_operation_key: operationKey, p_command: { ...same, ...ledger } });

    // The answer was lost, and by now something else was done with the bottle too, unless it is closed: nothing comes after that. The ledger gets the same again, and the answer is the first one.
    const now = status === "closed" ? { status, remainingMl, version: 5 } : { status: "open", remainingMl: 1, version: 6 };
    replies.set(READ, says({ ...history, bottle: { ...history.bottle, state: now } }));
    replies.set(RUN, says(receipt(status, remainingMl, { replayed: true })));
    expect(await post(command)).toEqual({ status: 200, ...answer, replayed: true });
    expect(calls.at(-1)).toMatchObject({ what: RUN, body: calls[4].body });
    // A whole and valid receipt for something else is no answer.
    for (const wrong of [
      receipt(status, remainingMl, { operationKey: other }), receipt(status, remainingMl, { actorId: other }), receipt(status, remainingMl, { tenantId: other }),
      receipt(status, remainingMl, {}, { bottleId: other }), receipt(status, remainingMl, {}, { stateVersion: 6 }),
      receipt(status, remainingMl + 1), receipt("sealed", remainingMl), receipt(status, remainingMl, { canonicalPayload: repeated(ledger, { expectedVersion: 3 }) }),
      receipt(status, remainingMl, { canonicalPayload: repeated({ ...ledger, [Object.keys(ledger).at(-1)!]: ledger.kind === "open" ? "vacuum" : "other" }) }),
      receipt(status, remainingMl, { canonicalPayload: "{}" }), { ...receipt(status, remainingMl), venueId: other },
    ]) {
      replies.set(RUN, says(wrong));
      expect(await post(command)).toEqual({ status: 503, code: "BOTTLES_UNCONFIRMED", message: BOTTLES_REFUSALS.BOTTLES_UNCONFIRMED.message });
    }
    // Someone else signed in since the page was opened: nothing of theirs is touched.
    calls.length = 0;
    expect(await post(command, { accountId: other })).toMatchObject({ status: 409, code: "ACCOUNT_CHANGED" });
    expect(calls.map(({ what }) => what)).toEqual(["GET user"]);
  });

  it.each([
    ["PHYSICAL_PERMISSION_DENIED", "BOTTLES_SERVICE_OFF"], ["PHYSICAL_OPERATION_CONFLICT", "BOTTLES_KEY_CONFLICT"], ["PHYSICAL_REVERSAL_INVALID", "BOTTLES_UNDO_UNAVAILABLE"],
    ["PHYSICAL_STALE_STATE", "BOTTLES_CHANGED"], ["PHYSICAL_IDENTITY_MISMATCH", "BOTTLES_CHANGED"], ["PHYSICAL_BOTTLE_NOT_SEALED", "BOTTLES_CHANGED"],
    ["PHYSICAL_BOTTLE_NOT_OPEN", "BOTTLES_CHANGED"], ["PHYSICAL_INSUFFICIENT_VOLUME", "BOTTLES_CHANGED"], ["PHYSICAL_EXPLICIT_WASTE_REQUIRED", "BOTTLES_CHANGED"],
  ] as const)("says what the ledger refused in words about a bottle: %s", async (raised, code) => {
    await signIn();
    replies.set(RUN, raise(raised));
    expect(await post(pour)).toEqual({ code, ...BOTTLES_REFUSALS[code] });
  });

  it.each(["BOTTLES_NOT_FOUND", "SETUP_ACTOR_DISABLED"] as const)("goes no further than the history when that refuses: %s", async (code) => {
    await signIn();
    replies.set(READ, raise(code, "42501", 403));
    expect(await post(open)).toEqual({ code, ...BOTTLES_REFUSALS[code] });
    expect(calls.map(({ what }) => what)).toEqual(["GET user", READ]);
  });

  it("lets the ledger say what an undo of too much is, because it knows whether the key was used before", async () => {
    await signIn();
    const tooMuch = { ...pour, kind: "undo", remainingMl: 700, undoesKey, sameBottleHere: true };
    for (const [raised, code] of [["PHYSICAL_OPERATION_CONFLICT", "BOTTLES_KEY_CONFLICT"], ["PHYSICAL_REVERSAL_INVALID", "BOTTLES_UNDO_UNAVAILABLE"]] as const) {
      replies.set(RUN, raise(raised));
      expect(await post(tooMuch)).toEqual({ code, ...BOTTLES_REFUSALS[code] });
    }
  });

  it.each([takeOut, { kind: "put_back", ...seen, undoesKey, sameBottleHere: true }])("is one call of its own for a bottle that leaves or comes back: $kind", async (command) => {
    const token = await signIn();
    const state = { status: "sealed", remainingMl: 750, version: 5 };
    // A jsonb gives its fields back in another order.
    const receipt = { state, command: Object.fromEntries(Object.entries(command).reverse()), entryId: eventId, version: 1, replayed: false, operationKey };
    replies.set(OUT, says(receipt));
    expect(await post(command)).toEqual({ ...receipt, status: 200 });
    expect(calls).toMatchObject([{ what: "GET user" }, { what: OUT, token, body: { p_operation_key: operationKey, p_command: command } }]);
    replies.set(OUT, says({ ...receipt, replayed: true }));
    expect(await post(command)).toMatchObject({ status: 200, replayed: true });
    for (const wrong of [
      { ...receipt, operationKey: other }, { ...receipt, command: { ...command, bottleId: other } }, { ...receipt, command: pour }, { ...receipt, state: { ...state, version: 6 } },
      { ...receipt, state: { ...state, status: "open" } }, { ...receipt, state: null }, { ...receipt, more: 1 }, null,
    ]) {
      replies.set(OUT, says(wrong));
      expect(await post(command)).toEqual({ status: 503, code: "BOTTLES_UNCONFIRMED", message: BOTTLES_REFUSALS.BOTTLES_UNCONFIRMED.message });
    }
    for (const [code, state] of [["BOTTLES_CHANGED", "PT409"], ["BOTTLES_UNDO_UNAVAILABLE", "PT409"], ["BOTTLES_KEY_CONFLICT", "23505"], ["BOTTLES_NOT_FOUND", "42501"], ["SETUP_ACTOR_DISABLED", "42501"]] as const) {
      replies.set(OUT, raise(code, state, 409));
      expect(await post(command)).toEqual({ code, ...BOTTLES_REFUSALS[code] });
    }
    for (const unsure of [raise("canceling statement", "57014", 500), raise("PEOPLE_NOT_JOINED"), raise("PHYSICAL_PERMISSION_DENIED", "42501", 403)]) {
      replies.set(OUT, unsure);
      expect(await post(command)).toMatchObject({ status: 503, code: "BOTTLES_UNCONFIRMED" });
    }
    calls.length = 0;
    expect(await post(command, { accountId: other })).toMatchObject({ status: 409, code: "ACCOUNT_CHANGED" });
    expect(calls.map(({ what }) => what)).toEqual(["GET user"]);
  });

  it("is one call of its own for what the owner says of its past, to add, change or take back", async () => {
    const token = await signIn();
    for (const command of claimCommands) {
      const receipt = { version: 1, operationKey, replayed: false, command, entryId: eventId, state: null };
      calls.length = 0;
      // The database gives the fields of the command in its own order.
      replies.set(CLAIM, says({ ...receipt, command: Object.fromEntries(Object.entries(command).reverse()) }));
      expect(await post(command)).toEqual({ ...receipt, status: 200 });
      expect(calls).toMatchObject([{ what: "GET user" }, { what: CLAIM, token, body: { p_operation_key: operationKey, p_command: command } }]);
      replies.set(CLAIM, says({ ...receipt, replayed: true }));
      expect(await post(command)).toMatchObject({ status: 200, replayed: true });
      for (const wrong of [{ ...receipt, operationKey: other }, { ...receipt, command: { ...command, bottleId: other } }, { ...receipt, command: takeOut }, { ...receipt, state: { status: "sealed", remainingMl: 750, version: 5 } }, { ...receipt, bottles: 2 }]) {
        replies.set(CLAIM, says(wrong));
        expect(await post(command)).toMatchObject({ status: 503, code: "BOTTLES_UNCONFIRMED" });
      }
      for (const [code, state] of [["BOTTLES_KEY_CONFLICT", "23505"], ["BOTTLES_NOT_FOUND", "42501"], ["BOTTLES_CLAIM_CHANGED", "PT409"], ["BOTTLES_CLAIMS_FULL", "PT409"], ["BOTTLES_DATE_AHEAD", "22023"], ["SETUP_ACTOR_DISABLED", "42501"]] as const) {
        replies.set(CLAIM, raise(code, state, 409));
        expect(await post(command)).toEqual({ code, ...BOTTLES_REFUSALS[code] });
      }
    }
    calls.length = 0;
    expect(await post(claimCommands[0], { accountId: other })).toMatchObject({ status: 409, code: "ACCOUNT_CHANGED" });
    for (const wrong of [{ ...claim, when: "1799" }, { ...claim, kind: "other", words: null }, { ...claim, words: " " }]) expect(await post({ kind: "add_claim", bottleId, claim: wrong })).toMatchObject({ status: 400, code: "BOTTLES_REQUEST_INVALID" });
    expect(calls.map(({ what }) => what)).toEqual(["GET user"]);
  });

  it("is one call of its own for the year of the wine, which says how many bottles it goes for and nothing of this one's state", async () => {
    const token = await signIn();
    const receipt = { version: 1, operationKey, replayed: false, command: correctYear, entryId: eventId, state: null, bottles: 12 };
    // The database gives the fields of the command in its own order.
    replies.set(YEAR, says({ ...receipt, command: Object.fromEntries(Object.entries(correctYear).reverse()) }));
    expect(await post(correctYear)).toEqual({ ...receipt, status: 200 });
    expect(calls).toMatchObject([{ what: "GET user" }, { what: YEAR, token, body: { p_operation_key: operationKey, p_command: correctYear } }]);
    replies.set(YEAR, says({ ...receipt, replayed: true }));
    expect(await post(correctYear)).toMatchObject({ status: 200, replayed: true });
    for (const wrong of [
      { ...receipt, operationKey: other }, { ...receipt, command: { ...correctYear, vintageYear: 2017 } }, { ...receipt, command: { ...correctYear, bottleId: other } }, { ...receipt, command: takeOut },
      { ...receipt, bottles: undefined }, { ...receipt, bottles: 0 }, { ...receipt, state: { status: "sealed", remainingMl: 750, version: 5 } }, { ...receipt, more: 1 }, null,
    ]) {
      replies.set(YEAR, says(wrong));
      expect(await post(correctYear)).toEqual({ status: 503, code: "BOTTLES_UNCONFIRMED", message: BOTTLES_REFUSALS.BOTTLES_UNCONFIRMED.message });
    }
    for (const [code, state] of [["BOTTLES_CHANGED", "PT409"], ["BOTTLES_DATE_AHEAD", "22023"], ["BOTTLES_KEY_CONFLICT", "23505"], ["BOTTLES_NOT_FOUND", "42501"], ["SETUP_ACTOR_DISABLED", "42501"]] as const) {
      replies.set(YEAR, raise(code, state, 409));
      expect(await post(correctYear)).toEqual({ code, ...BOTTLES_REFUSALS[code] });
    }
    // A commit that fails on the way out, in Market for one, leaves the outcome open.
    for (const unsure of [raise("canceling statement", "57014", 500), raise("PHYSICAL_PERMISSION_DENIED", "42501", 403)]) {
      replies.set(YEAR, unsure);
      expect(await post(correctYear)).toMatchObject({ status: 503, code: "BOTTLES_UNCONFIRMED" });
    }
    calls.length = 0;
    expect(await post(correctYear, { accountId: other })).toMatchObject({ status: 409, code: "ACCOUNT_CHANGED" });
    // What the database would refuse in any case isn't asked: the year that was seen, and a year without its number.
    for (const broken of [{ ...correctYear, vintageYear: 2019 }, { ...correctYear, vintageYear: null }, { ...correctYear, vintageYear: 2201 }]) expect(await post(broken)).toMatchObject({ status: 400, code: "BOTTLES_REQUEST_INVALID" });
    expect(calls.map(({ what }) => what)).toEqual(["GET user"]);
  });

  it("takes every id that the port takes", async () => {
    await signIn();
    const key = "11111111-1111-1111-1111-111111111111";
    replies.set(RUN, says(answerOf("open", 750, {
      operationKey: key, eventId: key, canonicalPayload: repeated({ expectedRemainingMl: 750, expectedStatus: "sealed", kind: "open", preservationMethod: "argon" }, { operationKey: key }),
    })));
    expect(await post(open, { operationKey: key })).toMatchObject({ status: 200, operationKey: key, entryId: key });
  });

  it("says that nothing was saved only when that is sure", async () => {
    await signIn();
    const sure = { status: 503, code: "BOTTLES_UNAVAILABLE", message: expect.stringContaining("this try saved nothing") as string };
    replies.set(RUN, raise("deadlock detected", "40P01", 500));
    expect(await post(pour)).toMatchObject(sure);
    for (const unsure of [raise("canceling statement", "57014", 500), raise("PHYSICAL_COMMAND_INVALID"), raise("PEOPLE_NOT_JOINED")]) {
      replies.set(RUN, unsure);
      expect(await post(pour)).toMatchObject({ status: 503, code: "BOTTLES_UNCONFIRMED" });
    }
    // Before the ledger was asked, no fault can have saved anything.
    calls.length = 0;
    for (const [what, broken, working] of [
      [READ, raise("canceling statement", "57014", 500), says(history)], [READ, says({ ...history, bottle: { ...history.bottle, bottleId: other } }), says(history)],
      [BOTTLE, says([]), says([row])], [BOTTLE, raise("permission denied", "42501", 403), says([row])], [CONTEXT, says([]), says([{ owner_actor_id: actorId }])],
    ] as const) {
      replies.set(what, broken);
      expect(await post(pour)).toMatchObject(sure);
      replies.set(what, working);
    }
    expect(calls.map(({ what }) => what)).not.toContain(RUN);
  });

  it("is not ready where the database or this build can't do it yet", async () => {
    await signIn();
    replies.set(READ, raise("Could not find the function", "PGRST202", 404));
    expect(await post(open)).toMatchObject({ status: 503, code: "not_ready" });
    expect(await get(`?view=bottle&id=${bottleId}`)).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(OF_WINE, raise("Could not find the function", "PGRST202", 404));
    expect(await get(`?view=wine&wineId=${wineId}`)).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(GONE, raise("Could not find the function", "PGRST202", 404));
    expect(await get("?view=gone")).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(RECORDS, raise("Could not find the function", "PGRST202", 404));
    expect(await get("?view=records")).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(OUT, raise("Could not find the function", "PGRST202", 404));
    expect(await post(takeOut)).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(OUT, raise("Could not find the function", "PGRST202", 404, "Perhaps you meant to call the function public.take_out_personal_bottle(p_command)"));
    expect(await post(takeOut)).toMatchObject({ status: 503, code: "BOTTLES_UNAVAILABLE" });
    replies.set(YEAR, raise("Could not find the function", "PGRST202", 404));
    expect(await post(correctYear)).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(YEAR, raise("Could not find the function", "PGRST202", 404, "Perhaps you meant to call the function public.correct_personal_wine_year(p_command)"));
    expect(await post(correctYear)).toMatchObject({ status: 503, code: "BOTTLES_UNAVAILABLE" });
    for (const command of claimCommands) {
      replies.set(CLAIM, raise("Could not find the function", "PGRST202", 404));
      expect(await post(command)).toMatchObject({ status: 503, code: "not_ready" });
      replies.set(CLAIM, raise("Could not find the function", "PGRST202", 404, "Perhaps you meant to call the function public.record_bottle_claim(p_command)"));
      expect(await post(command)).toMatchObject({ status: 503, code: "BOTTLES_UNAVAILABLE" });
    }
    // It is there and takes something else: a fault, and still nothing ran.
    for (const [what, name] of [[READ, "read_personal_bottle_history"], [RUN, "pilot_commit_physical_service"]] as const) {
      replies.set(READ, says(history));
      replies.set(what, raise("Could not find the function", "PGRST202", 404, `Perhaps you meant to call the function public.${name}(p_command)`));
      expect(await post(open)).toMatchObject({ status: 503, code: "BOTTLES_UNAVAILABLE" });
    }
  });

  it("asks nothing of the database for a visitor, another site or a broken request", async () => {
    expect(await post(open)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    for (const headers of [{ Origin: "https://elsewhere.example" }, {}] as Record<string, string>[]) expect(await told(await POST(sent(open, {}, headers)))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    for (const command of [{ kind: "open" }, { ...open, tenantId }, { ...pour, amountMl: 601 }, { ...pour, amountMl: 0 }, { kind: "toString" }]) {
      expect(await post(command)).toMatchObject({ status: 400, code: "BOTTLES_REQUEST_INVALID" });
    }
    for (const control of ["%00", "%7F", "%C2%85"]) expect(await get(`?view=bottle&id=${bottleId}&after=${control}`)).toMatchObject({ status: 400, code: "BOTTLES_REQUEST_INVALID" });
    expect(await told(await POST(new Request(`${ORIGIN}/api/pilot/bottles`, { method: "POST", headers: { Origin: ORIGIN }, body: "{" })))).toMatchObject({ status: 400, code: "BOTTLES_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });

  it("gives up on a body that never ends, before it calls anything", async () => {
    await signIn();
    vi.useFakeTimers();
    const body = new ReadableStream({ start: (stream) => { stream.enqueue(new TextEncoder().encode("{")); } });
    const answer = POST(new Request(`${ORIGIN}/api/pilot/bottles`, { method: "POST", headers: { Origin: ORIGIN }, body, duplex: "half" } as RequestInit));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await told(await answer)).toMatchObject({ status: 408, code: "REQUEST_TIMEOUT" });
    expect(calls).toEqual([]);
  });
});

describe("what a person reads of a bottle", () => {
  it("is its history, read as its owner", async () => {
    const query = `?view=bottle&id=${bottleId}`;
    expect(await get(query)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    const token = await signIn();
    const { status, ...answer } = await get(query);
    expect(status).toBe(200);
    expect(bottlesViewAnswerSchema("bottle").parse(answer)).toEqual({ version: 1, accountId: alice.id, view: "bottle", body: history });
    await get(`${query}&after=${other}`);
    expect(calls.map((call) => [call.what, call.token, call.body])).toEqual([
      ["GET user", token, null], [READ, token, { p_bottle_id: bottleId }], ["GET user", token, null], [READ, token, { p_bottle_id: bottleId, p_after: other }],
    ]);
  });

  it("never speaks of saving, and never shows another bottle", async () => {
    await signIn();
    const query = `?view=bottle&id=${bottleId}`;
    for (const [code, status] of [["BOTTLES_REQUEST_INVALID", 400], ["BOTTLES_NOT_FOUND", 404], ["SETUP_ACTOR_DISABLED", 403]] as const) {
      replies.set(READ, raise(code));
      const answer = await get(query);
      expect(answer).toMatchObject({ status, code });
      expect(JSON.stringify(answer)).not.toMatch(/saved/u);
    }
    for (const broken of [says({ ...history, bottle: { ...history.bottle, bottleId: other } }), says({ ...history, rows: [{ kind: "unheard" }] }), raise("BOTTLE_HISTORY_INCOMPLETE", "XX000", 500)]) {
      replies.set(READ, broken);
      expect(await get(query)).toMatchObject({ status: 503 });
    }
  });

  it.each(["", "?view=bottle", "?view=bottle&id=7", `?view=bottle&id=${bottleId}&id=${other}`, `?view=bottle&id=${bottleId}&tenantId=${tenantId}`, "?view=everything"])(
    "is refused when no screen asks it: %s", async (query) => {
      await signIn();
      expect(await get(query)).toEqual({ status: 400, code: "BOTTLES_REQUEST_INVALID", message: "Check the details and try again." });
      expect(calls).toEqual([]);
    });
});

describe("what a person reads for a copy of all their bottles", () => {
  const lines = { rows: [{ bottleId, wine: history.bottle.wine, capacityMl: 750, gone: true, entry: history.rows[0] }], next: `${bottleId}/${other}` };

  it("is every line, page after page, under their own token", async () => {
    replies.set(RECORDS, says(lines));
    expect(await get("?view=records")).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    expect(calls).toEqual([]);
    const token = await signIn();
    const { status, ...answer } = await get("?view=records");
    expect([status, bottlesViewAnswerSchema("records").parse(answer)]).toEqual([200, { version: 1, accountId: alice.id, view: "records", body: lines }]);
    await get(`?${new URLSearchParams({ view: "records", after: lines.next })}`);
    expect(calls.map((call) => [call.what, call.token, call.body])).toEqual([["GET user", token, null], [RECORDS, token, {}], ["GET user", token, null], [RECORDS, token, { p_after: lines.next }]]);
  });

  it("is refused for a made-up place, and is a fault when a line can't be read", async () => {
    await signIn();
    replies.set(RECORDS, raise("BOTTLES_REQUEST_INVALID"));
    expect(await get("?view=records&after=x")).toEqual({ status: 400, code: "BOTTLES_REQUEST_INVALID", message: "Check the details and try again." });
    replies.set(RECORDS, raise("SETUP_ACTOR_DISABLED"));
    expect(await get("?view=records")).toMatchObject({ status: 403, code: "SETUP_ACTOR_DISABLED" });
    for (const broken of [raise("BOTTLE_HISTORY_INCOMPLETE", "XX000", 500), says({ ...lines, rows: [{ ...lines.rows[0], entry: { kind: "unheard" } }] }), says({ rows: lines.rows })]) {
      replies.set(RECORDS, broken);
      expect(await get("?view=records")).toMatchObject({ status: 503 });
    }
  });
});

describe("what a person reads of a wine", () => {
  const editionId = other, query = `?view=wine&wineId=${wineId}`;
  /** The page that the asked one was merged into. */
  const own = { ...history.bottle, page: { wineId: placeId, editionId: null } };
  const bottles = { counts: { sealed: 101, open: 0, closed: 0 }, rows: [own], next: `sealed/${bottleId}/${wineId}/${editionId}` };
  beforeEach(() => { replies.set(OF_WINE, says(bottles)); });

  it("is their own bottles of it, of the chosen vintage, page after page, under their own token", async () => {
    expect(await get(query)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    expect(calls).toEqual([]);
    const token = await signIn();
    const { status, ...answer } = await get(query);
    expect(status).toBe(200);
    expect(bottlesViewAnswerSchema("wine").parse(answer)).toEqual({ version: 1, accountId: alice.id, view: "wine", body: bottles });
    await get(`${query}&${new URLSearchParams({ editionId, after: bottles.next })}`);
    expect(calls.map((call) => [call.what, call.token, call.body])).toEqual([
      ["GET user", token, null], [OF_WINE, token, { p_wine_id: wineId }], ["GET user", token, null], [OF_WINE, token, { p_wine_id: wineId, p_edition_id: editionId, p_after: bottles.next }],
    ]);
  });

  it("is a refusal in words about reading, or a fault, and never a part of an answer", async () => {
    await signIn();
    for (const [code, status] of [["BOTTLES_REQUEST_INVALID", 400], ["SETUP_AUTH_REQUIRED", 401], ["SETUP_ACTOR_DISABLED", 403]] as const) {
      replies.set(OF_WINE, raise(code));
      const answer = await get(query);
      expect(answer).toMatchObject({ status, code });
      expect(JSON.stringify(answer)).not.toMatch(/saved/u);
    }
    for (const broken of [says({ ...bottles, counts: { sealed: 1 } }), says({ ...bottles, rows: [own, { ...own, tenantId }] }), raise("BOTTLES_CHANGED"), raise("anything else", "XX000", 500)]) {
      replies.set(OF_WINE, broken);
      const answer = await get(query);
      expect(answer).toMatchObject({ status: 503 });
      expect(answer).not.toHaveProperty("body");
    }
  });

  it.each(["?view=wine", "?view=wine&wineId=7", `${query}&editionId=`, `${query}&id=${bottleId}`, `${query}&wineId=${other}`, `${query}&accountId=${other}`])("is refused when no screen asks it: %s", async (asked) => {
    await signIn();
    expect(await get(asked)).toMatchObject({ status: 400, code: "BOTTLES_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });
});

describe("what a person reads of the bottles that left", () => {
  const query = "?view=gone", left = { ...history.bottle, gone: true }, bottles = { rows: [left], next: `gone/${bottleId}` };
  beforeEach(() => { replies.set(GONE, says(bottles)); });

  it("is their own, page after page, under their own token", async () => {
    expect(await get(query)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    expect(calls).toEqual([]);
    const token = await signIn();
    const { status, ...answer } = await get(query);
    expect(status).toBe(200);
    expect(bottlesViewAnswerSchema("gone").parse(answer)).toEqual({ version: 1, accountId: alice.id, view: "gone", body: bottles });
    await get(`${query}&${new URLSearchParams({ after: bottles.next })}`);
    expect(calls.map((call) => [call.what, call.token, call.body])).toEqual([["GET user", token, null], [GONE, token, {}], ["GET user", token, null], [GONE, token, { p_after: bottles.next }]]);
  });

  it("is a refusal in words about reading, or a fault, and never a part of an answer", async () => {
    await signIn();
    for (const [code, status] of [["BOTTLES_REQUEST_INVALID", 400], ["SETUP_AUTH_REQUIRED", 401], ["SETUP_ACTOR_DISABLED", 403]] as const) {
      replies.set(GONE, raise(code));
      // Only the database knows its own places, so a made-up one goes there.
      const answer = await get(`${query}&after=x`);
      expect(calls.at(-1)).toMatchObject({ what: GONE, body: { p_after: "x" } });
      expect(answer).toMatchObject({ status, code });
      expect(JSON.stringify(answer)).not.toMatch(/saved/u);
    }
    for (const broken of [says({ ...bottles, rows: [left, history.bottle] }), says({ ...bottles, rows: [{ ...left, tenantId }] }), says({ rows: [] }), raise("BOTTLES_CHANGED"), raise("anything else", "XX000", 500)]) {
      replies.set(GONE, broken);
      const answer = await get(query);
      expect(answer).toMatchObject({ status: 503 });
      expect(answer).not.toHaveProperty("body");
    }
  });

  it.each([`${query}&id=${bottleId}`, `${query}&after=`, `${query}&${query.slice(1)}`, `${query}&accountId=${other}`])("is refused when no screen asks it: %s", async (asked) => {
    await signIn();
    expect(await get(asked)).toMatchObject({ status: 400, code: "BOTTLES_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });
});
