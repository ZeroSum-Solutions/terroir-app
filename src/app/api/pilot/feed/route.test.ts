// @vitest-environment node
import { NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FEED_REFUSALS } from "@/domains/pilot/feed/port";
import { PEOPLE_REFUSALS } from "@/domains/pilot/people/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { setAgeCookie } from "@/lib/pilot/age-cookie";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100", SERVER_KEY = "synthetic-server-key";
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const [FEED, POST_READ, COMMENTS, THEIRS, FOLLOWED, RECORDS, CREATE, ME] = ["read_feed", "read_post", "read_comments", "read_person_comments", "read_followed_pages", "read_feed_records", "create_post", "read_my_membership"].map(rpc);
/** The same read for whoever is no member. */
const publicOf = (name: string) => name.replace("/read_", "/public_");
const [postId, commentId, memberId, mediaId, operationKey, third] = ["a1", "a2", "b1", "b2", "e1", "c3"].map((end) => `00000000-0000-4000-8000-0000000000${end}`);

const raise = (message: string, code = "42501", status = 403) => () => Response.json({ code, message, details: null, hint: null }, { status });
const says = (value: unknown) => () => Response.json(value);
const missing = (name: string) => raise(`Could not find the function public.${name}`, "PGRST202", 404);
const asked = () => calls.map(({ what }) => what);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, ...await response.json() as object };
};
const get = async (query: string, cookie = "") => told(await GET(new Request(`${ORIGIN}/api/pilot/feed${query}`, { headers: cookie ? { cookie } : {} })));
const sent = (command: object, more: object = {}, headers: Record<string, string> = { Origin: ORIGIN }) => new Request(`${ORIGIN}/api/pilot/feed`, {
  method: "POST", headers, body: JSON.stringify({ version: 1, accountId: alice.id, operationKey, command, ...more }),
});
const post = async (command: object, more?: object) => told(await POST(sent(command, more)));
const signIn = async () => (await signInAs(alice)).access;
function saidYes(): string {
  const response = NextResponse.json({});
  expect(setAgeCookie(response)).toBe(true);
  return response.headers.getSetCookie()[0].split(";")[0];
}

