// @vitest-environment node
import { createHash } from "node:crypto";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as sayAge } from "@/app/api/pilot/age/route";
import {
  MEDIA_REFUSALS, MEDIA_RIGHTS_VERSION, type DeleteRequest, type UploadReceipt, type UploadRequest,
} from "@/domains/pilot/media/port";
import { removeDeletedFiles } from "@/adapters/pilot/media/media-store";
import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { alice, calls, jar, refusal, replies, resetFakeAuth, signInAs, victim } from "@/lib/auth/fake-auth.test-helper";
import { answerMediaCommand, answerMediaRead } from "./media-http";

const { noteFailure, reportFailure, later } = vi.hoisted(() => ({
  noteFailure: vi.fn(), reportFailure: vi.fn(), later: [] as (() => Promise<void>)[],
}));
vi.mock("next/headers", () => ({ cookies: async () => jar }));
vi.mock("next/server", async (original) => ({ ...await original<object>(), after: (work: () => Promise<void>) => { later.push(work); } }));
vi.mock("@/lib/observability/note-failure", () => ({ noteFailure }));
vi.mock("@/lib/observability/failure-report", () => ({ reportFailure }));

const APP = "http://127.0.0.1:3140";
const SERVICE = "synthetic-service";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const photoId = id(50);
const object = `/storage/v1/object/member-media/${photoId}.webp`;
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const raise = (code: string) => () => Response.json({ code: "P0001", message: code, details: null, hint: null }, { status: 400 });
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** What the bucket holds, by address. */
const bucket = new Map<string, Uint8Array>();
/** Puts another answer in the place of the bucket's, for one method. */
let bucketFails: { on: string; answer: () => Response | Promise<Response> } | null;
/** Refuses a removal by its names, or lets it through with null. */
let storageRemoves: (names: string[]) => Response | null;
let picture: Uint8Array;

/** The bucket as the installed client talks to it. */
async function storage(method: string, path: string, body: unknown, headers: Headers): Promise<Response> {
  if (bucketFails?.on === method) return bucketFails.answer();
  if (method === "DELETE") {
    const names = (JSON.parse(String(body)) as { prefixes: string[] }).prefixes;
    const no = storageRemoves(names);
    if (no) return no;
    for (const name of names) bucket.delete(`${path}/${name}`);
    return Response.json([]);
  }
  const held = bucket.get(path);
  if (method === "GET") return held ? new Response(Uint8Array.from(held)) : Response.json({ statusCode: "404", error: "not_found", message: "Object not found" }, { status: 400 });
  if (headers.get("content-type") !== "image/webp") return Response.json({ statusCode: "415", error: "invalid_mime_type", message: "not supported" }, { status: 400 });
  if (held && headers.get("x-upsert") !== "true") return Response.json({ statusCode: "409", error: "Duplicate", message: "The resource already exists" }, { status: 400 });
  bucket.set(path, Uint8Array.from(body as Uint8Array));
  return Response.json({ Id: id(1), Key: `member-media/${photoId}.webp` });
}

beforeEach(async () => {
  resetFakeAuth(); bucket.clear(); bucketFails = null; storageRemoves = () => null; later.length = 0; noteFailure.mockClear(); reportFailure.mockClear();
  const auth = fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (!url.pathname.startsWith("/storage/")) return auth(input, init);
    const headers = new Headers(init.headers);
    calls.push({ what: `${init.method} ${url.pathname}`, token: null, apikey: headers.get("apikey"), body: null });
    return storage(String(init.method), url.pathname, init.body, headers);
  });
  vi.stubEnv("NEXT_PUBLIC_APP_URL", APP);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE);
  vi.stubEnv("TERROIR_AGE_COOKIE_SECRET", "s".repeat(64));
  picture ??= new Uint8Array(await sharp({ create: { width: 60, height: 40, channels: 3, background: "#7a2b3a" } })
    .withExif({ IFD0: { Make: "Example camera" }, IFD3: { GPSLatitude: "51/1 30/1 0/1" } }).withMetadata({ orientation: 6 }).jpeg().toBuffer());
  replies.set(rpc("start_media_upload"), () => Response.json({ state: "started", mediaId: photoId }));
  replies.set(rpc("finish_media_upload"), () => {
    const { p_stored: { width, height } } = calls.at(-1)!.body as { p_stored: { width: number; height: number } };
    return Response.json(receipt({ width, height }));
  });
  replies.set(rpc("claim_media_removals"), () => Response.json([]));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const upload = (file = picture, accountId = alice.id): UploadRequest => ({
  version: 1, accountId, operationKey: id(7),
  command: { kind: "upload", sourceSha256: sha256(file), sourceBytes: file.length, rights: "took_it", rightsVersion: MEDIA_RIGHTS_VERSION },
});
const receipt = (size = { width: 40, height: 60 }): UploadReceipt =>
  ({ version: 1, operationKey: id(7), replayed: false, command: upload().command, photo: { mediaId: photoId, ...size } });
