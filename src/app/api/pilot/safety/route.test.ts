// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SAFETY_REFUSALS } from "@/domains/pilot/safety/port";
import { alice, calls, jar, replies, resetFakeAuth, signInAs } from "@/lib/auth/fake-auth.test-helper";
import { GET, POST } from "./route";

vi.mock("next/headers", () => ({ cookies: async () => jar }));

const ORIGIN = "http://127.0.0.1:3100";
const rpc = (name: string) => `POST /rest/v1/rpc/${name}`;
const [CONTACT, REPORT, DECIDE, RELATION, HELD, READY] = ["set_member_contact", "report_content", "decide_case", "read_member_contact", "read_held_members", "read_my_follows"].map(rpc);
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
const decide = (decision: { action: string }) => ({ kind: "decide", item, decision, note: "An invented note", seen: { reports: 3, decisions: 2, suspensions: 1 } });
const saved = { version: 1, operationKey, replayed: false, outcome: "done" };
const relation = { version: 1, accountId: alice.id, view: "relation", body: { memberId: other, blocked: true, muted: false } };
const own = (view: string, body: object) => ({ version: 1, accountId: alice.id, view, body });
const page = (row: object) => ({ rows: [row], next: "next page" });
const caseRow = { item, itemState: "visible", about: { memberId: other, handle: "bea", displayName: "Bea" }, openReports: 1, reasons: [{ reason: "spam", count: 1 }], firstAt: AT, lastAt: AT };
const oneCase = {
  ...caseRow, writtenAs: null, seen: { reports: 1, decisions: 0, suspensions: 0 }, suspensions: [], actions: ["dismiss", "hide"], copies: [{ at: AT, text: "Bea", photoIds: [] }],
  reports: { rows: [{ reportId, reason: "spam", note: null, at: AT, open: true }], next: null }, decisions: [],
};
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
    ...([[{ action: "dismiss" }, null, null], [{ action: "hide", rule: "hate" }, "hate", null], [{ action: "suspend", rule: "threat", days: 7 }, "threat", 7],
      [{ action: "suspend", rule: "threat", days: null }, "threat", null], [{ action: "lift" }, null, null]] as const).map(([decision, rule, days]) => [
      decide(decision), DECIDE,
      { p_kind: "member_profile", p_item: other, p_action: decision.action, p_rule: rule, p_days: days, p_note: "An invented note", p_seen_reports: 3, p_seen_decisions: 2, p_seen_suspensions: 1 },
      { version: 1, operationKey, replayed: false, kind: "decide", item, action: decision.action, decisionId: reportId },
    ] as const),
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

  it("keeps the words a moderator gets about a case that moved on", async () => {
    await signIn();
    for (const code of ["SAFETY_NOT_MODERATOR", "SAFETY_SUSPENDED", "SAFETY_CASE_CHANGED", "SAFETY_ACTION_UNAVAILABLE"] as const) {
      replies.set(DECIDE, raise(code));
      expect(await post(decide({ action: "dismiss" }))).toEqual({ status: SAFETY_REFUSALS[code].status, code, message: SAFETY_REFUSALS[code].message });
    }
  });

  it("is not ready where the database has no reports yet", async () => {
    await signIn();
    replies.set(REPORT, raise("Could not find the function public.report_content", "PGRST202", 404));
    expect(await post(report)).toMatchObject({ status: 503, code: "not_ready" });
    replies.set(DECIDE, raise("Could not find the function public.decide_case", "PGRST202", 404));
    expect(await post(decide({ action: "dismiss" }))).toMatchObject({ status: 503, code: "not_ready" });
    // A block that can't be found is a fault: joining waits for it.
    replies.set(CONTACT, raise("Could not find the function public.set_member_contact", "PGRST202", 404));
    expect(await post({ kind: "block", memberId: other })).toMatchObject({ status: 503, code: "SAFETY_UNAVAILABLE", message: expect.stringContaining("nothing was saved") });
  });

  it("asks nothing of the database for a visitor, another site or a broken request", async () => {
    expect(await post(report)).toMatchObject({ status: 401, code: "SETUP_AUTH_REQUIRED" });
    await signIn();
    calls.length = 0;
    expect(await told(await POST(sent(report, {}, { Origin: "https://elsewhere.example" })))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    expect(await told(await POST(sent(report, {}, {})))).toMatchObject({ status: 403, code: "NOT_ALLOWED" });
    for (const command of [{ kind: "block" }, { kind: "block", memberId: other, actorId: third }, { ...report, reason: "other", note: null }, { ...report, item: { ...item, kind: "storage_unit" } },
      decide({ action: "hide" }), { ...decide({ action: "dismiss" }), note: null }, { ...decide({ action: "dismiss" }), seen: undefined }]) {
      expect(await post(command)).toMatchObject({ status: 400, code: "SAFETY_REQUEST_INVALID" });
    }
    expect(calls).toEqual([]);
  });
});

