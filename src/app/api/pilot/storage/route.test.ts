// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeStorage, type Cellar, type FakeStorage } from "@/domains/pilot/storage/fake";
import { matchesStorageResult, STORAGE_REFUSALS, storageResultSchema, storageViewAnswerSchema, type StorageCommand, type StoragePort } from "@/domains/pilot/storage/port";

const signedIn = vi.hoisted(() => ({ as: null as string | null }));
const noteFailure = vi.hoisted(() => vi.fn());
vi.mock("@/lib/observability/note-failure", () => ({ noteFailure }));
vi.mock("@/lib/pilot/public-read", () => ({
  openAccountReader: async () => (signedIn.as ? { accountId: signedIn.as } : Response.json({ message: "Sign in again to continue." }, { status: 401 })),
}));
import { GET, POST } from "./route";
import { commandStorage, readStorage } from "./storage-http";

const origin = "http://127.0.0.1:3140";
const id = () => crypto.randomUUID();
let world: FakeStorage;
let cellar: Cellar;
beforeEach(async () => {
  noteFailure.mockClear();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
  world = createFakeStorage();
  cellar = await world.addCellar();
  signedIn.as = cellar.accountId;
});
afterEach(() => {
  vi.unstubAllEnvs();
  delete (globalThis as { terroirStorageDemo?: unknown }).terroirStorageDemo;
});

const open = async ({ accountId }: { accountId: string }): Promise<StoragePort> => world.reader(accountId);
const get = (query: Record<string, string> | string) => new Request(`${origin}/api/pilot/storage?${typeof query === "string" ? query : new URLSearchParams(query)}`);
const units = () => get({ view: "units", tenantId: cellar.tenantId });
const post = (body: unknown, from: string | null = origin) => new Request(`${origin}/api/pilot/storage`, {
  method: "POST", headers: { "Content-Type": "application/json", ...(from ? { Origin: from } : {}) }, body: typeof body === "string" ? body : JSON.stringify(body),
});
const command = (sent: StorageCommand, more: object = {}) => ({ version: 1 as const, ...cellar, operationKey: id(), command: sent, ...more });
const rack = (placeId: string): StorageCommand => ({
  kind: "create_unit", name: "Test rack", look: "rack", placeId, photo: null, rows: [{ columns: 4, holds: 1, pile: false, missing: [], height: 10 }],
});
async function answered(response: Response) {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, body: await response.json() };
}
const refused = (code: keyof typeof STORAGE_REFUSALS) => ({ status: STORAGE_REFUSALS[code].status, body: { code, message: STORAGE_REFUSALS[code].message } });

describe("reading", () => {
  it("names the account, the cellar and the view beside what was read", async () => {
    await world.addPlace(cellar, "Kitchen");
    const { status, body } = await answered(await readStorage(get({ view: "places", tenantId: cellar.tenantId }), open));
    expect(status).toBe(200);
    const { body: places, ...about } = storageViewAnswerSchema("places").parse(body);
    expect(about).toEqual({ version: 1, ...cellar, view: "places" });
    expect(places.rows.map(({ path }) => path)).toEqual([["Kitchen"]]);
  });

  it.each<[string, () => Record<string, string> | string]>([
    ["no view", () => ({ tenantId: cellar.tenantId })], ["a cellar that isn't an id", () => ({ view: "units", tenantId: "1" })],
    ["something it doesn't know", () => ({ view: "units", tenantId: cellar.tenantId, actorId: id() })], ["the same thing twice", () => `view=units&tenantId=${id()}&tenantId=${id()}`],
  ])("refuses %s before it asks who is there", async (_, query) => {
    signedIn.as = null;
    expect(await answered(await readStorage(get(query()), open))).toEqual(refused("STORAGE_REQUEST_INVALID"));
  });

  it("asks a visitor to sign in", async () => {
    signedIn.as = null;
    expect(await answered(await readStorage(units(), open))).toEqual(refused("SETUP_AUTH_REQUIRED"));
  });

  it("shows nobody another person's cellar", async () => {
    signedIn.as = (await world.addCellar()).accountId;
    expect(await answered(await readStorage(units(), open))).toEqual(refused("STORAGE_CELLAR_CLOSED"));
  });

  it("says that it can't show this when the read breaks, and leaves the cause", async () => {
    const { status, body } = await answered(await readStorage(units(), async () => { throw new Error("secret detail"); }));
    expect([status, body.code]).toEqual([503, "STORAGE_UNAVAILABLE"]);
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(noteFailure).toHaveBeenCalledTimes(1);
  });
});