const removal: DeleteRequest = { version: 1, accountId: alice.id, operationKey: id(8), command: { kind: "delete", mediaId: photoId } };
const removed = { version: 1, operationKey: id(8), replayed: false, command: removal.command, deletedAt: "2030-01-01T00:00:00.000000Z" };

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  answerMediaCommand(new Request(`${APP}/api/pilot/media`, { method: "POST", headers: { origin: APP, ...headers }, body }));
const [JSON_TYPE, FORM_TYPE] = [{ "content-type": "application/json" }, { "content-type": "multipart/form-data; boundary=x" }];
const json = (value: unknown) => post(JSON.stringify(value), JSON_TYPE);
/** A request whose body never ends, and how often somebody has asked for more of it. */
function endless(headers: Record<string, string>) {
  const body = { reads: 0 };
  const stream = new ReadableStream({ pull: () => { body.reads += 1; return new Promise<void>(() => {}); } }, { highWaterMark: 0 });
  const answer = answerMediaCommand(new Request(`${APP}/api/pilot/media`, { method: "POST", headers: { origin: APP, ...headers }, body: stream, duplex: "half" } as RequestInit));
  return { answer, body };
}
function form(request: unknown = upload(), file: Uint8Array = picture) {
  const sent = new FormData();
  sent.set("request", JSON.stringify(request));
  sent.set("photo", new File([Uint8Array.from(file)], "IMG_1.jpg", { type: "image/jpeg" }));
  return sent;
}
const get = (query: string, cookie = "") => answerMediaRead(new Request(`${APP}/api/pilot/media${query}`, { headers: cookie ? { cookie } : {} }));
const refused = (code: keyof typeof MEDIA_REFUSALS) => [MEDIA_REFUSALS[code].status, { code, message: MEDIA_REFUSALS[code].message }];
/** The status and the words. No answer may be kept by a browser or a server in between. */
const said = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return [response.status, await response.json()] as const;
};
const asked = () => calls.map(({ what }) => what);
/** The calls after the one that names the session's owner. */
const work = () => calls.filter(({ what }) => what !== "GET user").map(({ what, token, apikey }) => [what, apikey === SERVICE ? "server" : token]);

