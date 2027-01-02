// @vitest-environment node
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LEARN_REFUSALS, learnRequestSchema } from "@/domains/pilot/learn/port";
import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { setAgeCookie } from "@/lib/pilot/age-cookie";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100", SERVER_KEY = "synthetic-server-key";
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const [WRITE, READ, MINE, PUBLIC, ME] = ["write_lesson", "read_lessons", "read_my_lessons", "public_lessons", "read_my_membership"].map(rpc);
const [lessonId, wineId, editionId, memberId, operationKey, third] = ["a1", "a2", "a3", "b1", "e1", "c3"].map((end) => `00000000-0000-4000-8000-0000000000${end}`);

const raise = (message: string, code = "42501", status = 403) => () => Response.json({ code, message, details: null, hint: null }, { status });
const says = (value: unknown) => () => Response.json(value);
const missing = (name: string) => raise(`Could not find the function public.${name}`, "PGRST202", 404);
const asked = () => calls.map(({ what }) => what);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, ...await response.json() as object };
};
const get = async (query: string, cookie = "") => told(await GET(new Request(`${ORIGIN}/api/pilot/learn${query}`, { headers: cookie ? { cookie } : {} })));
const send = (body: BodyInit, headers: Record<string, string> = { Origin: ORIGIN }) => POST(new Request(`${ORIGIN}/api/pilot/learn`, { method: "POST", headers, body, duplex: "half" } as RequestInit));
const written = (command: object, more: object = {}) => JSON.stringify({ version: 1, accountId: alice.id, operationKey, command, ...more });
const post = async (command: object, more?: object) => told(await send(written(command, more)));
const signIn = async () => (await signInAs(alice)).access;
function saidYes(): string {
  const response = NextResponse.json({});
  expect(setAgeCookie(response)).toBe(true);
  return response.headers.getSetCookie()[0].split(";")[0];
}

const at = "2026-12-28T10:00:00.000000Z", terroir = { kind: "terroir" };
const content = {
  title: "A quiet place", summary: "Where a bottle rests.", sections: [{ heading: "Cool", text: "Keep it cool." }],
  sources: [{ title: "An example page", by: "Example", url: "https://example.com/" }], wines: [],
};
const publish = { kind: "publish", author: terroir, content };
const revise = { kind: "revise", lessonId, expectedVersion: 1, note: "Clearer words.", content };
const saved = { version: 1, operationKey, replayed: false, lessonId, outcome: "done" };
const UNSURE = "We don't know if this went through. Try again in a moment.";
const NOTHING = expect.stringContaining("this try changed nothing") as string;