describe("a command", () => {
  it("runs once for the signed-in account, and gives the same answer again", async () => {
    const request = command(rack(await world.addPlace(cellar, "Kitchen")));
    const first = await answered(await commandStorage(post(request), open));
    expect(first.status).toBe(200);
    expect(matchesStorageResult(request, storageResultSchema.parse(first.body))).toBe(true);
    expect((await answered(await commandStorage(post(request), open))).body).toEqual({ ...first.body, replayed: true });
  });

  it("stops when another account is signed in than the page shows", async () => {
    const request = command(rack(await world.addPlace(cellar, "Kitchen")));
    signedIn.as = (await world.addCellar()).accountId;
    expect(await answered(await commandStorage(post(request), open))).toEqual(refused("ACCOUNT_CHANGED"));
  });

  it.each([["another site", "https://example.test"], ["no site", null]])("refuses one from %s", async (_, from) => {
    const opened = vi.fn(open);
    expect((await commandStorage(post(command(rack(id())), from), opened)).status).toBe(403);
    expect(opened).not.toHaveBeenCalled();
  });

  it("refuses one that isn't a storage command", async () => {
    for (const body of [{}, command(rack(id()), { actorId: id() }), command({ ...rack(id()), name: "" } as StorageCommand)]) {
      expect(await answered(await commandStorage(post(body), open))).toEqual(refused("STORAGE_REQUEST_INVALID"));
    }
    expect((await commandStorage(post("{"), open)).status).toBe(400);
  });

  it("asks a visitor to sign in", async () => {
    signedIn.as = null;
    expect(await answered(await commandStorage(post(command(rack(id()))), open))).toEqual(refused("SETUP_AUTH_REQUIRED"));
  });

  it.each(["MEDIA_NOT_FOUND", "SETUP_ACTOR_DISABLED", "STORAGE_NOT_FOUND"])("keeps the words of the lane that refuses with %s", async (refusal) => {
    const { status, body } = await answered(await commandStorage(post(command(rack(id()))), async () => ({ run: async () => ({ ok: false, refusal }) }) as unknown as StoragePort));
    expect(status).toBeGreaterThanOrEqual(400);
    expect(status).toBeLessThan(500);
    expect(body).toEqual({ code: refusal, message: expect.stringMatching(/\w/u) });
  });

  it("says that it isn't known whether it was saved when it breaks, or is refused with an unknown word", async () => {
    const broken = [async () => { throw new Error("secret detail"); }, async () => ({ ok: false, refusal: "secret detail" })];
    for (const run of broken) {
      expect(await answered(await commandStorage(post(command(rack(id()))), async () => ({ run }) as unknown as StoragePort))).toEqual(refused("STORAGE_UNCONFIRMED"));
    }
    expect(noteFailure).toHaveBeenCalledTimes(2);
  });
});

describe("the route", () => {
  const develop = (node = "development") => { for (const [name, value] of Object.entries({ NODE_ENV: node, TERROIR_PILOT_FAKES: "on", CI: undefined })) vi.stubEnv(name, value); };
  const read = async () => storageViewAnswerSchema("units").parse(await (await GET(units())).json()).body.units;

  it("is not ready in production, whatever the switch says", async () => {
    develop("production");
    for (const response of [await GET(units()), await POST(post(command(rack(id()))))]) expect([response.status, (await response.json()).code]).toEqual([503, "not_ready"]);
  });

  it("shows invented racks on a development server with the fakes on, each cellar its own, and keeps what is changed", async () => {
    develop();
    const before = await read();
    expect(before.map(({ name, filled }) => [name, filled])).toEqual([["Kitchen rack", 22], ["Diamond bins", 25], ["Tall fridge", 0]]);
    const { unitId, unitVersion } = before[2];
    expect((await POST(post(command({ kind: "delete_unit", unitId, expectedVersion: unitVersion, takesOut: 0 })))).status).toBe(200);
    expect(await read()).toEqual(before.slice(0, 2));
    cellar = { accountId: id(), tenantId: id() };
    signedIn.as = cellar.accountId;
    expect(await read()).toHaveLength(3);
  });

  it("never lends one account's invented cellar to another", async () => {
    develop();
    expect((await GET(units())).status).toBe(200);
    signedIn.as = id();
    expect(await answered(await GET(units()))).toEqual(refused("STORAGE_CELLAR_CLOSED"));
  });
});
