// @vitest-environment node
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORY_REFUSALS } from "@/domains/pilot/story/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { setAgeCookie } from "@/lib/pilot/age-cookie";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100", SERVER_KEY = "synthetic-server-key";
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const [WATCH, MARK, READ, WATCHED, PUBLIC, ME] = ["set_wine_watch", "mark_story_read", "read_wine_story", "read_watched_wines", "public_wine_story", "read_my_membership"].map(rpc);
const [wineId, editionId, lessonId, memberId, operationKey, third] = ["a1", "a2", "a3", "b1", "e1", "c3"].map((end) => `00000000-0000-4000-8000-0000000000${end}`);

const raise = (message: string, code = "42501", status = 403) => () => Response.json({ code, message, details: null, hint: null }, { status });
const says = (value: unknown) => () => Response.json(value);
const missing = (name: string) => raise(`Could not find the function public.${name}`, "PGRST202", 404);
const asked = () => calls.map(({ what }) => what);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, ...await response.json() as object };
};
const get = async (query: string, cookie = "") => told(await GET(new Request(`${ORIGIN}/api/pilot/story${query}`, { headers: cookie ? { cookie } : {} })));
const send = (body: BodyInit, headers: Record<string, string> = { Origin: ORIGIN }) => POST(new Request(`${ORIGIN}/api/pilot/story`, { method: "POST", headers, body, duplex: "half" } as RequestInit));
const written = (command: object, more: object = {}) => JSON.stringify({ version: 1, accountId: alice.id, operationKey, command, ...more });
const post = async (command: object, more?: object) => told(await send(written(command, more)));
const signIn = async () => (await signInAs(alice)).access;
function saidYes(): string {
  const response = NextResponse.json({});
  expect(setAgeCookie(response)).toBe(true);
  return response.headers.getSetCookie()[0].split(";")[0];
}

const [early, at, later] = ["09", "10", "11"].map((hour) => `2026-12-28T${hour}:00:00.000000Z`);
const watch = { kind: "watch", wineId }, unwatch = { kind: "unwatch", wineId }, markRead = { kind: "mark_read", wineId, readTo: at };
const saved = { version: 1, operationKey, replayed: false, wineId, outcome: "done" };
const UNSURE = "We don't know if this went through. Try again in a moment.";
const NOTHING = expect.stringContaining("this try changed nothing") as string;
const INVALID = { status: 400, code: "STORY_REQUEST_INVALID", message: "Something in this request isn't right." };

const lesson = (isNew: boolean) => ({ kind: "lesson", id: lessonId, date: later, arrivedAt: later, isNew, vintages: [], own: null, source: { state: "terroir" }, title: "A quiet place", summary: "Where a bottle rests." });
const record = {
  kind: "wine_statement", id: wineId, date: early, arrivedAt: early, isNew: false, vintages: [], own: null,
  source: { state: "outside", source: "Added by a member", link: null, confidence: "low" }, text: "This wine was added to Terroir.", cut: false, rating: null,
};
const mine = { wineId, editionId: null, watch: { since: at, seenUntil: at, readTo: later, newCount: 1 }, rows: [lesson(true), record], next: "next page" };
const open = { ...mine, watch: null, rows: [lesson(false), record] };
const list = { rows: [{ wineId, wine: { producer: "Clos Exemple", name: "Cuvée" }, watch: mine.watch }, { wineId: third, wine: null, watch: { since: at, seenUntil: at, readTo: at, newCount: 0 } }] };
const whole = (view: "story" | "watched", body: object, accountId: string | null = alice.id) => ({ version: 1, accountId, view, body });
const membership = (more: object) => ({ version: 1, view: "me", accountId: alice.id, ...more });
const joined = () => replies.set(ME, says(membership({
  state: "joined", marked: false, tenantId: third, profile: { memberId, handle: "alice_example", displayName: "Alice Example", audience: "members", profileVersion: 1 }, ageConfirmed: true, consent: "given",
})));
const STORY = `?view=story&wineId=${wineId}`;