describe("sending a photo", () => {
  it("asks as the person, stores the rewritten photo with the server's key, and answers the receipt", async () => {
    const { access } = await signInAs(alice);
    expect(await said(await post(form()))).toEqual([200, receipt()]);
    expect(work()).toEqual([[rpc("start_media_upload"), access], [`POST ${object}`, "server"], [rpc("finish_media_upload"), "server"]]);
    expect(calls[1].body).toEqual({ p_operation_key: id(7), p_command: upload().command });
    const stored = bucket.get(object)!;
    expect(calls.at(-1)!.body).toEqual({ p_media_id: photoId, p_stored: { sha256: sha256(stored), storedBytes: stored.length, width: 40, height: 60 } });
    const header = await sharp(stored).metadata();
    expect([header.format, header.width, header.height, header.exif, header.orientation]).toEqual(["webp", 40, 60, undefined, undefined]);
    expect(noteFailure).not.toHaveBeenCalled();
    expect(later).toHaveLength(1); // files of deleted photos are removed after an upload too
  });

  it("gives the first receipt again for a known key, with or without the file, and stores nothing", async () => {
    await signInAs(alice);
    replies.set(rpc("start_media_upload"), () => Response.json({ state: "stored", receipt: { ...receipt(), replayed: true } }));
    for (const send of [() => post(form()), () => json(upload())]) expect(await said(await send())).toEqual([200, { ...receipt(), replayed: true }]);
    expect(asked().filter((what) => what !== "GET user")).toEqual([rpc("start_media_upload"), rpc("start_media_upload")]);
  });

  it("says when the file is still needed, isn't the one that was named, or is no photo", async () => {
    await signInAs(alice);
    expect(await said(await json(upload()))).toEqual(refused("MEDIA_FILE_NEEDED"));
    const other = Uint8Array.from(picture); other[picture.length - 3] ^= 1;
    const wrongLength = { ...upload(), command: { ...upload().command, sourceBytes: picture.length - 1 } };
    for (const sent of [form(upload(), other), form(upload(), new Uint8Array(0)), form(wrongLength)]) expect(await said(await post(sent))).toEqual(refused("MEDIA_FILE_CHANGED"));
    const words = new TextEncoder().encode("not a photo");
    expect(await said(await post(form(upload(words), words)))).toEqual(refused("MEDIA_FILE_NOT_PHOTO"));
    expect(bucket.size).toBe(0);
  });

  it.each([
    ...(["SAFETY_SLOW_DOWN", "SAFETY_SUSPENDED", "PEOPLE_NOT_JOINED", "PEOPLE_AGE_NEEDED", "PEOPLE_CONSENT_NEEDED"] as const).map((code) => [code, SAFETY_REFUSALS[code]] as const),
    ...(["SETUP_ACTOR_DISABLED", "MEDIA_KEY_CONFLICT", "MEDIA_NOT_FOUND"] as const).map((code) => [code, MEDIA_REFUSALS[code]] as const),
  ])("answers %s from the database with its own words, and stores nothing", async (code, { status, message }) => {
    await signInAs(alice);
    replies.set(rpc("start_media_upload"), raise(code));
    expect(await said(await post(form()))).toEqual([status, { code, message }]);
    expect(bucket.size).toBe(0);
  });

  it("does nothing for a page that shows somebody else's account", async () => {
    await signInAs(victim);
    for (const send of [() => post(form()), () => json(removal)]) expect(await said(await send())).toEqual(refused("ACCOUNT_CHANGED"));
    expect(new Set(asked())).toEqual(new Set(["GET user"]));
  });

  it("asks a signed-out person to sign in, and says 503 when Auth can't answer", async () => {
    expect(await said(await post(form()))).toEqual(refused("SETUP_AUTH_REQUIRED"));
    expect(noteFailure).not.toHaveBeenCalled();
    await signInAs(alice);
    replies.set("GET user", refusal(500));
    expect(await said(await post(form()))).toEqual(refused("MEDIA_UNCONFIRMED"));
    expect(noteFailure).toHaveBeenCalledWith(expect.objectContaining({ status: 500 }));
  });

  it("keeps the file that an earlier try of the same upload put there, and stores its size and digest", async () => {
    await signInAs(alice);
    const earlier = new Uint8Array(await sharp({ create: { width: 20, height: 30, channels: 3, background: "#123" } }).webp().toBuffer());
    bucket.set(object, earlier);
    expect(await said(await post(form()))).toEqual([200, receipt({ width: 20, height: 30 })]);
    expect(bucket.get(object)).toEqual(earlier);
    expect(calls.at(-1)!.body).toEqual({ p_media_id: photoId, p_stored: { sha256: sha256(earlier), storedBytes: earlier.length, width: 20, height: 30 } });
  });

  it("promises nothing when the bucket or the last step fails", async () => {
    await signInAs(alice);
    // The file can be there from an earlier try without being the reason for this failure.
    bucket.set(object, new Uint8Array(await sharp(picture).webp().toBuffer()));
    bucketFails = { on: "POST", answer: () => Response.json({ statusCode: "500", message: "down" }, { status: 500 }) };
    expect(await said(await post(form()))).toEqual(refused("MEDIA_UNCONFIRMED"));
    expect(asked()).not.toContain(rpc("finish_media_upload"));
    bucketFails = null;
    for (const last of [() => Response.json(null), () => Response.json({ surprise: true }), refusal(500), raise("SOMETHING_ELSE")]) {
      noteFailure.mockClear();
      replies.set(rpc("finish_media_upload"), last);
      expect(await said(await post(form()))).toEqual(refused("MEDIA_UNCONFIRMED"));
      expect(noteFailure).toHaveBeenCalled();
    }
    expect(noteFailure).toHaveBeenLastCalledWith(expect.objectContaining({ message: "SOMETHING_ELSE" }));
    replies.set(rpc("finish_media_upload"), raise("MEDIA_NOT_FOUND"));
    expect(await said(await post(form()))).toEqual(refused("MEDIA_NOT_FOUND"));
    expect(later).toEqual([]);
    expect(bucket.has(object)).toBe(true); // an earlier try put it there, and it may be stored
  });

  it("leaves the file it has just put there when the photo was deleted meanwhile: another try may have stored it, and a report may name it", async () => {
    await signInAs(alice);
    replies.set(rpc("finish_media_upload"), raise("MEDIA_NOT_FOUND"));
    expect(await said(await post(form()))).toEqual(refused("MEDIA_NOT_FOUND"));
    expect(asked()).toContain(`POST ${object}`);
    expect(asked().filter((what) => what.startsWith("DELETE"))).toEqual([]);
    expect(bucket.has(object)).toBe(true);
  });

  it("does not pass on a receipt for something else", async () => {
    await signInAs(alice);
    replies.set(rpc("finish_media_upload"), () => Response.json({ ...receipt(), operationKey: id(9) }));
    expect(await said(await post(form()))).toEqual(refused("MEDIA_UNCONFIRMED"));
    expect(noteFailure).toHaveBeenLastCalledWith(null, "RECEIPT_MISMATCH");
  });

  it("prepares one photo at a time for one person, and the next one after that", async () => {
    await signInAs(alice);
    const both = await Promise.all([post(form()), post(form())]);
    const statuses = both.map(({ status }) => status);
    expect(statuses.sort()).toEqual([200, 503]);
    expect(await said(both.find(({ status }) => status === 503)!)).toEqual(refused("MEDIA_BUSY"));
    expect((await post(form())).status).toBe(200);
  });

  it("holds up nobody else, nor the next try of a person whose bucket or database call hangs", async () => {
    await signInAs(alice);
    let answer = (_: Response) => {};
    const hang = () => new Promise<Response>((resolve) => { answer = resolve; });
    for (const [where, stop, late] of [
      [`POST ${object}`, () => { bucketFails = { on: "POST", answer: () => { bucketFails = null; return hang(); } }; }, () => Response.json({ Id: id(1), Key: object })],
      [rpc("finish_media_upload"), () => { replies.set(rpc("finish_media_upload"), [hang, () => Response.json(receipt())]); }, () => Response.json(receipt())],
    ] as const) {
      replies.set(rpc("finish_media_upload"), () => Response.json(receipt()));
      calls.length = 0;
      stop();
      const hanging = post(form());
      let isOver = false;
      void hanging.then(() => { isOver = true; });
      await vi.waitFor(() => expect(asked()).toContain(where));
      expect(await said(await post(form())), where).toEqual([200, receipt()]);
      expect(isOver, where).toBe(false);
      answer(late());
      expect((await hanging).status, where).toBe(200);
    }

    // The database answers neither person before both have asked, so their photos are prepared at the same time.
    const held: (() => void)[] = [];
    replies.set(rpc("start_media_upload"), () => new Promise<Response>((resolve) => {
      held.push(() => resolve(Response.json({ state: "started", mediaId: photoId })));
      if (held.length === 2) for (const go of held) go();
    }));
    replies.set(rpc("finish_media_upload"), () => Response.json(receipt()));
    const hers = post(form());
    await vi.waitFor(() => expect(held).toHaveLength(1));
    await signInAs(victim);
    const theirs = post(form(upload(picture, victim.id)));
    expect([(await hers).status, (await theirs).status]).toEqual([200, 200]);
  });

  it("gives up every request to the database and the bucket after a minute", async () => {
    await signInAs(alice);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const answers = fetch;
    const limits: unknown[] = [];
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes("/auth/")) limits.push(timeout.mock.results.findIndex(({ value }) => value === init?.signal));
      return answers(input, init);
    });
    expect((await post(form())).status).toBe(200);
    expect(limits).toEqual([0, 1, 2]); // the start as the person, the file, and the finish
    expect(timeout.mock.calls).toEqual([[60_000], [60_000], [60_000]]);
    timeout.mockRestore();
  });

  it("stores nothing without the server's key, and does not use up a try", async () => {
    await signInAs(alice);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    expect(await said(await post(form()))).toEqual(refused("MEDIA_UNCONFIRMED"));
    expect(asked()).toEqual(["GET user"]);
  });
});