const published = { lessonId, author: terroir, version: 1, publishedAt: at, changedAt: at };
const row = { ...published, title: content.title, summary: content.summary, finished: null };
const bodies = {
  lessons: { rows: [row], next: "next page" },
  lesson: { ...published, ...content, changes: [], mine: null },
  finished: { rows: [{ lessonId, finished: { version: 1, at }, lesson: null }], next: null },
  authoring: { rows: [{ ...published, title: null }], next: null, authors: [terroir] },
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

describe("what a person does with a lesson", () => {
  it.each([
    ["save_lesson_progress", { kind: "finish", lessonId, version: 1 }, { finished: { version: 1, at } }],
    ["save_lesson_progress", { kind: "unfinish", lessonId }, {}],
    ["write_lesson", publish, { published: { version: 1, at } }],
    ["write_lesson", revise, { published: { version: 2, at } }],
    ["write_lesson", { kind: "remove", lessonId }, {}],
  ])("goes whole to %s, with their token and their key: $kind", async (fn, command, more) => {
    const token = await signIn(), name = rpc(fn), answer = { ...saved, kind: command.kind, ...more };
    replies.set(name, says(answer));
    expect(await post(command)).toEqual({ status: 200, ...answer });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [name, token]]);
    expect(calls[1].body).toEqual({ p_operation_key: operationKey, p_command: command });
    // An answer to another request is no answer. Only `publish` can't know the lesson's id beforehand.
    const wrongs = [{ ...answer, operationKey: third }, { ...answer, kind: "elsewhere" }, ...("lessonId" in command ? [{ ...answer, lessonId: third }] : [])];
    for (const wrong of wrongs) {
      replies.set(name, says(wrong));
      expect(await post(command)).toMatchObject({ status: 503, code: "LEARN_UNCONFIRMED", message: UNSURE });
    }
    // Someone else signed in since the page was opened: nothing of theirs is touched.
    calls.length = 0;
    expect(await post(command, { accountId: third })).toEqual({ status: 409, code: "ACCOUNT_CHANGED", message: LEARN_REFUSALS.ACCOUNT_CHANGED.message });
    expect(asked()).toEqual(["GET user"]);
    replies.set(name, missing(fn));
    expect(await post(command)).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(name, () => Response.json({ code: "PGRST202", message: "Could not find the function", details: null, hint: `Perhaps you meant to call the function public.${fn}(p_key)` }, { status: 404 }));
    expect(await post(command)).toMatchObject({ status: 503, code: "LEARN_UNAVAILABLE", message: NOTHING });
  });

  it("hands a producer's lesson on, so that the database refuses it in the port's words", async () => {
    await signIn();
    replies.set(WRITE, raise("LEARN_NOT_AUTHOR"));
    const command = { ...publish, author: { kind: "producer", pageId: third } };
    expect(await post(command)).toEqual({ status: 403, code: "LEARN_NOT_AUTHOR", message: LEARN_REFUSALS.LEARN_NOT_AUTHOR.message });
    expect(calls.at(-1)?.body).toEqual({ p_operation_key: operationKey, p_command: command });
  });

  it("keeps the words of a refusal, its own and those of People", async () => {
    await signIn();
    for (const [code, { status, message }] of Object.entries(LEARN_REFUSALS)) {
      replies.set(WRITE, raise(code));
      expect(await post(publish)).toEqual({ status, code, message });
    }
    replies.set(WRITE, raise("PEOPLE_NOT_FOUND"));
    expect(await post(publish)).toMatchObject({ status: 404, message: PEOPLE_REFUSALS.PEOPLE_NOT_FOUND.message });
  });

  it("says that nothing changed only when that is sure", async () => {
    await signIn();
    replies.set(WRITE, raise("deadlock detected", "40P01", 500));
    expect(await post(publish)).toMatchObject({ status: 503, code: "LEARN_UNAVAILABLE", message: NOTHING });
    for (const unsure of [raise("canceling statement", "57014", 500), raise("something nobody named", "P0001", 400)]) {
      replies.set(WRITE, unsure);
      expect(await post(publish)).toMatchObject({ status: 503, code: "LEARN_UNCONFIRMED", message: UNSURE });
    }
  });

  it("asks nothing of the database for a visitor, another site or a broken request", async () => {
    expect(await post(publish)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    for (const headers of [{ Origin: "https://elsewhere.example" }, {}] as Record<string, string>[]) expect(await told(await send(written(publish), headers))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    for (const command of [{ kind: "publish" }, { ...publish, actorId: third }, { ...publish, content: { ...content, title: " " } }, { kind: "finish", lessonId }, { kind: "toString" }]) {
      expect(await post(command)).toMatchObject({ status: 400, code: "LEARN_REQUEST_INVALID" });
    }
    for (const body of [written(publish).padEnd(196609), "{"]) expect(await told(await send(body))).toMatchObject({ status: 400, code: "LEARN_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });

  it("takes the longest lesson there can be, with every letter escaped", async () => {
    await signIn();
    const long = (letters: number) => "🍷".repeat(letters / 2 - 1) + "ab";
    const command = { ...revise, expectedVersion: 1_000_000, note: long(300), content: {
      title: long(100), summary: long(200), sections: Array.from({ length: 8 }, () => ({ heading: long(80), text: long(2000) })),
      sources: Array.from({ length: 12 }, () => ({ title: long(200), by: long(120), url: "https://example.com/".padEnd(500, "a") })),
      wines: Array.from({ length: 12 }, (_, index) => ({ wineId: `${wineId.slice(0, -2)}${10 + index}`, editionId })),
    } };
    const body = written(command).replace(/"([^"]*)"/gu, (_, inside: string) => `"${Array.from({ length: inside.length }, (_unit, index) => `\\u${inside.charCodeAt(index).toString(16).padStart(4, "0")}`).join("")}"`);
    expect(learnRequestSchema.safeParse(JSON.parse(body)).error).toBeUndefined();
    expect(body.length).toBeGreaterThan(170_000);
    replies.set(WRITE, says({ ...saved, kind: "revise", published: { version: 2, at } }));
    expect(await told(await send(body))).toMatchObject({ status: 200 });
    expect(calls.at(-1)?.body).toEqual({ p_operation_key: operationKey, p_command: command });
  });

  it("gives up on a body that never ends, before it calls anything", async () => {
    await signIn();
    vi.useFakeTimers();
    try {
      const answer = send(new ReadableStream({ start: (stream) => { stream.enqueue(new TextEncoder().encode("{")); } }));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await told(await answer)).toMatchObject({ status: 408, code: "REQUEST_TIMEOUT" });
    } finally { vi.useRealTimers(); }
    expect(calls).toEqual([]);
  });
});

describe("reading lessons", () => {
  const SHARED = [
    ["lessons", "?view=lessons", { view: "lessons" }],
    ["lessons", `?view=lessons&wineId=${wineId}&editionId=${editionId}&after=next%20page`, { view: "lessons", wineId, editionId, after: "next page" }],
    ["lesson", `?view=lesson&id=${lessonId}`, { view: "lesson", id: lessonId }],
  ] as const;
  const OWN = [["finished", "?view=finished&after=next", { view: "finished", after: "next" }], ["authoring", "?view=authoring", { view: "authoring" }]] as const;

  it.each([...SHARED.map((read) => [...read, READ] as const), ...OWN.map((read) => [...read, MINE] as const)])(
    "answers a member under their own token, and never with the server's key: %s %s", async (view, query, asks, name) => {
      const token = await signIn();
      joined(true);
      replies.set(name, says(whole(view)));
      expect(await get(query)).toEqual({ status: 200, ...whole(view) });
      expect(calls.at(-1)).toMatchObject({ what: name, token, body: { p_query: asks } });
      expect(calls.map((call) => call.token)).not.toContain(SERVER_KEY);
      // An answer for somebody else, for nobody, of another view, or with more in it than the port allows is no answer.
      for (const more of [{ accountId: third }, { accountId: null }, { view: "elsewhere" }, { body: { ...bodies[view], hidden: true } }]) {
        replies.set(name, says(whole(view, more)));
        expect(await get(query)).toMatchObject({ status: 503 });
      }
      replies.set(name, missing(name.split("/").at(-1)!));
      expect(await get(query)).toMatchObject({ status: 503, code: "not_ready" });
    });

  it.each(SHARED)("answers a visitor after their age, and an account that has not joined with its own name on it: %s %s", async (view, query, asks) => {
    replies.set(PUBLIC, says(whole(view, { accountId: null })));
    expect(await get(query)).toMatchObject({ status: 403, code: "age_needed" });
    expect(calls).toEqual([]);
    expect(await get(query, saidYes())).toEqual({ status: 200, ...whole(view, { accountId: null }) });
    expect(calls).toEqual([expect.objectContaining({ what: PUBLIC, body: { p_query: asks } })]);
    await signIn();
    expect(await get(query, saidYes())).toEqual({ status: 200, ...whole(view) });
    replies.set(ME, raise("SETUP_ACTOR_DISABLED"));
    expect(await get(query, saidYes()), "an account that is turned off").toEqual({ status: 200, ...whole(view) });
    expect(asked()).not.toContain(READ);
    // The public function knows nobody. One that names an account answered something else.
    replies.set(PUBLIC, says(whole(view)));
    expect(await get(query, saidYes())).toMatchObject({ status: 503 });
  });

  it("doesn't take one lesson for another", async () => {
    const other = { body: { ...bodies.lesson, lessonId: third } };
    replies.set(PUBLIC, says(whole("lesson", { accountId: null, ...other })));
    expect(await get(`?view=lesson&id=${lessonId}`, saidYes())).toMatchObject({ status: 503 });
    await signIn();
    joined(true);
    replies.set(READ, says(whole("lesson", other)));
    expect(await get(`?view=lesson&id=${lessonId}`)).toMatchObject({ status: 503 });
  });

  it("asks a member's age for the lessons, whatever the browser said, and not for their own lists", async () => {
    await signIn();
    joined(false);
    for (const query of ["?view=lessons", `?view=lesson&id=${lessonId}`]) {
      replies.set(READ, raise("PEOPLE_AGE_NEEDED"));
      expect(await get(query, saidYes())).toMatchObject({ status: 403, code: "PEOPLE_AGE_NEEDED" });
    }
    expect(asked()).not.toContain(PUBLIC);
    replies.set(MINE, says(whole("finished")));
    expect(await get("?view=finished")).toMatchObject({ status: 200 });
  });

  it("keeps its own lists for people who are signed in and joined", async () => {
    for (const query of ["?view=finished", "?view=authoring"]) expect(await get(query, saidYes())).toMatchObject({ status: 401 });
    expect(calls).toEqual([]);
    await signIn();
    replies.set(MINE, raise("PEOPLE_NOT_JOINED"));
    expect(await get("?view=finished")).toMatchObject({ status: 403, code: "PEOPLE_NOT_JOINED" });
  });

  it("says nothing about saving when the database refuses a read", async () => {
    replies.set(PUBLIC, raise("LEARN_REQUEST_INVALID"));
    expect(await get("?view=lessons&after=x", saidYes())).toEqual({ status: 400, code: "LEARN_REQUEST_INVALID", message: "Something in this request isn't right." });
    await signIn();
    joined(true);
    for (const [name, query] of [[READ, "?view=lessons"], [MINE, "?view=finished"]] as const) {
      replies.set(name, raise("LEARN_REQUEST_INVALID"));
      expect(await get(query)).toMatchObject({ status: 400, message: "Something in this request isn't right." });
    }
  });

  it("gives one answer for a lesson that is gone, hidden or never was", async () => {
    replies.set(PUBLIC, raise("LEARN_NOT_FOUND"));
    expect(await get(`?view=lesson&id=${lessonId}`, saidYes())).toEqual({ status: 404, code: "LEARN_NOT_FOUND", message: LEARN_REFUSALS.LEARN_NOT_FOUND.message });
  });

  it.each(["", "?view=toString", "?view=lesson", "?view=lesson&id=1", `?view=lesson&id=${lessonId}&id=${third}`, "?view=lessons&accountId=1", "?view=lessons&after=", "?view=lessons&after=next%00", "?view=finished&after=%00", "?view=authoring&after=%00", `?view=lessons&editionId=${editionId}`, "?view=finished&after=a&after=b"])(
    "is refused when no screen asks it: %s", async (query) => {
      await signIn();
      expect(await get(query, saidYes())).toEqual({ status: 400, code: "LEARN_REQUEST_INVALID", message: "Something in this request isn't right." });
      expect(calls).toEqual([]);
    });
});
