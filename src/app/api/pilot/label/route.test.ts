// @vitest-environment node
import { NextResponse } from "next/server";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INVENTED_WINES, searchWines } from "@/domains/pilot/label/fake";
import { LABEL_REFUSALS, labelViewSchema, type LabelReader } from "@/domains/pilot/label/port";
import type { LabelLookup } from "@/domains/pilot/label/rules";
import { MEDIA_MAX_BYTES, MEDIA_REFUSALS } from "@/domains/pilot/media/port";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs, victim } from "@/lib/auth/fake-auth.test-helper";
import { setAgeCookie } from "@/lib/pilot/age-cookie";
import { GET, POST } from "./route";

const plug = vi.hoisted(() => ({ reader: null as LabelReader | null }));
vi.mock("next/headers", () => ({ cookies: async () => jar }));
vi.mock("@/adapters/pilot/label/label-reader", async (original) => {
  const real = await original<{ labelReader: () => LabelReader | null }>();
  return { labelReader: () => plug.reader ?? real.labelReader() };
});

const APP = "http://127.0.0.1:3140", SERVER_KEY = "synthetic-server-key";
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const [FIND, START, ME] = ["public_find_wines", "start_label_reading", "read_my_membership"].map(rpc);
const raise = (message: string, code = "42501", status = 403) => () => Response.json({ code, message, details: null, hint: null }, { status });
const asked = () => calls.map(({ what }) => what);
const lookups = () => calls.filter(({ what }) => what === FIND).map(({ body }) => (body as { p_query: LabelLookup }).p_query);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, body: await response.json() as unknown };
};
const refused = (code: keyof typeof LABEL_REFUSALS) => ({ status: LABEL_REFUSALS[code].status, body: { code, message: LABEL_REFUSALS[code].message } });
const get = async (query: string, cookie = saidYes()) => told(await GET(new Request(`${APP}/api/pilot/label${query}`, { headers: cookie ? { cookie } : {} })));
const found = async (words: string) => labelViewSchema.parse((await get(`?${new URLSearchParams({ words })}`)).body).found;
function saidYes(): string {
  const response = NextResponse.json({});
  expect(setAgeCookie(response)).toBe(true);
  return response.headers.getSetCookie()[0].split(";")[0];
}