describe("the body of a request", () => {
  it("is refused as too large when the web server may have cut it, with its length said or not", async () => {
    await signInAs(alice);
    // The web server leaves out the piece, of up to 65,536 bytes, that would go over its own limit.
    const cut = new Uint8Array(10_485_760 - 65_536);
    expect(await said(await post("x", { ...FORM_TYPE, "content-length": String(cut.length) }))).toEqual(refused("MEDIA_FILE_TOO_LARGE"));
    expect(await said(await post(cut, FORM_TYPE))).toEqual(refused("MEDIA_FILE_TOO_LARGE"));
    const file = new Uint8Array(10_000_001);
    const named = { ...upload(file), command: { ...upload(file).command, sourceBytes: 10_000_000 } };
    for (const request of [upload(file), named]) expect(await said(await post(form(request, file)))).toEqual(refused("MEDIA_FILE_TOO_LARGE"));
  });

  it("may hold the largest photo there is", async () => {
    await signInAs(alice);
    const file = new Uint8Array(10_000_000);
    file.set(picture);
    replies.set(rpc("finish_media_upload"), () => Response.json({ ...receipt(), command: upload(file).command }));
    expect(await said(await post(form(upload(file), file)))).toEqual([200, { ...receipt(), command: upload(file).command }]);
  });

  it("that never ends is given up after a minute, or sooner without a photo, and can be sent again", async () => {
    await signInAs(alice);
    vi.useFakeTimers();
    for (const [headers, seconds] of [[FORM_TYPE, 60], [JSON_TYPE, 5]] as const) {
      noteFailure.mockClear();
      const { answer } = endless(headers);
      await vi.advanceTimersByTimeAsync(seconds * 1000);
      expect(await said(await answer)).toEqual([408, { code: "REQUEST_TIMEOUT", message: "The request didn't finish sending. Try again. Nothing will be saved twice." }]);
      expect(noteFailure).not.toHaveBeenCalled();
      expect(asked()).not.toContain(rpc("start_media_upload"));
    }
  });

  it("is not read when this person already has two forms here, which can hold 10 MB each", async () => {
    await signInAs(alice);
    vi.useFakeTimers();
    const halfAMinute = () => vi.advanceTimersByTimeAsync(30_000);
    const first = endless(FORM_TYPE);
    await halfAMinute();
    const second = endless(FORM_TYPE);
    const isFull = async () => {
      const { answer, body } = endless(FORM_TYPE);
      expect(await said(await answer)).toEqual(refused("MEDIA_BUSY"));
      expect(body.reads).toBe(0);
    };
    await vi.advanceTimersByTimeAsync(1);
    expect([first.body.reads, second.body.reads]).toEqual([1, 1]);
    await isFull();
    // A request without a photo is small, and other people have places of their own.
    replies.set(rpc("delete_media"), () => Response.json(removed));
    expect(await said(await json(removal))).toEqual([200, removed]);
    await signInAs(victim);
    const theirs = endless(FORM_TYPE);
    await vi.advanceTimersByTimeAsync(1);
    expect(theirs.body.reads).toBe(1);
    // A place is free again when its form is over, whatever became of it.
    await signInAs(alice);
    await halfAMinute();
    expect((await first.answer).status).toBe(408);
    const next = endless(FORM_TYPE);
    await vi.advanceTimersByTimeAsync(1);
    expect(next.body.reads).toBe(1);
    await isFull();
    await halfAMinute(); await halfAMinute();
    for (const { answer } of [second, theirs, next]) expect((await answer).status).toBe(408);
    vi.useRealTimers();
    for (let time = 0; time < 3; time += 1) expect((await post(form())).status).toBe(200);
  });

  it("is not read when it comes from another site, or is of another type", async () => {
    await signInAs(alice);
    for (const origin of ["https://elsewhere.example", `${APP}.example`, "http://127.0.0.1", "null", ""]) {
      const { answer, body } = endless({ ...FORM_TYPE, origin });
      expect(await said(await answer), origin).toEqual([403, { code: "NOT_ALLOWED", message: "Request not allowed." }]);
      expect(body.reads).toBe(0);
    }
    const bare = new Request(`${APP}/api/pilot/media`, { method: "POST", headers: JSON_TYPE, body: JSON.stringify(removal) }); // names no origin
    expect((await answerMediaCommand(bare)).status).toBe(403);
    for (const type of [
      "text/plain", "application/jsonp", "application/x-www-form-urlencoded", "multipart/mixed; boundary=x", "multipart/form-data",
      "multipart/form-data; boundary=", "multipart/form-data; boundary=x; boundary=y", "text/plain, application/json", "",
    ]) {
      const { answer, body } = endless({ "content-type": type });
      expect(await said(await answer), type).toEqual(refused("MEDIA_REQUEST_INVALID"));
      expect(body.reads).toBe(0);
    }
    expect(new Set(asked())).toEqual(new Set(["GET user"]));
    replies.set(rpc("delete_media"), () => Response.json(removed));
    for (const type of ["application/json; charset=utf-8", "Application/JSON"]) expect((await post(JSON.stringify(removal), { "content-type": type })).status).toBe(200);
  });

  it("holds no more than 16 KB besides the photo", async () => {
    await signInAs(alice);
    replies.set(rpc("delete_media"), () => Response.json(removed));
    const padded = (request: unknown, length: number) => JSON.stringify(request).padEnd(length);
    expect((await post(padded(removal, 16_384), JSON_TYPE)).status).toBe(200);
    expect(await said(await post(padded(removal, 16_385), JSON_TYPE))).toEqual(refused("MEDIA_REQUEST_INVALID"));
    const long = (length: number) => { const sent = form(); sent.set("request", padded(upload(), length)); return sent; };
    expect((await post(long(16_384))).status).toBe(200);
    expect(await said(await post(long(16_385)))).toEqual(refused("MEDIA_REQUEST_INVALID"));
  });

  it("is refused when it is anything but one request, with one photo for an upload", async () => {
    await signInAs(alice);
    const wrong = (change: (sent: FormData) => void, request: unknown = upload()) => { const sent = form(request); change(sent); return sent; };
    const photo = () => new File([Uint8Array.from(picture)], "IMG_2.jpg");
    const forms = [
      wrong((sent) => sent.delete("photo")), wrong((sent) => sent.delete("request")), wrong((sent) => sent.set("photo", "words")),
      wrong((sent) => sent.append("photo", photo())), wrong((sent) => sent.append("more", "1")), wrong((sent) => sent.set("request", "{")),
      wrong((sent) => sent.set("request", photo())), wrong(() => {}, removal), wrong(() => {}, { ...upload(), actorId: id(3) }),
    ];
    const bodies = ["", "{", "null", new Uint8Array([0xff]), JSON.stringify({ ...removal, version: 2 })];
    const answers = [...forms.map((sent) => () => post(sent)), ...bodies.map((body) => () => post(body, JSON_TYPE)),
      ...["", "--x", "--x--x--x"].map((body) => () => post(body, FORM_TYPE))];
    for (const answer of answers) expect(await said(await answer())).toEqual(refused("MEDIA_REQUEST_INVALID"));
    expect(new Set(asked())).toEqual(new Set(["GET user"]));
  });
});