const create = { kind: "create_post", asPage: null, audience: "members", text: "A quiet red.", wines: [], photos: null };
const UNSURE = "We don't know if this went through. Try again in a moment.";
const comment = { kind: "add_comment", postId, replyTo: null, text: "I liked it too." };
const saved = { version: 1, operationKey, replayed: false };
const created = { ...saved, kind: "create_post", postId, postVersion: 1 };
const at = "2026-12-27T10:00:00.000000Z";
const author = { state: "member", memberId, handle: "ana_example", displayName: "Ana Example" };
const likes = { count: 0, mine: false };
const target = { kind: "producer_page", id: third };
const shown = {
  postId, author, canChange: false, canDelete: false, postVersion: null, audience: "members", text: "A quiet red.", photos: [], wines: [], postedAt: at, changedAt: null, likes, comments: 1,
};
const bodies = {
  latest: { rows: [shown], next: "next page" },
  following: { rows: [{ ...shown, audience: "followers" }], next: "next page" },
  person: { rows: [shown], next: null },
  wine: { rows: [shown], next: null },
  producer: { rows: [{ ...shown, author: { state: "page", pageId: third, name: "Clos Exemple" } }], next: null },
  post: { state: "shown", post: shown },
  comments: { rows: [{ state: "shown", commentId, author, isMine: false, text: "I liked it too.", replyTo: null, at, likes }], next: null },
  person_comments: { rows: [{ commentId, postId, text: "I liked it too.", at }], next: "next page" },
  follow: { target, iFollow: true },
  follows: { rows: [{ kind: "producer_page", pageId: third, name: "Clos Exemple", since: at }], next: "next page" },
  records: { rows: [
    { kind: "post", postId, asPage: third, audience: "everyone", text: null, photos: [{ mediaId, description: null }], wines: [{ wineId: third, editionId: null }], at, changedAt: at, hidden: true },
    { kind: "comment", commentId, postId, replyTo: null, text: "I liked it too.", at, hidden: false },
    { kind: "follow", target: { kind: "wine_page", id: third }, at },
  ], next: null },
};
const whole = (view: keyof typeof bodies, more: object = {}) => ({ version: 1, accountId: alice.id, view, body: bodies[view], ...more });
/** As the database says it: a page of comments names its post, or the person who wrote them. */
const raw = (view: keyof typeof bodies, more: object = {}) => {
  const answer = whole(view, more);
  const named = view === "comments" ? { postId } : view === "person_comments" ? { memberId } : null;
  return named ? { ...answer, body: { ...named, ...answer.body } } : answer;
};
const READS = [
  ["latest", "?view=latest", FEED, { p_query: { view: "latest" } }],
  ["latest", "?view=latest&after=next%20page", FEED, { p_query: { view: "latest", after: "next page" } }],
  ["latest", "?view=latest&fromYear=2015", FEED, { p_query: { view: "latest", fromYear: 2015 } }],
  ["person", `?view=person&id=${memberId}&after=next`, FEED, { p_query: { view: "person", id: memberId, after: "next" } }],
  ["wine", `?view=wine&id=${third}&editionId=${mediaId}`, FEED, { p_query: { view: "wine", id: third, editionId: mediaId } }],
  ["producer", `?view=producer&id=${third}&after=next`, FEED, { p_query: { view: "producer", id: third, after: "next" } }],
  ["post", `?view=post&id=${postId}`, POST_READ, { p_post_id: postId }],
  ["comments", `?view=comments&id=${postId}`, COMMENTS, { p_post_id: postId, p_after: null }],
  ["comments", `?view=comments&id=${postId}&after=next`, COMMENTS, { p_post_id: postId, p_after: "next" }],
] as const;
/** What needs an account, and has no function for a visitor. */
const OWN_READS = [
  ["person_comments", `?view=person_comments&id=${memberId}`, THEIRS, { p_member_id: memberId, p_after: null }],
  ["person_comments", `?view=person_comments&id=${memberId}&after=next`, THEIRS, { p_member_id: memberId, p_after: "next" }],
  ["following", "?view=following", FEED, { p_query: { view: "following" } }],
  ["following", "?view=following&after=next", FEED, { p_query: { view: "following", after: "next" } }],
  ["follow", `?view=follow&kind=producer_page&id=${third}`, FOLLOWED, { p_query: { view: "follow", ...target } }],
  ["follows", "?view=follows", FOLLOWED, { p_query: { view: "follows" } }],
  ["follows", "?view=follows&after=next", FOLLOWED, { p_query: { view: "follows", after: "next" } }],
  ["records", "?view=records", RECORDS, { p_after: null }],
  ["records", "?view=records&after=next", RECORDS, { p_after: "next" }],
] as const;
const membership = (more: object) => ({ version: 1, view: "me", accountId: alice.id, ...more });

