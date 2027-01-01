// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { INBOX_REFUSALS } from "@/domains/pilot/inbox/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100", SERVER_KEY = "synthetic-server-key";
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const SEND = rpc("send_message");
const [chatId, messageId, memberId, mediaId, operationKey, third] = ["a1", "a2", "b1", "b2", "e1", "c3"].map((end) => `00000000-0000-4000-8000-0000000000${end}`);

const raise = (message: string, code = "42501", status = 403) => () => Response.json({ code, message, details: null, hint: null }, { status });
const says = (value: unknown) => () => Response.json(value);
const missing = (name: string) => raise(`Could not find the function public.${name}`, "PGRST202", 404);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, ...await response.json() as object };
};
const get = async (query: string) => told(await GET(new Request(`${ORIGIN}/api/pilot/inbox${query}`)));
const sent = (command: object, more: object = {}, headers: Record<string, string> = { Origin: ORIGIN }) => new Request(`${ORIGIN}/api/pilot/inbox`, {
  method: "POST", headers, body: JSON.stringify({ version: 1, accountId: alice.id, operationKey, command, ...more }),
});
const post = async (command: object, more?: object) => told(await POST(sent(command, more)));
const raw = async (body: string) => told(await POST(new Request(`${ORIGIN}/api/pilot/inbox`, { method: "POST", headers: { Origin: ORIGIN }, body })));
const signIn = async () => (await signInAs(alice)).access;

const at = "2026-12-28T10:00:00.000000Z";
const send = { kind: "send", to: { kind: "member", memberId, from: third }, text: "Hello there.", wine: null, photos: [] };
const saved = { version: 1, operationKey, replayed: false };
const arrived = { ...saved, kind: "send", chatId, messageId, at, state: "waiting" };
const done = (kind: string, more: object = { chatId }) => ({ ...saved, kind, ...more, outcome: "done" });
const UNSURE = "We don't know if this went through. Try again in a moment.";

const other = { state: "member", memberId, handle: "ana_example", displayName: "Ana Example" };
const message = { messageId, mine: false, at, state: "shown", text: "Hello.", wine: null, photos: [] };
const chat = { chatId, other, state: "open", at, unread: 1 };
const room = { chatId: messageId, other: { state: "club", clubId: third, name: "Tuesday Tasters" }, state: "open", at, unread: 0 };
const page = { state: "page", pageId: third, name: "Bodega Uno" }, as = { pageId: third, name: "Bodega Uno", hidden: false };
const whole = (view: string, body: object, more: object = {}) => ({ version: 1, accountId: alice.id, view, ...body, ...more });
const READS: [query: string, name: string, args: object, body: object][] = [
  ["?view=counts", "read_inbox_counts", {}, { me: third, chats: 1, requests: 0, notices: 0, pages: [{ ...as, chats: 2 }] }],
  ["?view=chats", "read_my_chats", { p_after: null }, { rows: [{ ...chat, last: message }], next: "next page" }],
  ["?view=chats&after=rooms", "read_my_chats", { p_after: "rooms" }, { rows: [{ ...room, last: { ...message, by: other } }], next: null }],
  ["?view=chats&after=next%20page", "read_my_chats", { p_after: "next page" }, { rows: [], next: null }],
  ["?view=requests&after=next", "read_my_requests", { p_after: "next" }, { rows: [{ ...chat, state: "request", unread: 0, last: message }], next: null }],
  [`?view=chat&id=${chatId}`, "read_chat", { p_chat_id: chatId, p_before: null }, { me: third, chat, messages: [message], next: null, seenByOther: null }],
  [`?view=chat&id=${chatId}&before=older`, "read_chat", { p_chat_id: chatId, p_before: "older" }, { me: third, chat, messages: [{ messageId, mine: true, at, state: "removed" }], next: null, seenByOther: messageId }],
  [`?view=with&id=${memberId}`, "read_chat_with", { p_member_id: memberId }, { from: third, other, chatId: null, message: "as_request" }],
  [`?view=chat&id=${messageId}`, "read_chat", { p_chat_id: messageId, p_before: null }, { me: memberId, chat: room, messages: [{ ...message, mine: true, by: other }], next: null, seenByOther: null }],
  [`?view=room&clubId=${third}`, "read_room", { p_club_id: third }, { me: memberId, room }],
  ["?view=notices", "read_inbox_notices", { p_after: null }, { rows: [{ noticeId: messageId, kind: "followed", by: other, aboutId: null, opensId: null, at, isNew: true }], next: "older" }],
  // A page can be empty and still lead on.
  ["?view=notices&after=older", "read_inbox_notices", { p_after: "older" }, { rows: [], next: "oldest" }],
  [`?view=with_page&pageId=${third}`, "read_chat_with_page", { p_page_id: third }, { from: memberId, other: page, chatId: null, message: "as_request" }],
  [`?view=page_chats&pageId=${third}`, "read_page_chats", { p_page_id: third, p_after: null }, { me: memberId, as, rows: [{ ...chat, last: { ...message, by: null } }], next: "older" }],
  [`?view=page_chats&pageId=${third}&after=older`, "read_page_chats", { p_page_id: third, p_after: "older" }, { me: memberId, as, rows: [], next: null }],
  ["?view=received", "read_received_messages", { p_after: null }, { rows: [{ messageId, at, memberId: null }], next: null }],
  ["?view=records", "read_my_messages", { p_after: null }, { messages: [{ messageId, chatId, at, text: "Mine.", wine: null, photoIds: [mediaId] }], next: null }],
];