describe("deleting a photo", () => {
  it("is done as the person, and answers the receipt", async () => {
    const { access } = await signInAs(alice);
    replies.set(rpc("delete_media"), () => Response.json(removed));
    expect(await said(await json(removal))).toEqual([200, removed]);
    expect(work()).toEqual([[rpc("delete_media"), access]]);
    expect(calls.at(-1)!.body).toEqual({ p_operation_key: id(8), p_command: removal.command });
    replies.set(rpc("delete_media"), raise("MEDIA_NOT_FOUND"));
    expect(await said(await json(removal))).toEqual(refused("MEDIA_NOT_FOUND"));
  });

  it("removes the files of photos that were deleted a while ago, after the answer", async () => {
    await signInAs(alice);
    replies.set(rpc("delete_media"), () => Response.json(removed));
    replies.set(rpc("claim_media_removals"), () => Response.json([photoId, id(51)]));
    replies.set(rpc("confirm_media_removed"), () => Response.json([photoId, id(51)]));
    bucket.set(object, picture);
    await json(removal);
    expect(later).toHaveLength(1);
    expect(bucket.size).toBe(1);
    calls.length = 0;
    await later[0]();
    expect(bucket.size).toBe(0);
    expect(work()).toEqual([[rpc("claim_media_removals"), "server"], ["DELETE /storage/v1/object/member-media", "server"], [rpc("confirm_media_removed"), "server"]]);
    expect([calls[0].body, calls[2].body]).toEqual([{ p_limit: 10 }, { p_media_ids: [photoId, id(51)] }]);
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it("removes each file on its own when they can't go together, so that a bad one holds up no other", async () => {
    await signInAs(alice);
    replies.set(rpc("delete_media"), () => Response.json(removed));
    replies.set(rpc("claim_media_removals"), () => Response.json([photoId, id(51), id(52)]));
    replies.set(rpc("confirm_media_removed"), () => Response.json([photoId, id(52)]));
    await json(removal);
    calls.length = 0;
    const tried: string[][] = [];
    storageRemoves = (names) => { tried.push(names); return names.includes(`${id(51)}.webp`) ? Response.json({ message: "bad" }, { status: 500 }) : null; };
    await later[0]();
    const files = [photoId, id(51), id(52)].map((one) => `${one}.webp`);
    expect([tried[0], tried.slice(1).flat().sort()]).toEqual([files, files]);
    expect(calls.at(-1)).toMatchObject({ what: rpc("confirm_media_removed"), body: { p_media_ids: [photoId, id(52)] } });
    expect(reportFailure).toHaveBeenCalledTimes(1);
    storageRemoves = (names) => names.length > 1 ? Response.json({ message: "bad" }, { status: 500 }) : null;
    await later[0]();
    expect(calls.at(-1)!.body).toEqual({ p_media_ids: [photoId, id(51), id(52)] });
    expect(reportFailure).toHaveBeenCalledTimes(2); // it worked out, but something is wrong there
  });

  it("goes on to the next files when the first ones can't be removed, so that those never hold up the rest", async () => {
    const all = Array.from({ length: 25 }, (_, n) => id(100 + n)), bad = new Set(all.slice(0, 10).map((one) => `${one}.webp`));
    replies.set(rpc("claim_media_removals"), () => Response.json(all));
    replies.set(rpc("confirm_media_removed"), () => Response.json(all.slice(10)));
    storageRemoves = (names) => names.some((name) => bad.has(name)) ? Response.json({ message: "bad" }, { status: 500 }) : null;
    expect(await removeDeletedFiles(100)).toMatchObject({ claimed: 25, confirmed: 15, failure: expect.anything() });
    expect(calls.at(-1)).toMatchObject({ what: rpc("confirm_media_removed"), body: { p_media_ids: all.slice(10) } });
  });

  it("records a refusal of the database too, and an answer that makes no sense, because nobody waits for one", async () => {
    await signInAs(alice);
    replies.set(rpc("delete_media"), () => Response.json(removed));
    await json(removal);
    replies.set(rpc("claim_media_removals"), raise("MEDIA_REQUEST_INVALID"));
    await later[0]();
    expect(reportFailure).toHaveBeenLastCalledWith(expect.objectContaining({ status: 500, error: expect.objectContaining({ message: "MEDIA_REQUEST_INVALID" }) }));
    replies.set(rpc("claim_media_removals"), () => Response.json([photoId]));
    replies.set(rpc("confirm_media_removed"), raise("MEDIA_NOT_FOUND"));
    await later[0]();
    expect(reportFailure).toHaveBeenLastCalledWith(expect.objectContaining({ status: 500, error: expect.objectContaining({ message: "MEDIA_NOT_FOUND" }) }));
    replies.set(rpc("confirm_media_removed"), () => Response.json({ surprise: true }));
    await later[0]();
    expect(reportFailure).toHaveBeenLastCalledWith(expect.objectContaining({ status: 500, error: expect.objectContaining({ name: "ZodError" }) }));
  });

  it("confirms no removal that the bucket refused, records it, and asks the bucket nothing when there is nothing to remove", async () => {
    await signInAs(alice);
    replies.set(rpc("delete_media"), () => Response.json(removed));
    await json(removal);
    calls.length = 0;
    await later[0]();
    expect(asked()).toEqual([rpc("claim_media_removals")]);
    replies.set(rpc("claim_media_removals"), () => Response.json([photoId]));
    bucketFails = { on: "DELETE", answer: () => Response.json({ message: "down" }, { status: 500 }) };
    await later[0]();
    expect(asked()).not.toContain(rpc("confirm_media_removed"));
    expect(reportFailure).toHaveBeenCalledWith(expect.objectContaining({ route: "/api/pilot/media", operation: "POST", status: 500 }));
  });
});

describe("loading a photo", () => {
  const visitor = async () => (await sayAge(new Request(`${APP}/api/pilot/age`, {
    method: "POST", headers: { origin: APP }, body: JSON.stringify({ oldEnough: true, ruleVersion: "age-1" }),
  }))).headers.getSetCookie()[0].split(";")[0];
  const yes = (name: string) => replies.set(rpc(name), () => Response.json(true));
  beforeEach(() => { bucket.set(object, picture); });

  it("sends the picture's bytes to a member who may see it, for this site only and never kept", async () => {
    const { access } = await signInAs(alice);
    yes("read_media");
    const response = await get(`?id=${photoId}`);
    expect([response.status, new Uint8Array(await response.arrayBuffer())]).toEqual([200, picture]);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "image/webp", "cache-control": "no-store", vary: "Cookie", "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin", "content-disposition": "inline",
    });
    expect(work()).toEqual([[rpc("read_media"), access], [`GET ${object}`, "server"]]);
    expect(calls[1].body).toEqual({ p_media_id: photoId });
  });

  it("gives a member who may not see it the answer of a missing one, and never asks for them as a visitor", async () => {
    await signInAs(alice);
    yes("public_read_media");
    replies.set(rpc("read_media"), () => Response.json(false));
    expect(await said(await get(`?id=${photoId}`, await visitor()))).toEqual(refused("MEDIA_NOT_FOUND"));
    expect(asked()).toEqual(["GET user", rpc("read_media")]);
  });

  it("answers a visitor, and an account that has not joined or is turned off, after the age question", async () => {
    yes("public_read_media");
    const cookie = await visitor();
    expect((await said(await get(`?id=${photoId}`)))).toEqual([403, { code: "age_needed", message: expect.any(String) }]);
    expect(asked()).toEqual([]);
    expect((await get(`?id=${photoId}`, cookie)).status).toBe(200);
    expect(work()).toEqual([[rpc("public_read_media"), "server"], [`GET ${object}`, "server"]]);
    await signInAs(alice);
    const notJoined = { version: 1, view: "me", state: "not_joined", accountId: alice.id, marked: false };
    for (const [code, membership] of [["PEOPLE_NOT_JOINED", () => Response.json(notJoined)], ["SETUP_ACTOR_DISABLED", raise("SETUP_ACTOR_DISABLED")]] as const) {
      replies.set(rpc("read_media"), raise(code));
      replies.set(rpc("read_my_membership"), membership);
      expect((await get(`?id=${photoId}`, cookie)).status, code).toBe(200);
      calls.length = 0;
      expect(await said(await get(`?id=${photoId}`)), code).toEqual([403, { code: "age_needed", message: expect.any(String) }]);
      expect(asked()).not.toContain(rpc("public_read_media"));
      expect(asked()).not.toContain(`GET ${object}`);
    }
    replies.set(rpc("public_read_media"), () => Response.json(false));
    expect(await said(await get(`?id=${photoId}`, cookie))).toEqual(refused("MEDIA_NOT_FOUND"));
  });

  it("asks as a member when the person joined between the two questions", async () => {
    await signInAs(alice);
    yes("public_read_media");
    replies.set(rpc("read_media"), [raise("PEOPLE_NOT_JOINED"), () => Response.json(false)]);
    const profile = { memberId: id(5), handle: "example_person", displayName: "Example person", audience: "followers", profileVersion: 1 };
    replies.set(rpc("read_my_membership"), () => Response.json({
      version: 1, view: "me", state: "joined", accountId: alice.id, marked: true, tenantId: id(6), profile, ageConfirmed: true, consent: "given",
    }));
    expect(await said(await get(`?id=${photoId}`, await visitor()))).toEqual(refused("MEDIA_NOT_FOUND"));
    expect(asked()).not.toContain(rpc("public_read_media"));
  });

  it("asks a person to sign in again when the database no longer knows them, for one photo and for their own list", async () => {
    await signInAs(alice);
    for (const name of ["read_media", "read_my_media"]) replies.set(rpc(name), raise("SETUP_AUTH_REQUIRED"));
    for (const query of [`?id=${photoId}`, "?view=mine"]) expect(await said(await get(query)), query).toEqual(refused("SETUP_AUTH_REQUIRED"));
  });

  it("passes the picture on as it comes, without waiting for all of it", async () => {
    await signInAs(alice);
    yes("read_media");
    bucketFails = { on: "GET", answer: () => new Response(new ReadableStream({ start: (stream) => stream.enqueue(picture.slice(0, 5)) })) }; // never ends
    const reader = (await get(`?id=${photoId}`)).body!.getReader();
    expect((await reader.read()).value).toEqual(picture.slice(0, 5));
    await reader.cancel();
  });

  it("says 503 and records it when the bucket can't give a photo that may be seen", async () => {
    await signInAs(alice);
    yes("read_media");
    bucket.clear();
    expect((await get(`?id=${photoId}`)).status).toBe(503);
    expect(noteFailure).toHaveBeenCalledWith(expect.objectContaining({ statusCode: "404" }));
  });
});