beforeEach(() => {
  resetFakeAuth();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVER_KEY);
  vi.stubEnv("TERROIR_AGE_COOKIE_SECRET", "a synthetic secret of enough length");
  vi.spyOn(console, "error").mockImplementation(() => {});
  replies.set(ME, says(membership({ state: "not_joined", marked: false })));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("what a person does with a post", () => {
  it.each([
    [create, created, { ...created, postVersion: 2 }],
    [{ kind: "delete_post", postId }, { ...saved, kind: "delete_post", postId }, { ...saved, kind: "delete_post", postId: third }],
    [{ kind: "change_audience", postId, expectedVersion: 1, audience: "only_me" }, { ...created, kind: "change_audience", postVersion: 2 }, { ...created, kind: "change_audience", postVersion: 3 }],
    [comment, { ...saved, kind: "add_comment", postId, commentId }, { ...saved, kind: "add_comment", postId: third, commentId }],
    [{ kind: "delete_comment", commentId }, { ...saved, kind: "delete_comment", commentId }, { ...saved, kind: "delete_comment", commentId: third }],
    [{ kind: "follow", target }, { ...saved, kind: "follow", target }, { ...saved, kind: "unfollow", target }, "follow_page"],
    [{ kind: "unfollow", target }, { ...saved, kind: "unfollow", target }, { ...saved, kind: "unfollow", target: { ...target, id: postId } }, "unfollow_page"],
  ])("goes whole to its own function, with their token and their key: $kind", async (command, answer, another, calledAs: string = command.kind) => {
    const token = await signIn(), name = rpc(calledAs);
    replies.set(name, says(answer));
    expect(await post(command)).toEqual({ status: 200, ...answer });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [name, token]]);
    expect(calls[1].body).toEqual({ p_operation_key: operationKey, p_command: command });
    // A whole and valid answer to another request is no answer.
    for (const wrong of [another, { ...answer, operationKey: third }]) {
      replies.set(name, says(wrong));
      expect(await post(command)).toMatchObject({ status: 503, code: "FEED_UNCONFIRMED", message: UNSURE });
    }
    // Someone else signed in since the page was opened: nothing of theirs is touched.
    calls.length = 0;
    expect(await post(command, { accountId: third })).toEqual({ status: 409, code: "ACCOUNT_CHANGED", message: "Someone else is signed in on this device now." });
    expect(asked()).toEqual(["GET user"]);
  });

  it("hands wines and a page on, so that the database refuses them and nothing is left out in silence", async () => {
    await signIn();
    replies.set(CREATE, raise("SAFETY_NOT_OPEN"));
    for (const more of [{ wines: [{ wineId: third, editionId: null }] }, { asPage: third }]) {
      expect(await post({ ...create, ...more })).toMatchObject({ status: 403, code: "SAFETY_NOT_OPEN" });
      expect(calls.at(-1)?.body).toEqual({ p_operation_key: operationKey, p_command: { ...create, ...more } });
    }
  });

  it("says of what has no function yet that it isn't open, also to a visitor", async () => {
    const item = { kind: "post", id: postId };
    const later = [
      { kind: "like", item }, { kind: "unlike", item },
      { kind: "change_post", postId, expectedVersion: 1, text: "Other words.", wines: [], shownWines: [], photos: null },
    ];
    const ask = async () => { for (const command of later) expect(await post(command), command.kind).toMatchObject({ status: 403, code: "SAFETY_NOT_OPEN" }); };
    await ask();
    await signIn();
    await ask();
    expect(calls).toEqual([]);
  });

  it("keeps the words of a refusal, its own and those of People and Safety", async () => {
    await signIn();
    for (const code of ["FEED_KEY_CONFLICT", "FEED_POST_EMPTY", "MEDIA_NOT_FOUND", "MEDIA_ITEM_FULL", "SAFETY_SUSPENDED", "SAFETY_SLOW_DOWN", "PEOPLE_AGE_NEEDED", "SETUP_ACTOR_DISABLED"] as const) {
      replies.set(CREATE, raise(code));
      expect(await post(create)).toEqual({ status: FEED_REFUSALS[code].status, code, message: FEED_REFUSALS[code].message });
    }
    // An earlier try may have gone through, so these words don't say that nothing changed.
    replies.set(CREATE, raise("SETUP_ACTOR_DISABLED"));
    expect(await post(create)).toEqual({ status: 403, code: "SETUP_ACTOR_DISABLED", message: "This account is turned off." });
    replies.set(CREATE, raise("PEOPLE_NOT_FOUND"));
    expect(await post(create)).toMatchObject({ status: 404, message: PEOPLE_REFUSALS.PEOPLE_NOT_FOUND.message });
  });

  it("says that nothing changed only when that is sure", async () => {
    await signIn();
    replies.set(CREATE, raise("deadlock detected", "40P01", 500));
    expect(await post(create)).toMatchObject({ status: 503, code: "FEED_UNAVAILABLE", message: expect.stringContaining("this try changed nothing") as string });
    for (const unsure of [raise("canceling statement", "57014", 500), raise("something nobody named", "P0001", 400)]) {
      replies.set(CREATE, unsure);
      expect(await post(create)).toMatchObject({ status: 503, code: "FEED_UNCONFIRMED", message: UNSURE });
    }
    for (const [command, name] of [[create, "create_post"], [{ kind: "follow", target }, "follow_page"]] as const) {
      replies.set(rpc(name), missing(name));
      expect(await post(command)).toMatchObject({ status: 503, code: "not_ready" });
      replies.set(rpc(name), () => Response.json({ code: "PGRST202", message: "Could not find the function", details: null, hint: `Perhaps you meant to call the function public.${name}(p_key)` }, { status: 404 }));
      expect(await post(command)).toMatchObject({ status: 503, code: "FEED_UNAVAILABLE", message: expect.stringContaining("this try changed nothing") as string });
    }
  });

  it("asks nothing of the database for a visitor, another site or a broken request", async () => {
    expect(await post(create)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    for (const headers of [{ Origin: "https://elsewhere.example" }, {}] as Record<string, string>[]) expect(await told(await POST(sent(create, {}, headers)))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    for (const command of [{ kind: "create_post" }, { ...create, actorId: third }, { ...create, text: " " }, { ...create, audience: undefined }, { ...comment, audience: "members" }, { kind: "toString" }]) {
      expect(await post(command)).toMatchObject({ status: 400, code: "FEED_REQUEST_INVALID" });
    }
    for (const body of [JSON.stringify({ version: 1, accountId: alice.id, operationKey, command: create }).padEnd(131073), "{"]) {
      expect(await told(await POST(new Request(`${ORIGIN}/api/pilot/feed`, { method: "POST", headers: { Origin: ORIGIN }, body })))).toMatchObject({ status: 400, code: "FEED_REQUEST_INVALID" });
    }
    expect(calls).toEqual([]);
  });

  it("takes the longest post there can be", async () => {
    await signIn();
    replies.set(CREATE, says(created));
    const photos = Array.from({ length: 10 }, (_, index) => ({ mediaId: `${mediaId.slice(0, -2)}${10 + index}`, description: "酒".repeat(300) }));
    expect(await post({ ...create, text: "酒".repeat(5000), photos: { photos, shown: [] } })).toMatchObject({ status: 200, postId });
    // The longest command of all, with each letter outside the first 65,536, and every name and value escaped. It gets as far as the answer that this isn't open yet.
    const wines = Array.from({ length: 12 }, (_, index) => ({ wineId: `${third.slice(0, -2)}${10 + index}`, editionId: `${mediaId.slice(0, -2)}${30 + index}` }));
    const longest = { kind: "change_post", postId, expectedVersion: Number.MAX_SAFE_INTEGER, text: "🍷".repeat(5000), wines, shownWines: wines, photos: { photos: photos.map((photo) => ({ ...photo, description: "🍷".repeat(300) })), shown: photos.map((photo) => photo.mediaId) } };
    const body = JSON.stringify({ version: 1, accountId: alice.id, operationKey, command: longest })
      .replace(/"([^"]*)"/gu, (_, inside: string) => `"${Array.from({ length: inside.length }, (_unit, index) => `\\u${inside.charCodeAt(index).toString(16).padStart(4, "0")}`).join("")}"`);
    expect(body.length).toBeGreaterThan(115_000);
    expect(await told(await POST(new Request(`${ORIGIN}/api/pilot/feed`, { method: "POST", headers: { Origin: ORIGIN }, body })))).toMatchObject({ status: 403, code: "SAFETY_NOT_OPEN" });
  });

  it("gives up on a body that never ends, before it calls anything", async () => {
    await signIn();
    vi.useFakeTimers();
    try {
      const body = new ReadableStream({ start: (stream) => { stream.enqueue(new TextEncoder().encode("{")); } });
      const answer = POST(new Request(`${ORIGIN}/api/pilot/feed`, { method: "POST", headers: { Origin: ORIGIN }, body, duplex: "half" } as RequestInit));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await told(await answer)).toMatchObject({ status: 408, code: "REQUEST_TIMEOUT" });
    } finally { vi.useRealTimers(); }
    expect(calls).toEqual([]);
  });
});

