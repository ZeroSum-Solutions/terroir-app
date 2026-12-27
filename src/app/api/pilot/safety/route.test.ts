// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100";
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const [CONTACT, REPORT, RELATION, HELD, READY] = ["set_member_contact", "report_content", "read_member_contact", "read_held_members", "read_my_follows"].map(rpc);
const [other, third, operationKey, reportId] = ["c2", "c3", "e1", "f1"].map((end) => `00000000-0000-4000-8000-0000000000${end}`);
const AT = "2030-01-01T00:00:00.000000Z";

const raise = (message: string, code = "42501", status = 403) => () => Response.json({ code, message, details: null, hint: null }, { status });
const says = (value: unknown) => () => Response.json(value);
const told = async (response: Response) => {
  expect(response.headers.get("cache-control")).toBe("no-store");
  return { status: response.status, ...await response.json() as object };
};
const read = (query: string) => new Request(`${ORIGIN}/api/pilot/safety${query}`);
const get = async (query: string) => told(await GET(read(query)));
const sent = (command: object, more: object = {}, headers: Record<string, string> = { Origin: ORIGIN }) => new Request(`${ORIGIN}/api/pilot/safety`, {
  method: "POST", headers, body: JSON.stringify({ version: 1, accountId: alice.id, operationKey, command, ...more }),
});
const post = async (command: object, more?: object) => told(await POST(sent(command, more)));
const signIn = async () => (await signInAs(alice)).access;

const item = { kind: "member_profile", id: other };
const report = { kind: "report", item, reason: "spam", note: "An invented note" };
const decide = { kind: "decide", item, decision: { action: "dismiss" }, note: "An invented note", seen: { reports: 1, decisions: 0, suspensions: 0 } };
const saved = { version: 1, operationKey, replayed: false, outcome: "done" };
const relation = { version: 1, accountId: alice.id, view: "relation", body: { memberId: other, blocked: true, muted: false } };
const held = (view: string) => ({ version: 1, accountId: alice.id, view, body: { rows: [{ memberId: other, name: null, at: AT }], next: "next page" } });

