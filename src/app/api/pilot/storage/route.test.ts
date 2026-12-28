// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MEDIA_REFUSALS } from "@/domains/pilot/media/port";
import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { STORAGE_ARRANGE_MAX, STORAGE_REFUSALS, storageViewAnswerSchema } from "@/domains/pilot/storage/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100", RUN = "POST /rest/v1/rpc/run_storage_command", READ = "POST /rest/v1/rpc/read_storage";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [tenantId, operationKey, unitId, placeId, bottleId, other] = [1, 2, 3, 4, 5, 6].map(id);

const raise = (message: string, code = "42501", status = 403, more: { details?: string; hint?: string } = {}) => () => Response.json({ code, message, details: null, hint: null, ...more }, { status });
const says = (value: unknown) => () => Response.json(value);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = await response.json() as object;
  expect(body).not.toHaveProperty("status");
  return { ...body, status: response.status };
};
const get = async (query: string) => told(await GET(new Request(`${ORIGIN}/api/pilot/storage${query}`)));
const sent = (command: object, more: object = {}, headers: Record<string, string> = { Origin: ORIGIN }) => new Request(`${ORIGIN}/api/pilot/storage`, {
  method: "POST", headers, body: JSON.stringify({ version: 1, accountId: alice.id, tenantId, operationKey, command, ...more }),
});
const post = async (command: object, more?: object) => told(await POST(sent(command, more)));
const signIn = async () => (await signInAs(alice)).access;

const row = { columns: 6, holds: 1, pile: false, missing: [], height: 10 };
const said = { name: "Rack by the door", look: "rack", placeId, photo: null };
const slot = { row: 1, column: 1, place: 1 };
const create = { kind: "create_unit", ...said, rows: [row] };
const change = { kind: "change_unit", unitId, expectedVersion: 2, ...said, rows: [{ ...row, from: { row: 1, shift: 0 } }], takesOut: 0 };
const remove = { kind: "delete_unit", unitId, expectedVersion: 2, takesOut: 3 };
const arrange = { kind: "arrange", unitId, expectedVersion: 2, moves: [{ bottleId, from: null, to: slot }] };
const saved = { version: 1, operationKey, replayed: false, unitId };