describe("reading the feed", () => {
  const joined = (ageConfirmed: boolean) => replies.set(ME, says(membership({
    state: "joined", marked: false, tenantId: third, profile: { memberId, handle: "alice_example", displayName: "Alice Example", audience: "members", profileVersion: 1 }, ageConfirmed, consent: "given",
  })));

  it.each([...READS, ...OWN_READS])("answers a member from their own function, and never with the server's key: %s %s", async (view, query, name, args) => {
    const token = await signIn();
    joined(true);
    replies.set(name, says(raw(view)));
    expect(await get(query)).toEqual({ status: 200, ...whole(view) });
    expect(calls.at(-1)).toMatchObject({ what: name, token });
    expect(calls.at(-1)?.body).toEqual(args);
    expect(calls.map((call) => call.token)).not.toContain(SERVER_KEY);
    // An answer for somebody else, of another view, or with more in it than the port allows is no answer.
    for (const wrong of [raw(view, { accountId: third }), raw(view, { view: view === "following" ? "latest" : "following" }), raw(view, { body: { ...bodies[view], blocked: true } })]) {
      replies.set(name, says(wrong));
      expect(await get(query)).toMatchObject({ status: 503 });
    }
    replies.set(name, missing(name));
    expect(await get(query)).toMatchObject({ status: 503, code: "not_ready" });
  });

  it("doesn't take one post for another", async () => {
    await signIn();
    for (const body of [{ state: "shown", post: { ...shown, postId: third } }, { state: "deleted", postId: third }]) {
      replies.set(POST_READ, says(whole("post", { body })));
      expect(await get(`?view=post&id=${postId}`)).toMatchObject({ status: 503 });
    }
    joined(true);
    for (const body of [bodies.comments, { ...bodies.comments, postId: third }]) {
      replies.set(COMMENTS, says(whole("comments", { body })));
      expect(await get(`?view=comments&id=${postId}`)).toMatchObject({ status: 503 });
    }
    replies.set(POST_READ, says(whole("post", { body: { state: "deleted", postId } })));
    expect(await get(`?view=post&id=${postId}`)).toMatchObject({ status: 200, body: { state: "deleted" } });
    // Nor what a person or another producer wrote for this producer's words.
    for (const rows of [[shown], [{ ...shown, author: { state: "page", pageId: memberId, name: "Another" } }]]) {
      replies.set(FEED, says(whole("producer", { body: { rows, next: null } })));
      expect(await get(`?view=producer&id=${third}`)).toMatchObject({ status: 503 });
    }
    // Nor somebody else's words, or what this person wrote for a page, for their own.
    for (const author of [{ ...shown.author, memberId: third }, { state: "former" }, { state: "page", pageId: memberId, name: "Clos Exemple" }]) {
      replies.set(FEED, says(whole("person", { body: { rows: [shown, { ...shown, author }], next: null } })));
      expect(await get(`?view=person&id=${memberId}`), author.state).toMatchObject({ status: 503 });
    }
    // But theirs when a moderator hid their name, and a list with nothing in it.
    for (const rows of [[{ ...shown, author: { state: "hidden", memberId } }], []]) {
      replies.set(FEED, says(whole("person", { body: { rows, next: null } })));
      expect(await get(`?view=person&id=${memberId}`)).toMatchObject({ status: 200, body: { rows } });
    }
    for (const body of [bodies.person_comments, { ...bodies.person_comments, memberId: third }]) {
      replies.set(THEIRS, says(whole("person_comments", { body })));
      expect(await get(`?view=person_comments&id=${memberId}`)).toMatchObject({ status: 503 });
    }
    // Nor does it say of one producer whether they follow another.
    replies.set(FOLLOWED, says(whole("follow", { body: { target: { ...target, id: postId }, iFollow: true } })));
    expect(await get(`?view=follow&kind=producer_page&id=${third}`)).toMatchObject({ status: 503 });
  });

  it("asks a member's age before other people's words, but not before their own post", async () => {
    await signIn();
    joined(false);
    const own = { state: "shown", post: { ...shown, canChange: true, canDelete: true, postVersion: 1 } };
    replies.set(POST_READ, says(whole("post", { body: own })));
    for (const query of ["?view=latest", `?view=comments&id=${postId}`]) expect(await get(query, saidYes())).toMatchObject({ status: 403, code: "PEOPLE_AGE_NEEDED" });
    expect(asked()).not.toContain(FEED);
    expect(asked()).not.toContain(COMMENTS);
    expect(await get(`?view=post&id=${postId}`)).toMatchObject({ status: 200, body: own });
    replies.set(POST_READ, raise("PEOPLE_AGE_NEEDED"));
    expect(await get(`?view=post&id=${postId}`, saidYes()), "somebody else's").toMatchObject({ status: 403, code: "PEOPLE_AGE_NEEDED" });
    // Their own posts and their own records come without it too. The functions say whose it is.
    replies.set(FEED, says(whole("person")));
    replies.set(RECORDS, says(whole("records")));
    for (const query of [`?view=person&id=${memberId}`, "?view=records"]) expect(await get(query)).toMatchObject({ status: 200 });
  });

  it.each(OWN_READS)("asks a visitor to sign in, whatever their age: %s %s", async (_view, query, name) => {
    expect(await get(query, saidYes())).toMatchObject({ status: 401 });
    expect(calls).toEqual([]);
    // Nor does an account that isn't a member's get an answer for everyone.
    await signIn();
    for (const code of ["PEOPLE_NOT_JOINED", "FEED_NOT_FOUND"] as const) {
      replies.set(name, raise(code));
      expect(await get(query, saidYes())).toMatchObject({ status: code === "FEED_NOT_FOUND" ? 404 : 403, code });
    }
    expect(calls.map((call) => call.token)).not.toContain(SERVER_KEY);
  });

  it("gives one answer for whatever a person can't see", async () => {
    await signIn();
    joined(true);
    for (const [name, query] of [[POST_READ, `?view=post&id=${postId}`], [COMMENTS, `?view=comments&id=${postId}`]] as const) {
      replies.set(name, raise("FEED_NOT_FOUND"));
      expect(await get(query)).toEqual({ status: 404, code: "FEED_NOT_FOUND", message: FEED_REFUSALS.FEED_NOT_FOUND.message });
    }
  });

  it.each(READS)("answers a visitor after their age, and an account that has not joined, with what is open to everyone: %s %s", async (view, query, member, args) => {
    const name = publicOf(member), open = JSON.parse(JSON.stringify(raw(view, { accountId: null })).replaceAll('"audience":"members"', '"audience":"everyone"')) as { body: object };
    const { postId: _named, ...body } = open.body as { postId?: string };
    const answer = { status: 200, ...whole(view, { body }) };
    replies.set(name, says(open));
    expect(await get(query)).toMatchObject({ status: 403, code: "age_needed" });
    expect(calls).toEqual([]);
    expect(await get(query, saidYes())).toEqual({ ...answer, accountId: null });
    expect(calls).toEqual([expect.objectContaining({ what: name, token: SERVER_KEY, body: args })]);
    // Something that isn't open to everyone, something of one's own, or an answer for an account, is a fault and goes nowhere.
    const own = JSON.parse(JSON.stringify(open).replace(view === "comments" ? '"isMine":false' : '"canDelete":false', (flag) => flag.replace("false", "true"))) as object;
    for (const wrong of [...(view === "comments" ? [] : [raw(view, { accountId: null })]), own, { ...open, accountId: alice.id }]) {
      replies.set(name, says(wrong));
      expect(await get(query, saidYes())).toMatchObject({ status: 503 });
    }
    replies.set(name, missing(name));
    expect(await get(query, saidYes()), "before the migration").toMatchObject({ status: 503, code: "not_ready" });
    // Signed in, but not joined. The page is told who is here.
    await signIn();
    replies.set(member, raise("PEOPLE_NOT_JOINED"));
    replies.set(name, says(open));
    expect(await get(query)).toMatchObject({ status: 403, code: "age_needed" });
    expect(await get(query, saidYes())).toEqual(answer);
  });

  it("never answers a member, or an account it can't tell, with what is open to everyone", async () => {
    await signIn();
    for (const name of [FEED, POST_READ, COMMENTS]) replies.set(publicOf(name), says({}));
    for (const standing of [() => joined(true), () => replies.set(ME, raise("canceling statement", "57014", 500))]) {
      standing();
      for (const code of ["FEED_NOT_FOUND", "SAFETY_NOT_OPEN", "PEOPLE_NOT_JOINED"]) {
        for (const [, query, name] of READS) {
          replies.set(name, raise(code));
          expect((await get(query, saidYes())).status).toBeGreaterThanOrEqual(403);
        }
      }
    }
    expect(calls.map((call) => call.token)).not.toContain(SERVER_KEY);
  });

  it("gives a visitor the refusals of the function, in the same words", async () => {
    for (const [, query, name] of READS) {
      for (const code of ["FEED_NOT_FOUND", "SAFETY_NOT_OPEN"] as const) {
        replies.set(publicOf(name), raise(code));
        expect(await get(query, saidYes())).toEqual({ status: FEED_REFUSALS[code].status, code, message: FEED_REFUSALS[code].message });
      }
    }
  });

  it.each(["", "?view=toString", "?view=post", "?view=post&id=1", `?view=post&id=${postId}&id=${third}`, `?view=post&id=${postId}&accountId=1`, "?view=latest&after=", "?view=latest&after=next%00", `?view=comments&id=${postId}&after=%00`, `?view=follow&kind=wine_page&id=${third}`, `?view=follow&id=${third}`, "?view=latest&fromYear=2019&toYear=2015"])("is refused when no screen asks it: %s", async (query) => {
    await signIn();
    expect(await get(query, saidYes())).toEqual({ status: 400, code: "FEED_REQUEST_INVALID", message: "Something in this request isn't right." });
    expect(calls).toEqual([]);
  });
});