beforeEach(() => {
  resetFakeAuth();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVER_KEY);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("what a person does in a chat", () => {
  it.each<[{ kind: string; [field: string]: unknown }, string, object, object]>([
    [send, "send_message", arrived, { ...arrived, kind: "accept" }],
    [{ ...send, to: { kind: "chat", chatId } }, "send_message", { ...arrived, state: "open" }, { ...arrived, chatId: third }],
    [{ ...send, to: { kind: "room", chatId, from: third } }, "send_message", { ...arrived, state: "open" }, { ...arrived, chatId: third }],
    [{ ...send, to: { kind: "page", pageId: third, from: third } }, "send_message", arrived, { ...arrived, kind: "delete" }],
    [{ ...send, to: { kind: "as_page", chatId, from: third } }, "send_message", { ...arrived, state: "open" }, { ...arrived, chatId: third }],
    [{ kind: "accept", chatId }, "accept_chat", done("accept"), done("accept", { chatId: third })],
    [{ kind: "leave", chatId, onlyRequest: false }, "leave_chat", done("leave"), done("accept")],
    [{ kind: "delete", messageId }, "delete_message", done("delete", { messageId }), done("delete", { messageId: third })],
    [{ kind: "seen", chatId, messageId }, "mark_chat_seen", done("seen"), done("seen", { chatId: third })],
    [{ kind: "notices_seen", until: at }, "mark_notices_seen", done("notices_seen", {}), done("seen")],
  ])("goes whole to its own function, with their token and their key: %j", async (command, name, answer, another) => {
    const token = await signIn();
    replies.set(rpc(name), says(answer));
    expect(await post(command)).toEqual({ status: 200, ...answer });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [rpc(name), token]]);
    expect(calls[1].body).toEqual({ p_operation_key: operationKey, p_command: command });
    // A whole and valid answer to another request is no answer.
    for (const wrong of [another, { ...answer, operationKey: third }]) {
      replies.set(rpc(name), says(wrong));
      expect(await post(command)).toMatchObject({ status: 503, code: "INBOX_UNCONFIRMED", message: UNSURE });
    }
    // Someone else signed in since the page was opened: nothing of theirs is touched.
    calls.length = 0;
    expect(await post(command, { accountId: third })).toMatchObject({ status: 409, code: "ACCOUNT_CHANGED" });
    expect(calls.map(({ what }) => what)).toEqual(["GET user"]);
  });

  it("keeps the words of a refusal", async () => {
    await signIn();
    for (const code of ["INBOX_NOT_FOUND", "INBOX_REQUEST_WAITS", "INBOX_ANSWERED", "INBOX_PROFILE_CHANGED", "INBOX_CLOSED", "INBOX_SELF", "INBOX_KEY_CONFLICT", "INBOX_PHOTOS_LATER", "PRODUCER_NOT_FOUND", "PRODUCER_NO_TEAM", "PRODUCER_HIDDEN", "MEDIA_NOT_FOUND", "SAFETY_SUSPENDED", "SAFETY_NOT_OPEN", "SAFETY_SLOW_DOWN", "PEOPLE_AGE_NEEDED", "SETUP_ACTOR_DISABLED"] as const) {
      replies.set(SEND, raise(code));
      expect(await post(send)).toEqual({ status: INBOX_REFUSALS[code].status, code, message: INBOX_REFUSALS[code].message });
    }
  });

  it("says that nothing changed only when that is sure", async () => {
    await signIn();
    replies.set(SEND, raise("deadlock detected", "40P01", 500));
    expect(await post(send)).toMatchObject({ status: 503, code: "INBOX_UNAVAILABLE", message: expect.stringContaining("this try changed nothing") as string });
    for (const unsure of [raise("canceling statement", "57014", 500), raise("something nobody named", "P0001", 400)]) {
      replies.set(SEND, unsure);
      expect(await post(send)).toMatchObject({ status: 503, code: "INBOX_UNCONFIRMED", message: UNSURE });
    }
    replies.set(SEND, missing("send_message"));
    expect(await post(send)).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(SEND, () => Response.json({ code: "PGRST202", message: "Could not find the function", details: null, hint: "Perhaps you meant to call the function public.send_message(p_key)" }, { status: 404 }));
    expect(await post(send)).toMatchObject({ status: 503, code: "INBOX_UNAVAILABLE" });
  });

  it("asks nothing of the database for a visitor, another site or a broken request", async () => {
    expect(await post(send)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    for (const headers of [{ Origin: "https://elsewhere.example" }, {}] as Record<string, string>[]) expect(await told(await POST(sent(send, {}, headers)))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    for (const command of [{ kind: "send" }, { ...send, actorId: third }, { ...send, text: null }, { ...send, text: " " }, { ...send, to: { kind: "club", clubId: third } }, { kind: "leave", chatId: "1", onlyRequest: false }, { kind: "leave", chatId }, { ...send, to: { kind: "member", memberId } }, { kind: "toString" }]) {
      expect(await post(command)).toMatchObject({ status: 400, code: "INBOX_REQUEST_INVALID" });
    }
    for (const body of ["{", JSON.stringify({ version: 1, accountId: alice.id, operationKey, command: send }).padEnd(65537)]) expect(await raw(body)).toMatchObject({ status: 400, code: "INBOX_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });

  it("takes the longest message there can be, with every letter escaped", async () => {
    await signIn();
    replies.set(SEND, says({ ...arrived, state: "open" }));
    const photos = Array.from({ length: 4 }, (_, index) => ({ mediaId: `${mediaId.slice(0, -1)}${index}`, description: "酒".repeat(300) }));
    const body = JSON.stringify({ version: 1, accountId: alice.id, operationKey, command: { ...send, text: "酒".repeat(2000), photos } })
      .replace(/"([^"]*)"/gu, (_, inside: string) => `"${Array.from({ length: inside.length }, (_unit, index) => `\\u${inside.charCodeAt(index).toString(16).padStart(4, "0")}`).join("")}"`);
    expect(await raw(body)).toMatchObject({ status: 200, messageId });
  });

  it("gives up on a body that never ends, before it calls anything", async () => {
    await signIn();
    vi.useFakeTimers();
    try {
      const body = new ReadableStream({ start: (stream) => { stream.enqueue(new TextEncoder().encode("{")); } });
      const answer = POST(new Request(`${ORIGIN}/api/pilot/inbox`, { method: "POST", headers: { Origin: ORIGIN }, body, duplex: "half" } as RequestInit));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await told(await answer)).toMatchObject({ status: 408, code: "REQUEST_TIMEOUT" });
    } finally { vi.useRealTimers(); }
    expect(calls).toEqual([]);
  });
});

describe("reading the inbox", () => {
  it.each(READS)("answers a person from their own function, and never with the server's key: %s", async (query, name, args, body) => {
    const token = await signIn(), view = new URLSearchParams(query).get("view")!;
    replies.set(rpc(name), says(whole(view, body)));
    expect(await get(query)).toEqual({ status: 200, ...whole(view, body) });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [rpc(name), token]]);
    expect(calls[1].body).toEqual(args);
    // An answer for somebody else, of another view, or with more in it than the port allows is no answer.
    for (const more of [{ accountId: third }, { view: "person" }, { blocked: true }]) {
      replies.set(rpc(name), says(whole(view, body, more)));
      expect(await get(query)).toMatchObject({ status: 503 });
    }
    replies.set(rpc(name), missing(name));
    expect(await get(query)).toMatchObject({ status: 503, code: "not_ready" });
  });

  it("says of no page that it has chats until the database does", async () => {
    await signIn();
    replies.set(rpc("read_inbox_counts"), says(whole("counts", { me: third, chats: 1, requests: 0, notices: 0 })));
    const answer = await get("?view=counts");
    expect(answer).toMatchObject({ status: 200, chats: 1 });
    expect(answer).not.toHaveProperty("pages");
  });

  it("doesn't take one chat, one person, one club or one page for another", async () => {
    await signIn();
    replies.set(rpc("read_chat"), says(whole("chat", { me: third, chat: { ...chat, chatId: third }, messages: [message], next: null, seenByOther: null })));
    expect(await get(`?view=chat&id=${chatId}`)).toMatchObject({ status: 503 });
    for (const wrong of [{ ...other, memberId: third }, { state: "former" }]) {
      replies.set(rpc("read_chat_with"), says(whole("with", { other: wrong, chatId: null, message: "at_once" })));
      expect(await get(`?view=with&id=${memberId}`)).toMatchObject({ status: 503 });
    }
    replies.set(rpc("read_room"), says(whole("room", { me: memberId, room })));
    expect(await get(`?view=room&clubId=${chatId}`)).toMatchObject({ status: 503 });
    replies.set(rpc("read_chat_with_page"), says(whole("with_page", { from: memberId, other: page, chatId: null, message: "as_request" })));
    expect(await get(`?view=with_page&pageId=${chatId}`)).toMatchObject({ status: 503 });
    replies.set(rpc("read_page_chats"), says(whole("page_chats", { me: memberId, as, rows: [], next: null })));
    expect(await get(`?view=page_chats&pageId=${chatId}`)).toMatchObject({ status: 503 });
  });

  it("gives one answer for whatever a person can't see, and says who can't read at all", async () => {
    await signIn();
    for (const [code, status] of [["INBOX_NOT_FOUND", 404], ["PEOPLE_NOT_JOINED", 403], ["PEOPLE_AGE_NEEDED", 403], ["SETUP_ACTOR_DISABLED", 403]] as const) {
      replies.set(rpc("read_chat"), raise(code));
      expect(await get(`?view=chat&id=${chatId}`)).toMatchObject({ status, code });
    }
    for (const [code, status, words] of [
      ["PRODUCER_NOT_FOUND", 404, "find that producer"], ["INBOX_SELF", 400, "to a page that you run"], ["PRODUCER_NO_TEAM", 409, "Nobody runs this page now"], ["PRODUCER_NOT_ON_TEAM", 403, "aren't on this producer's team"],
    ] as const) {
      replies.set(rpc("read_chat_with_page"), raise(code));
      const answer = await get(`?view=with_page&pageId=${third}`);
      expect(answer).toMatchObject({ status, code, message: expect.stringContaining(words) as string });
      expect(answer).not.toMatchObject({ message: expect.stringMatching(/sent|saved|changed/) as string });
    }
    // A cursor that nobody gave out. Nothing could have changed, so the words don't speak of it.
    replies.set(rpc("read_my_chats"), raise("INBOX_REQUEST_INVALID", "22023", 400));
    expect(await get("?view=chats&after=x")).toEqual({ status: 400, code: "INBOX_REQUEST_INVALID", message: "Something in this request isn't right." });
  });

  it("is for signed-in people alone", async () => {
    for (const [query] of READS) expect(await get(query)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    expect(calls).toEqual([]);
  });

  it.each(["", "?view=toString", "?view=chat", "?view=chat&id=1", `?view=chat&id=${chatId}&id=${third}`, `?view=chat&id=${chatId}&accountId=1`, "?view=chats&after=", "?view=chats&after=next%00", "?view=notices&after=%00", `?view=chat&id=${chatId}&before=next%00`, "?view=counts&after=x", "?view=room", `?view=room&id=${third}`, "?view=with_page", `?view=with_page&id=${third}`, `?view=page_chats&pageId=${third}&after=`, `?view=page_chats&pageId=${third}&after=next%00`])("is refused when no screen asks it: %s", async (query) => {
    await signIn();
    expect(await get(query)).toMatchObject({ status: 400, code: "INBOX_REQUEST_INVALID" });
    expect(calls).toEqual([]);
  });
});