beforeEach(() => {
  resetFakeAuth();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("what a person does with their racks", () => {
  it.each([
    [create, { ...saved, kind: "create_unit", unitVersion: 1 }, { unitVersion: 2 }],
    [change, { ...saved, kind: "change_unit", unitVersion: 3 }, { unitVersion: 2 }],
    [remove, { ...saved, kind: "delete_unit", unitVersion: null }, { unitId: other }],
    [arrange, { ...saved, kind: "arrange", unitVersion: 2 }, { kind: "change_unit" }],
  ])("goes whole to the database, with their token, their cellar and their key: %j", async (command, answer, wrong) => {
    const token = await signIn();
    replies.set(RUN, says(answer));
    expect(await post(command)).toEqual({ status: 200, ...answer });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [RUN, token]]);
    expect(calls[1].body).toEqual({ p_tenant_id: tenantId, p_operation_key: operationKey, p_command: command });
    replies.set(RUN, says({ ...answer, replayed: true }));
    expect(await post(command)).toEqual({ status: 200, ...answer, replayed: true });
    // A whole and valid answer to another request is no answer.
    for (const more of [wrong, { operationKey: other }]) {
      replies.set(RUN, says({ ...answer, ...more }));
      expect(await post(command)).toEqual({ status: 503, code: "STORAGE_UNCONFIRMED", message: STORAGE_REFUSALS.STORAGE_UNCONFIRMED.message });
    }
    // Someone else signed in since the page was opened: nothing of theirs is touched.
    calls.length = 0;
    expect(await post(command, { accountId: other })).toMatchObject({ status: 409, code: "ACCOUNT_CHANGED" });
    expect(calls.map(({ what }) => what)).toEqual(["GET user"]);
  });

  it("keeps the words of a refusal, its own and those of the lanes it asks", async () => {
    await signIn();
    const codes = {
      ...Object.fromEntries((["STORAGE_CELLAR_CLOSED", "STORAGE_SLOT_TAKEN", "STORAGE_BOTTLE_ELSEWHERE", "SETUP_ACTOR_DISABLED"] as const).map((code) => [code, STORAGE_REFUSALS[code]])),
      MEDIA_NOT_FOUND: MEDIA_REFUSALS.MEDIA_NOT_FOUND, SAFETY_SLOW_DOWN: SAFETY_REFUSALS.SAFETY_SLOW_DOWN, PEOPLE_NOT_JOINED: SAFETY_REFUSALS.PEOPLE_NOT_JOINED,
      PEOPLE_NOT_FOUND: PEOPLE_REFUSALS.PEOPLE_NOT_FOUND,
    };
    for (const [code, { status, message }] of Object.entries(codes)) {
      replies.set(RUN, raise(code));
      expect(await post(create)).toEqual({ status, code, message });
    }
  });

  it("names the bottle that stopped a move, when it is one of those sent", async () => {
    await signIn();
    const two = { ...arrange, moves: [...arrange.moves, { bottleId: other, from: null, to: { ...slot, column: 2 } }] };
    for (const code of ["STORAGE_NOT_FOUND", "STORAGE_BOTTLE_MOVED", "STORAGE_BOTTLE_NOT_SEALED", "STORAGE_BOTTLE_ELSEWHERE"] as const) {
      const { status, message } = STORAGE_REFUSALS[code];
      for (const [details, more] of [[other, { bottleId: other }], [placeId, {}], ["row 7 of public.physical_bottles", {}]] as const) {
        replies.set(RUN, raise(code, "PT409", 409, { details }));
        expect(await post(two)).toEqual({ status, code, message, ...more });
      }
    }
    replies.set(RUN, raise("STORAGE_SLOT_TAKEN", "PT409", 409, { details: other }));
    expect(await post(two)).not.toHaveProperty("bottleId");
  });

  it("says that nothing was saved only when that is sure", async () => {
    await signIn();
    replies.set(RUN, raise("deadlock detected", "40P01", 500));
    expect(await post(create)).toMatchObject({ status: 503, code: "STORAGE_UNAVAILABLE", message: expect.stringContaining("this try saved nothing") as string });
    for (const unsure of [raise("canceling statement", "57014", 500), raise("something nobody named", "P0001", 400)]) {
      replies.set(RUN, unsure);
      expect(await post(create)).toMatchObject({ status: 503, code: "STORAGE_UNCONFIRMED" });
    }
  });

  it("is not ready where the database can't do it yet", async () => {
    await signIn();
    replies.set(RUN, raise("Could not find the function public.run_storage_command", "PGRST202", 404));
    replies.set(READ, raise("Could not find the function public.read_storage", "PGRST202", 404));
    expect(await post(create)).toMatchObject({ status: 503, code: "not_ready" });
    // It is there and takes something else: a fault, and still nothing ran.
    replies.set(RUN, raise("Could not find the function public.run_storage_command", "PGRST202", 404, { hint: "Perhaps you meant to call the function public.run_storage_command(p_command)" }));
    expect(await post(create)).toMatchObject({ status: 503, code: "STORAGE_UNAVAILABLE", message: expect.stringContaining("this try saved nothing") as string });
    expect(await get(`?view=units&tenantId=${tenantId}`)).toMatchObject({ status: 503, code: "not_ready" });
  });

  it("asks nothing of the database for a visitor, another site or a broken request", async () => {
    expect(await post(create)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    for (const headers of [{ Origin: "https://elsewhere.example" }, {}] as Record<string, string>[]) expect(await told(await POST(sent(create, {}, headers)))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    for (const command of [{ kind: "arrange" }, { ...create, actorId: other }, { ...create, name: " " }, { ...arrange, moves: [] }, { kind: "toString" }]) {
      expect(await post(command)).toMatchObject({ status: 400, code: "STORAGE_REQUEST_INVALID" });
    }
    const body = "{";
    expect(await told(await POST(new Request(`${ORIGIN}/api/pilot/storage`, { method: "POST", headers: { Origin: ORIGIN }, body })))).toMatchObject({ status: 400, code: "STORAGE_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });

  it("gives up on a body that never ends, before it calls anything", async () => {
    await signIn();
    vi.useFakeTimers();
    const body = new ReadableStream({ start: (stream) => { stream.enqueue(new TextEncoder().encode("{")); } });
    const answer = POST(new Request(`${ORIGIN}/api/pilot/storage`, { method: "POST", headers: { Origin: ORIGIN }, body, duplex: "half" } as RequestInit));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await told(await answer)).toMatchObject({ status: 408, code: "REQUEST_TIMEOUT", message: expect.stringContaining("this try saved nothing") as string });
    expect(calls).toEqual([]);
  });

  it("takes as many bottles as one command may move", async () => {
    await signIn();
    replies.set(RUN, raise("STORAGE_SLOT_TAKEN"));
    const moves = Array.from({ length: STORAGE_ARRANGE_MAX }, (_, index) => ({
      bottleId: id(100 + index), from: { unitId: other, row: 1 + Math.floor(index / 40), column: 1 + index % 40, place: 3 }, to: { row: 11 + Math.floor(index / 40), column: 1 + index % 40, place: 3 },
    }));
    expect(await post({ ...arrange, moves })).toMatchObject({ status: 409, code: "STORAGE_SLOT_TAKEN" });
  });
});

describe("what a person reads of their racks", () => {
  const place = { placeId, path: ["Cellar"] };
  const unit = { unitId, unitVersion: 2, name: "Rack by the door", look: "rack", place, rows: [row], photo: null, filled: 1 };
  const bottle = { bottleId, packageId: other, producerName: "Clos Exemple", wineName: "Cuvée Modèle", vintageKind: "year", vintageYear: 2019, volumeMl: 750 };
  const found = { bottle, bottleVersion: 1, place, spot: { unitId, unitName: unit.name, slotName: "Row 1, column 1", ...slot } };

  it.each([
    ["units", {}, { units: [unit] }],
    ["unit", { id: unitId }, { unit, bottles: [{ bottle, ...slot }], loose: 4 }],
    ["find", { text: "modele" }, { rows: [found], next: null }],
    ["loose", { id: unitId, after: other }, { rows: [{ ...found, spot: null }], next: bottleId }],
    ["places", {}, { rows: [{ ...place, sealed: 12 }], next: null }],
  ] as const)("is read as its owner, and says whose it is: %s", async (view, more, body) => {
    const query = `?${new URLSearchParams({ view, tenantId, ...more })}`;
    expect(await get(query)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    expect(calls).toEqual([]);
    const token = await signIn();
    replies.set(READ, says(body));
    const { status, ...answer } = await get(query);
    expect([status, answer]).toEqual([200, { version: 1, accountId: alice.id, tenantId, view, body }]);
    expect(storageViewAnswerSchema(view).safeParse(answer).success).toBe(true);
    expect(calls.map((call) => [call.what, call.token, call.body])).toEqual([["GET user", token, null], [READ, token, { p_tenant_id: tenantId, p_query: { view, ...more } }]]);
    replies.set(READ, says({ ...body, actorId: other }));
    expect(await get(query)).toMatchObject({ status: 503 });
  });

  it("takes no other unit's answer, and no loose bottle that has a slot", async () => {
    await signIn();
    for (const [view, body] of [["unit", { unit: { ...unit, unitId: other }, bottles: [], loose: 0 }], ["loose", { rows: [found], next: null }]] as const) {
      replies.set(READ, says(body));
      expect(await get(`?view=${view}&tenantId=${tenantId}&id=${unitId}`)).toMatchObject({ status: 503 });
    }
  });

  it("says nothing about saving when it is refused", async () => {
    await signIn();
    for (const code of ["STORAGE_CELLAR_CLOSED", "STORAGE_NOT_FOUND", "STORAGE_REQUEST_INVALID", "SETUP_ACTOR_DISABLED"] as const) {
      replies.set(READ, raise(code));
      expect(await get(`?view=unit&tenantId=${tenantId}&id=${unitId}`)).toEqual({ status: STORAGE_REFUSALS[code].status, code, message: expect.not.stringMatching(/saved/u) as string });
    }
  });

  it.each(["", "?view=toString", "?view=units", `?view=unit&tenantId=${tenantId}`, `?view=units&tenantId=${tenantId}&tenantId=${other}`, `?view=units&tenantId=${tenantId}&actorId=${other}`, `?view=find&tenantId=${tenantId}&text=%20`])(
    "is refused when no screen asks it: %s", async (query) => {
      await signIn();
      expect(await get(query)).toMatchObject({ status: 400, code: "STORAGE_REQUEST_INVALID" });
      expect(calls).toEqual([]);
    });
});