describe("a person's own photos", () => {
  const page = { version: 1, view: "mine", accountId: alice.id, photos: [], next: null };

  it("come a page at a time, as the person", async () => {
    const { access } = await signInAs(alice);
    replies.set(rpc("read_my_media"), () => Response.json(page));
    expect(await said(await get("?view=mine"))).toEqual([200, page]);
    expect((await get(`?view=mine&after=${id(9)}`)).status).toBe(200);
    expect(calls.filter(({ what }) => what === rpc("read_my_media")).map(({ token, body }) => [token, body])).toEqual([[access, { p_after: null }], [access, { p_after: id(9) }]]);
  });

  it("are no answer when they are another account's", async () => {
    await signInAs(alice);
    replies.set(rpc("read_my_media"), () => Response.json({ ...page, accountId: victim.id }));
    expect((await get("?view=mine")).status).toBe(503);
  });

  it("need a sign-in, and a question that makes sense", async () => {
    for (const query of ["?view=mine", "", "?id=1"]) expect((await get(query)).status, query).toBe(401);
    await signInAs(alice);
    const wrong = ["", "?id=1", "?view=all", `?view=mine&id=${photoId}`, `?id=${photoId}&id=${photoId}`, `?id=${photoId}&size=1`, "?view=mine&after=x"];
    for (const query of wrong) expect(await said(await get(query)), query).toEqual([400, { code: "MEDIA_REQUEST_INVALID", message: "Something in this request isn't right." }]);
    expect(new Set(asked())).toEqual(new Set(["GET user"]));
    replies.set("GET user", refusal(500));
    expect((await get("")).status).toBe(503);
  });
});

// Last, because what was opened is remembered for an hour.
describe("a photo that can't be opened", () => {
  it("opens a file that always fails only so many times in an hour, and other people's photos still", async () => {
    await signInAs(alice);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * 3_600_000 });
    const broken = picture.slice(0, picture.length - 200);
    const again = async (who = alice.id) => (await post(form(upload(broken, who), broken))).status;
    const tries = [];
    for (let n = 0; n < 120; n += 1) tries.push(await again());
    expect(new Set(tries)).toEqual(new Set([MEDIA_REFUSALS.MEDIA_FILE_DAMAGED.status]));
    expect(await said(await post(form(upload(broken), broken)))).toEqual([429, { code: "SAFETY_SLOW_DOWN", message: SAFETY_REFUSALS.SAFETY_SLOW_DOWN.message }]);
    await signInAs(victim);
    expect(await again(victim.id)).toBe(MEDIA_REFUSALS.MEDIA_FILE_DAMAGED.status);
    await signInAs(alice);
    vi.setSystemTime(Date.now() + 3_600_001);
    expect(await again()).toBe(MEDIA_REFUSALS.MEDIA_FILE_DAMAGED.status);
  });
});