beforeEach(() => {
  resetFakeAuth();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVER_KEY);
  vi.stubEnv("TERROIR_AGE_COOKIE_SECRET", "a synthetic secret of enough length");
  vi.spyOn(console, "error").mockImplementation(() => {});
  replies.set(ME, says(membership({ state: "not_joined", marked: false })));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("watching a wine", () => {
  it.each([
    ["set_wine_watch", watch, { p_kind: "watch", p_wine_id: wineId }],
    ["set_wine_watch", unwatch, { p_kind: "unwatch", p_wine_id: wineId }],
    ["mark_story_read", markRead, { p_wine_id: wineId, p_read_to: at }],
  ])("goes to %s, with their token and their key: $kind", async (fn, command, args) => {
    const token = await signIn(), name = rpc(fn), answer = { ...saved, kind: command.kind };
    replies.set(name, says(answer));
    expect(await post(command)).toEqual({ status: 200, ...answer });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [name, token]]);
    expect(calls[1].body).toEqual({ p_operation_key: operationKey, ...args });
    // An answer to another request is no answer.
    for (const wrong of [{ ...answer, operationKey: third }, { ...answer, kind: "elsewhere" }, { ...answer, wineId: third }]) {
      replies.set(name, says(wrong));
      expect(await post(command)).toMatchObject({ status: 503, code: "STORY_UNCONFIRMED", message: UNSURE });
    }
    // Someone else signed in since the page was opened: nothing of theirs is touched.
    calls.length = 0;
    expect(await post(command, { accountId: third })).toEqual({ status: 409, code: "ACCOUNT_CHANGED", message: STORY_REFUSALS.ACCOUNT_CHANGED.message });
    expect(asked()).toEqual(["GET user"]);
    replies.set(name, missing(fn));
    expect(await post(command)).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(name, () => Response.json({ code: "PGRST202", message: "Could not find the function", details: null, hint: `Perhaps you meant to call the function public.${fn}(p_key)` }, { status: 404 }));
    expect(await post(command)).toMatchObject({ status: 503, code: "STORY_UNAVAILABLE", message: NOTHING });
  });

  it("keeps the words of each refusal", async () => {
    await signIn();
    for (const [code, { status, message }] of Object.entries(STORY_REFUSALS)) {
      replies.set(WATCH, raise(code));
      expect(await post(watch)).toEqual({ status, code, message });
    }
  });

  it("says that nothing changed only when that is sure", async () => {
    await signIn();
    replies.set(MARK, raise("deadlock detected", "40P01", 500));
    expect(await post(markRead)).toMatchObject({ status: 503, code: "STORY_UNAVAILABLE", message: NOTHING });
    replies.set(MARK, raise("canceling statement", "57014", 500));
    expect(await post(markRead)).toMatchObject({ status: 503, code: "STORY_UNCONFIRMED", message: UNSURE });
  });

  it("asks nothing of the database for a visitor, another site or a broken request", async () => {
    expect(await post(watch)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    for (const headers of [{ Origin: "https://elsewhere.example" }, {}] as Record<string, string>[]) expect(await told(await send(written(watch), headers))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    for (const command of [{ kind: "watch" }, { ...watch, actorId: third }, { kind: "mark_read", wineId }, { ...markRead, readTo: "now" }, { kind: "toString", wineId }]) {
      expect(await post(command)).toMatchObject({ status: 400, code: "STORY_REQUEST_INVALID" });
    }
    for (const body of [written(watch).padEnd(4097), "{"]) expect(await told(await send(body))).toMatchObject({ status: 400, code: "STORY_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });
});

describe("reading a story", () => {
  it("answers a member under their own token, with their watch, and never with the server's key", async () => {
    const token = await signIn();
    joined();
    replies.set(READ, says(whole("story", mine)));
    expect(await get(STORY)).toEqual({ status: 200, ...whole("story", mine) });
    expect(calls.at(-1)).toMatchObject({ what: READ, token, body: { p_wine_id: wineId, p_edition_id: null, p_only: null, p_after: null } });
    expect(calls.map((call) => call.token)).not.toContain(SERVER_KEY);
    replies.set(READ, says(whole("story", { ...mine, editionId })));
    expect(await get(`${STORY}&editionId=${editionId}&only=new&after=next%20page`)).toMatchObject({ status: 200 });
    expect(calls.at(-1)?.body).toEqual({ p_wine_id: wineId, p_edition_id: editionId, p_only: "new", p_after: "next page" });
    // For somebody else, for nobody, about one vintage that wasn't asked for, or with more in it than the port allows: no answer.
    for (const wrong of [whole("story", mine, third), whole("story", mine, null), whole("story", { ...mine, editionId }), whole("story", { ...mine, hidden: 1 })]) {
      replies.set(READ, says(wrong));
      expect(await get(STORY)).toMatchObject({ status: 503 });
    }
    // A page that was merged answers under the id that stands now.
    replies.set(READ, says(whole("story", { ...mine, wineId: third })));
    expect(await get(STORY)).toMatchObject({ status: 200, body: { wineId: third } });
    replies.set(READ, missing("read_wine_story"));
    expect(await get(STORY)).toMatchObject({ status: 503, code: "not_ready" });
  });

  it("answers a visitor after their age, and an account that has not joined with its own name on it", async () => {
    replies.set(PUBLIC, says(whole("story", open, null)));
    expect(await get(STORY)).toMatchObject({ status: 403, code: "age_needed" });
    expect(calls).toEqual([]);
    expect(await get(STORY, saidYes())).toEqual({ status: 200, ...whole("story", open, null) });
    expect(calls).toEqual([expect.objectContaining({ what: PUBLIC, body: { p_wine_id: wineId, p_edition_id: null, p_after: null } })]);
    // Nothing is new to somebody who watches nothing.
    expect(await get(`${STORY}&only=new`, saidYes())).toEqual({ status: 200, ...whole("story", { ...open, rows: [], next: null }, null) });
    await signIn();
    expect(await get(STORY, saidYes())).toEqual({ status: 200, ...whole("story", open) });
    expect(asked()).not.toContain(READ);
    // The public function knows nobody. One that names an account or a watch answered something else.
    for (const wrong of [whole("story", open), whole("story", mine, null)]) {
      replies.set(PUBLIC, says(wrong));
      expect(await get(STORY, saidYes())).toMatchObject({ status: 503 });
    }
  });

  it("lists the watched wines to their own watcher alone", async () => {
    expect(await get("?view=watched", saidYes())).toMatchObject({ status: 401 });
    expect(calls).toEqual([]);
    const token = await signIn();
    replies.set(WATCHED, says(whole("watched", list)));
    expect(await get("?view=watched")).toEqual({ status: 200, ...whole("watched", list) });
    expect(calls.at(-1)).toMatchObject({ what: WATCHED, token });
    replies.set(WATCHED, says(whole("watched", list, third)));
    expect(await get("?view=watched")).toMatchObject({ status: 503 });
    for (const code of ["PEOPLE_NOT_JOINED", "PEOPLE_AGE_NEEDED"] as const) {
      replies.set(WATCHED, raise(code));
      expect(await get("?view=watched")).toMatchObject({ status: 403, code });
    }
  });

  it("gives one answer for a wine that is gone, hidden or never was, and says nothing about saving", async () => {
    replies.set(PUBLIC, raise("STORY_NOT_FOUND"));
    expect(await get(STORY, saidYes())).toEqual({ status: 404, code: "STORY_NOT_FOUND", message: STORY_REFUSALS.STORY_NOT_FOUND.message });
    replies.set(PUBLIC, raise("STORY_REQUEST_INVALID", "22023", 400));
    expect(await get(`${STORY}&after=x`, saidYes())).toEqual(INVALID);
  });

  it.each(["", "?view=toString", "?view=story", "?view=story&wineId=1", `${STORY}&wineId=${third}`, `${STORY}&only=old`, `${STORY}&after=`, `${STORY}&after=next%00`, `${STORY}&accountId=1`, "?view=watched&after=a"])(
    "is refused when no screen asks it: %s", async (query) => {
      await signIn();
      expect(await get(query, saidYes())).toEqual(INVALID);
      expect(calls).toEqual([]);
    });
});