beforeEach(async () => {
  resetFakeAuth();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.spyOn(console, "error").mockImplementation(() => {});
  // The database is ready, which the route asks once.
  replies.set(READY, raise("permission denied for function read_my_follows"));
  await GET(read("?view=blocks"));
  calls.length = 0;
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("what a member does", () => {
  const person = (kind: string) => [{ kind, memberId: other }, CONTACT, { p_kind: kind, p_member_id: other }, { ...saved, kind, memberId: other }] as const;
  it.each([
    person("block"), person("unblock"), person("mute"), person("unmute"),
    [report, REPORT, { p_kind: "member_profile", p_item: other, p_reason: "spam", p_note: "An invented note" }, { ...saved, kind: "report", item, reportId }] as const,
    [{ ...report, note: null }, REPORT, { p_kind: "member_profile", p_item: other, p_reason: "spam", p_note: null }, { ...saved, kind: "report", item, reportId }] as const,
  ])("goes to its own function, with their token and their key: $kind", async (command, name, args, answer) => {
    const token = await signIn();
    replies.set(name, says(answer));
    expect(await post(command)).toEqual({ status: 200, ...answer });
    expect(calls.map((call) => [call.what, call.token])).toEqual([["GET user", token], [name, token]]);
    expect(calls[1].body).toEqual({ p_operation_key: operationKey, ...args });
    // A whole and valid answer about someone else, or to another request, is no answer.
    for (const wrong of ["memberId" in answer ? { ...answer, memberId: third } : { ...answer, item: { ...item, id: third } }, { ...answer, operationKey: third }]) {
      replies.set(name, says(wrong));
      expect(await post(command)).toMatchObject({ status: 503, message: expect.stringMatching(/^We don't know if this was saved\./u) as string });
    }
    // Someone else signed in since the page was opened: nothing of theirs is touched.
    calls.length = 0;
    expect(await post(command, { accountId: third })).toMatchObject({ status: 409, code: "ACCOUNT_CHANGED" });
    expect(calls.map(({ what }) => what)).toEqual(["GET user"]);
  });

  it("keeps the words of a refusal", async () => {
    await signIn();
    for (const code of ["SAFETY_SELF", "SAFETY_NOT_FOUND", "SAFETY_SLOW_DOWN", "SAFETY_NOT_OPEN", "SAFETY_KEY_CONFLICT", "PEOPLE_AGE_NEEDED", "PEOPLE_NOT_JOINED", "SETUP_ACTOR_DISABLED"] as const) {
      replies.set(REPORT, raise(code));
      expect(await post(report)).toEqual({ status: SAFETY_REFUSALS[code].status, code, message: SAFETY_REFUSALS[code].message });
    }
  });

  it("says that nothing was saved only when that is sure", async () => {
    await signIn();
    replies.set(REPORT, raise("deadlock detected", "40P01", 500));
    expect(await post(report)).toMatchObject({ status: 503, message: expect.stringContaining("nothing was saved") as string });
    replies.set(REPORT, raise("canceling statement", "57014", 500));
    expect(await post(report)).toMatchObject({ status: 503, message: expect.stringMatching(/^We don't know if this was saved\./u) as string });
  });

  it("is not ready where the database has no reports yet", async () => {
    await signIn();
    replies.set(REPORT, raise("Could not find the function public.report_content", "PGRST202", 404));
    expect(await post(report)).toMatchObject({ status: 503, code: "not_ready" });
    // A block that can't be found is a fault: joining waits for it.
    replies.set(CONTACT, raise("Could not find the function public.set_member_contact", "PGRST202", 404));
    expect(await post({ kind: "block", memberId: other })).toMatchObject({ status: 503, code: "SAFETY_UNAVAILABLE", message: expect.stringContaining("nothing was saved") });
  });

  it("asks nothing of the database for a visitor, another site, a broken request or a decision", async () => {
    expect(await post(report)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    calls.length = 0;
    expect(await told(await POST(sent(report, {}, { Origin: "https://elsewhere.example" })))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    expect(await told(await POST(sent(report, {}, {})))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    for (const command of [{ kind: "block" }, { kind: "block", memberId: other, actorId: third }, { ...report, reason: "other", note: null }, { ...report, item: { ...item, kind: "storage_unit" } }]) {
      expect(await post(command)).toMatchObject({ status: 400, code: "SAFETY_REQUEST_INVALID" });
    }
    expect(await post(decide)).toMatchObject({ status: 503, code: "not_ready" });
    expect(calls).toEqual([]);
  });
});

describe("what a member reads", () => {
  it.each([
    [`?view=relation&memberId=${other}`, RELATION, { p_member_id: other }, relation, { ...relation, body: { ...relation.body, memberId: third } }],
    ["?view=blocks", HELD, { p_view: "blocks", p_after: null }, held("blocks"), held("mutes")],
    ["?view=mutes&after=next%20page", HELD, { p_view: "mutes", p_after: "next page" }, held("mutes"), held("blocks")],
  ])("is their own: %s", async (query, name, args, answer, another) => {
    expect(await get(query)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    expect(calls).toEqual([]);
    const token = await signIn();
    replies.set(name, says(answer));
    expect(await get(query)).toEqual({ status: 200, ...answer });
    expect(calls.map((call) => [call.what, call.token, call.body])).toEqual([["GET user", token, null], [name, token, args]]);
    for (const wrong of [another, { ...answer, accountId: third }]) {
      replies.set(name, says(wrong));
      expect(await get(query)).toMatchObject({ status: 503 });
    }
    replies.set(name, raise("PEOPLE_NOT_JOINED"));
    expect(await get(query)).toMatchObject({ status: 403, code: "PEOPLE_NOT_JOINED" });
  });

  it.each(["standing", "reports", "notices", "desk&state=open", `case&kind=member_profile&id=${other}`])("is not ready yet: %s", async (view) => {
    await signIn();
    expect(await get(`?view=${view}`)).toMatchObject({ status: 503, code: "not_ready" });
    expect(calls).toEqual([]);
  });

  it.each(["", "?view=toString", "?view=relation", "?view=relation&memberId=1", "?view=blocks&after=", "?view=blocks&view=mutes", "?view=blocks&accountId=1", `?view=relation&memberId=${other}&memberId=${third}`])("refuses what no screen asks: %s", async (query) => {
    await signIn();
    expect(await get(query)).toEqual({ status: 400, code: "SAFETY_REQUEST_INVALID", message: "Something in this request isn't right." });
    expect(calls).toEqual([]);
  });
});

it("does nothing before the database is ready for people to join", async () => {
  vi.resetModules();
  const fresh = await import("./route");
  await signIn();
  calls.length = 0;
  replies.set(READY, raise("Could not find the function public.read_my_follows", "PGRST202", 404));
  expect(await told(await fresh.GET(read("?view=blocks")))).toMatchObject({ status: 503, code: "not_ready" });
  expect(await told(await fresh.POST(sent(report)))).toMatchObject({ status: 503, code: "not_ready" });
  expect(new Set(calls.map(({ what }) => what))).toEqual(new Set([READY]));
});