let picture: Uint8Array;
beforeEach(async () => {
  resetFakeAuth();
  plug.reader = null;
  vi.stubEnv("NEXT_PUBLIC_APP_URL", APP);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVER_KEY);
  vi.stubEnv("TERROIR_AGE_COOKIE_SECRET", "a synthetic secret of enough length");
  vi.spyOn(console, "error").mockImplementation(() => {});
  replies.set(ME, () => Response.json({ version: 1, view: "me", state: "not_joined", accountId: alice.id, marked: false }));
  replies.set(FIND, () => Response.json(searchWines((calls.at(-1)!.body as { p_query: LabelLookup }).p_query, INVENTED_WINES.filter(({ from }) => from === "page"))));
  replies.set(START, () => new Response(null, { status: 204 }));
  picture ??= new Uint8Array(await sharp({ create: { width: 60, height: 40, channels: 3, background: "#7a2b3a" } })
    .withExif({ IFD3: { GPSLatitude: "51/1 30/1 0/1" } }).jpeg().toBuffer());
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("the words of a label", () => {
  it("give a visitor the wines they could mean, asked with the server's own key", async () => {
    const answer = await found("Domaine Fictif Les Terrasses 2019");
    expect(answer!.matches.map(({ wine, confidence, vintage }) => [wine.name, confidence, vintage])).toEqual([["Les Terrasses", "likely", 2019], ["Les Terrasses Vieilles Vignes", "possible", 2019]]);
    expect(answer).toMatchObject({ words: "Domaine Fictif Les Terrasses 2019", catalogs: [] });
    // With the year and without it, among the pages and among the catalogs.
    expect(lookups()).toEqual(["Domaine Fictif Les Terrasses", "Domaine Fictif Les Terrasses 2019"].flatMap((text) => ["page", "catalog"].map((from) => ({ view: "find", text, from }))));
    expect(calls.every(({ apikey }) => apikey === SERVER_KEY)).toBe(true);
  });

  it("can find nothing, which is an answer too", async () => {
    expect(await found("Kellerei Nirgends")).toEqual({ words: "Kellerei Nirgends", matches: [], catalogs: [] });
  });

  it("say who is here, and that no photo can be read, without looking for anything", async () => {
    expect(await get("")).toEqual({ status: 200, body: { version: 1, accountId: null, photos: false, found: null } });
    await signInAs(alice);
    expect(await get("")).toEqual({ status: 200, body: { version: 1, accountId: alice.id, photos: false, found: null } });
    expect(lookups()).toEqual([]);
    plug.reader = async () => ({ state: "unreadable" });
    expect((await get("")).body).toMatchObject({ photos: true });
  });

  it("wait for the age answer, before anything about the request", async () => {
    for (const query of ["", "?words=Fictif", "?words="]) expect(await get(query, "")).toMatchObject({ status: 403, body: { code: "age_needed" } });
    expect(asked()).toEqual([]);
  });

  it("are refused when the request is another one", async () => {
    for (const query of ["?words=", "?words=%20", `?words=${"a".repeat(201)}`, "?words=a&words=b", "?text=a", "?words=a&more=1"]) expect(await get(query)).toEqual(refused("LABEL_REQUEST_INVALID"));
    expect(lookups()).toEqual([]);
  });

  it("give no half answer when one of the lookups fails, and say when the function isn't there yet", async () => {
    const whole = replies.get(FIND) as () => Response;
    replies.set(FIND, () => ((calls.at(-1)!.body as { p_query: LabelLookup }).p_query.from === "catalog" ? raise("broken", "XX000", 500)() : whole()));
    expect(await get("?words=Fictif")).toMatchObject({ status: 503 });
    replies.set(FIND, raise("WINES_REQUEST_INVALID", "22023", 400));
    expect(await get("?words=Fictif"), "words that the search refuses").toEqual(refused("LABEL_REQUEST_INVALID"));
    replies.set(FIND, raise("Could not find the function public.public_find_wines", "PGRST202", 404));
    expect(await get("?words=Fictif")).toMatchObject({ status: 503, body: { code: "not_ready" } });
  });
});

function form(accountId = alice.id, photo: Uint8Array = picture, more: object = {}) {
  const sent = new FormData();
  sent.set("request", JSON.stringify({ version: 1, accountId, ...more }));
  sent.set("photo", new File([Uint8Array.from(photo)], "photo", { type: "image/jpeg" }));
  return sent;
}
const post = async (body: BodyInit = form(), headers: Record<string, string> = {}) =>
  told(await POST(new Request(`${APP}/api/pilot/label`, { method: "POST", headers: { origin: APP, ...headers }, body })));
const FORM = { "content-type": "multipart/form-data; boundary=x" };

describe("a photo without a reader", () => {
  it("is refused before its body is read or counted, and only to somebody who is signed in", async () => {
    expect(await post()).toEqual(refused("SETUP_AUTH_REQUIRED"));
    await signInAs(alice);
    let reads = 0;
    const body = new ReadableStream({ pull: () => { reads += 1; } }, { highWaterMark: 0 });
    const answer = await POST(new Request(`${APP}/api/pilot/label`, { method: "POST", headers: { origin: APP, ...FORM }, body, duplex: "half" } as RequestInit));
    expect([await told(answer), reads]).toEqual([refused("LABEL_READER_OFF"), 0]);
    expect(asked()).not.toContain(START);
  });

  it("is refused from another site", async () => {
    await signInAs(alice);
    expect(await post(form(), { origin: "https://evil.example" })).toMatchObject({ status: 403, body: { code: "NOT_ALLOWED" } });
    expect(calls).toEqual([]);
  });
});

describe("a photo with a reader", () => {
  const seen: Uint8Array[] = [];
  const reads = (reading: unknown) => { plug.reader = (async (photo: Uint8Array) => { seen.push(photo); return reading; }) as LabelReader; };
  let token: string;
  beforeEach(async () => {
    seen.length = 0;
    reads({ state: "read", text: "Domaine Fictif\nLes Terrasses\n2019" });
    token = (await signInAs(alice)).access;
  });

  it("is counted under the person's own token, written again without its place, and gives one line of words", async () => {
    expect(await post()).toEqual({ status: 200, body: { version: 1, words: "Domaine Fictif Les Terrasses 2019" } });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [START, token]]);
    expect(calls[1].body).toEqual({});
    const { format, exif } = await sharp(seen[0]).metadata();
    expect([format, exif]).toEqual(["webp", undefined]);
  });

  it("is refused before it counts when it isn't theirs, isn't a photo or is no such request", async () => {
    expect(await post(form(victim.id))).toEqual(refused("ACCOUNT_CHANGED"));
    expect(await post(form(alice.id, new Uint8Array()))).toMatchObject({ status: MEDIA_REFUSALS.MEDIA_FILE_NOT_PHOTO.status, body: { code: "MEDIA_FILE_NOT_PHOTO" } });
    expect(await post(form(alice.id, new Uint8Array(MEDIA_MAX_BYTES + 1)))).toMatchObject({ status: 413, body: { code: "MEDIA_FILE_TOO_LARGE" } });
    expect(await post(new Uint8Array(MEDIA_MAX_BYTES + 200_000), FORM)).toMatchObject({ status: 413, body: { code: "MEDIA_FILE_TOO_LARGE" } });
    expect(await post(form(alice.id, picture, { more: 1 }))).toEqual(refused("LABEL_REQUEST_INVALID"));
    expect(await post("{}", { "content-type": "application/json" })).toEqual(refused("LABEL_REQUEST_INVALID"));
    expect(await post("--x\r\nnothing\r\n--x--", FORM)).toEqual(refused("LABEL_REQUEST_INVALID"));
    expect(await post("--x\r\nContent-Disposition: form-da", FORM)).toEqual(refused("LABEL_PHOTO_CUT"));
    expect([asked().includes(START), seen]).toEqual([false, []]);
  });

  it("is not read when the person may not, in the words for something that saves nothing", async () => {
    for (const code of ["SETUP_ACTOR_DISABLED", "PEOPLE_AGE_NEEDED", "PEOPLE_CONSENT_NEEDED"] as const) {
      replies.set(START, raise(code));
      expect(await post()).toEqual(refused(code));
    }
    for (const code of ["SAFETY_SUSPENDED", "SAFETY_SLOW_DOWN", "PEOPLE_NOT_JOINED"] as const) {
      replies.set(START, raise(code));
      expect(await post()).toMatchObject({ status: SAFETY_REFUSALS[code].status, body: { code, message: SAFETY_REFUSALS[code].message } });
    }
    replies.set(START, raise("Could not find the function public.start_label_reading", "PGRST202", 404));
    expect(await post()).toMatchObject({ status: 503, body: { code: "not_ready" } });
    replies.set(START, raise("broken", "XX000", 500));
    expect(await post()).toEqual(refused("LABEL_READER_FAILED"));
    expect(seen).toEqual([]);
  });

  it("counts, and says so in Media's words, when the file can't be opened", async () => {
    expect(await post(form(alice.id, new TextEncoder().encode("no photo")))).toMatchObject({ status: MEDIA_REFUSALS.MEDIA_FILE_NOT_PHOTO.status, body: { code: "MEDIA_FILE_NOT_PHOTO" } });
    expect([asked().at(-1), seen]).toEqual([START, []]);
  });

  it.each([
    [{ state: "several" }, "LABEL_SEVERAL"], [{ state: "unreadable" }, "LABEL_UNREADABLE"], [{ state: "read", text: " \u200b… " }, "LABEL_UNREADABLE"],
    [{ state: "read" }, "LABEL_READER_FAILED"], [null, "LABEL_READER_FAILED"],
  ] as const)("says what is wrong when the reader answers %j", async (reading, code) => {
    reads(reading);
    expect(await post()).toEqual(refused(code));
  });

  it("gives up on a reader that throws, or that takes too long, and stops it", async () => {
    plug.reader = async () => { throw new Error("Domaine Fictif"); };
    expect(await post()).toEqual(refused("LABEL_READER_FAILED"));
    const started = Promise.withResolvers<AbortSignal>();
    plug.reader = (_, stop) => { started.resolve(stop); return new Promise(() => {}); };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const answer = post();
    const stop = await started.promise;
    await vi.advanceTimersByTimeAsync(19_999);
    expect(stop.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect([await answer, stop.aborted]).toEqual([refused("LABEL_READER_FAILED"), true]);
  });

  it("waits for no third photo of the same person", async () => {
    const gate = Promise.withResolvers<{ state: "unreadable" }>();
    let open = 0;
    const both = Promise.withResolvers<void>();
    plug.reader = () => { open += 1; if (open === 2) both.resolve(); return gate.promise; };
    const two = [post(), post()];
    await both.promise;
    expect(await post()).toMatchObject({ status: MEDIA_REFUSALS.MEDIA_BUSY.status, body: { code: "MEDIA_BUSY" } });
    gate.resolve({ state: "unreadable" });
    expect(await Promise.all(two)).toEqual([refused("LABEL_UNREADABLE"), refused("LABEL_UNREADABLE")]);
  });
});