describe("what a member reads", () => {
  it.each([
    [`?view=relation&memberId=${other}`, RELATION, { p_member_id: other }, relation, { ...relation, body: { ...relation.body, memberId: third } }],
    ["?view=blocks", HELD, { p_view: "blocks", p_after: null }, held("blocks"), held("mutes")],
    ["?view=mutes&after=next%20page", HELD, { p_view: "mutes", p_after: "next page" }, held("mutes"), held("blocks")],
    ["?view=standing", rpc("read_my_standing"), {}, own("standing", { moderator: false, suspension: { rule: "spam", at: AT, until: null } }), own("standing", { moderator: false })],
    ["?view=reports", rpc("read_my_reports"), { p_after: null }, own("reports", page({ reportId, kind: "member_profile", reason: "spam", note: null, at: AT, outcome: "waiting", decidedAt: null })), held("blocks")],
    ["?view=notices&after=a", rpc("read_my_notices"), { p_after: "a" }, own("notices", page({ decisionId: reportId, action: "hide", kind: "member_profile", madeAt: AT, rule: "spam", until: null, at: AT })), held("blocks")],
    ["?view=desk&state=open", rpc("read_case_desk"), { p_state: "open", p_after: null }, own("desk", page(caseRow)), held("blocks")],
    ["?view=desk&state=decided&after=a", rpc("read_case_desk"), { p_state: "decided", p_after: "a" }, own("desk", page(caseRow)), own("case", oneCase)],
    [`?view=case&kind=member_profile&id=${other}&after=50`, rpc("read_case"), { p_kind: "member_profile", p_item: other, p_after: "50" }, own("case", oneCase),
      own("case", { ...oneCase, item: { ...item, id: third } })],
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

  it("keeps the words of a refusal about the desk", async () => {
    await signIn();
    for (const [name, query] of [["read_case_desk", "?view=desk&state=open"], ["read_case", `?view=case&kind=member_profile&id=${other}`]]) {
      for (const code of ["SAFETY_NOT_MODERATOR", "SAFETY_SUSPENDED", "SAFETY_NOT_FOUND"] as const) {
        replies.set(rpc(name), raise(code));
        expect(await get(query)).toEqual({ status: SAFETY_REFUSALS[code].status, code, message: SAFETY_REFUSALS[code].message });
      }
      replies.set(rpc(name), raise("PEOPLE_AGE_NEEDED"));
      expect(await get(query)).toMatchObject({ status: 403, code: "PEOPLE_AGE_NEEDED", message: expect.stringMatching(/^Confirm that you are 21 or older/u) as string });
    }
  });

  it.each(["", "?view=toString", "?view=relation", "?view=relation&memberId=1", "?view=blocks&after=", "?view=blocks&after=next%00", "?view=reports&after=%00", "?view=desk&state=open&after=next%00", "?view=blocks&view=mutes", "?view=blocks&accountId=1", "?view=standing&after=a", "?view=desk", "?view=desk&state=all",
    `?view=case&id=${other}`, `?view=case&kind=storage_unit&id=${other}`, `?view=case&kind=member_profile&id=${other}&after=0`, `?view=relation&memberId=${other}&memberId=${third}`])("refuses what no screen asks: %s", async (query) => {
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
