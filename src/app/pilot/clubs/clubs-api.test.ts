import { afterEach, describe, expect, it, vi } from "vitest";

import { CLUBS_REFUSALS, type ClubsCommand, type ClubsRefusalCode } from "@/domains/pilot/clubs/port";

import { findMembers, readClubs, sendClubs } from "./clubs-api";
import { ana, bo, member, refusal, uuid } from "./clubs-test-helpers";

const answers = (response: () => Response | Promise<Response>) => vi.stubGlobal("fetch", vi.fn(async () => response()));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const clubId = uuid(50), codes = Object.keys(CLUBS_REFUSALS) as ClubsRefusalCode[];
const send = (command: ClubsCommand = { kind: "join_club", clubId }) => sendClubs({ version: 1, accountId: bo, operationKey: uuid(60), command });
const read = (accountId: string | null = bo) => readClubs({ view: "clubs" }, accountId, new AbortController().signal);
const result = (of: string) => Response.json({ version: 1, operationKey: uuid(60), replayed: false, outcome: "done", clubId: of, kind: "join_club", place: "member" });
const list = (accountId: string | null) => Response.json({ version: 1, accountId, view: "clubs", body: { rows: [], next: null } });

describe("a command", () => {
  it("is done when the answer is about this club", async () => {
    answers(() => result(clubId));
    expect(await send()).toMatchObject({ ok: true, value: { clubId, place: "member" } });
  });

  it.each([
    ["an answer about another club", () => result(uuid(51))], ["an answer that isn't one", () => Response.json({ ok: true })], ["a page instead of an answer", () => new Response("<html>")],
    ["408", () => new Response(null, { status: 408 })], ["500", () => new Response(null, { status: 500 })], ["502", () => new Response("<html>", { status: 502 })],
    ["no connection", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("may have been saved after %s", async (_what, response) => {
    answers(response);
    expect(await send()).toMatchObject({ ok: false, code: "unknown", words: expect.stringContaining("we don’t know if this was saved") });
  });

  it("stops waiting, and then it may have been saved", async () => {
    const limit = new AbortController(), timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    vi.stubGlobal("fetch", (_url: string, { signal }: RequestInit) => new Promise((_done, stop) => signal!.addEventListener("abort", () => stop(signal!.reason))));
    const sent = send();
    limit.abort();
    expect([await sent, timeout.mock.calls]).toMatchObject([{ code: "unknown" }, [[20_000]]]);
  });

  it("wasn't saved after a refusal that nobody planned for", async () => {
    answers(() => new Response(null, { status: 403 }));
    expect(await send()).toMatchObject({ code: "refused", words: expect.stringContaining("nothing was saved") });
  });

  it.each(codes)("is refused with %s in the port's words, whatever the server wrote", async (code) => {
    answers(() => refusal(code));
    // The sign-in can end after it was carried out.
    expect(await send()).toEqual({ ok: false, code, words: CLUBS_REFUSALS[code].message, ...(code === "SETUP_AUTH_REQUIRED" ? { unclear: true } : {}) });
  });

  it("is settled after a try without a clear answer only by a yes, or by a refusal of the port once it has looked", async () => {
    const again = async (response: () => Response) => { answers(response); return sendClubs({ version: 1, accountId: bo, operationKey: uuid(60), command: { kind: "join_club", clubId } }, true); };
    for (const code of codes) {
      const isOpen = ["SETUP_AUTH_REQUIRED", "ACCOUNT_CHANGED", "SETUP_ACTOR_DISABLED", "PEOPLE_NOT_JOINED"].includes(code);
      expect(await again(() => refusal(code))).toEqual({ ok: false, code, words: CLUBS_REFUSALS[code].message, ...(isOpen ? { unclear: true } : {}) });
    }
    for (const [status, code] of [[429, undefined], [403, undefined], [404, undefined], [503, "not_ready"], [403, "age_needed"], [500, undefined]] as const) {
      expect(await again(() => Response.json({ code, message: "x" }, { status }))).toMatchObject({ ok: false, unclear: true });
    }
    expect(await again(() => result(clubId))).toMatchObject({ ok: true });
  });
});

describe("a read", () => {
  it.each(codes)("refused with %s says nothing of saving, because nothing was", async (code) => {
    answers(() => refusal(code));
    const sent = await read();
    expect(sent).toMatchObject({ ok: false, code, words: expect.stringMatching(/^[A-Z].*[^.]\.$/) });
    expect(sent).not.toMatchObject({ words: expect.stringMatching(/othing (new |you entered )?was/) });
  });

  it("shows nobody what was read for somebody else", async () => {
    for (const [reader, readFor, isShown] of [[bo, bo, true], [bo, ana, false], [bo, null, false], [null, bo, false], [null, null, true]] as const) {
      answers(() => list(readFor));
      expect(await read(reader)).toMatchObject(isShown ? { ok: true } : { ok: false, code: "ACCOUNT_CHANGED" });
    }
  });

  it("knows the age question and a part that isn't built", async () => {
    answers(() => Response.json({ code: "age_needed", message: "Confirm your age." }, { status: 403 }));
    expect(await read()).toEqual({ ok: false, code: "age_needed", words: "Confirm your age." });
    answers(() => Response.json({ code: "not_ready", message: "x" }, { status: 503 }));
    expect(await read()).toEqual({ ok: false, code: "not_ready", words: "This part of Terroir is not ready yet." });
  });

  it.each([["no connection", () => Promise.reject(new TypeError("Failed to fetch"))], ["500", () => new Response(null, { status: 500 })], ["403", () => new Response(null, { status: 403 })], ["nonsense", () => Response.json({})]])("can be tried again after %s", async (_what, response) => {
    answers(response);
    expect(await read()).toMatchObject({ ok: false, code: "unknown", words: expect.stringContaining("try again") });
    expect(await findMembers("bo", new AbortController().signal)).toMatchObject({ ok: false, code: "unknown" });
  });

  it("and a command know that somebody has to sign in, also when the answer has no code", async () => {
    for (const body of [JSON.stringify({ message: "Sign in" }), "<html>"]) {
      answers(() => new Response(body, { status: 401 }));
      const signIn = { ok: false, code: "SETUP_AUTH_REQUIRED", words: CLUBS_REFUSALS.SETUP_AUTH_REQUIRED.message };
      expect([await read(), await findMembers("bo", new AbortController().signal), await send()]).toMatchObject([{ code: signIn.code }, { code: signIn.code }, signIn]);
    }
  });

  it("says nothing to a page that stopped it", async () => {
    answers(() => list(bo));
    await expect(readClubs({ view: "clubs" }, bo, AbortSignal.abort(new Error("stopped")))).rejects.toThrow("stopped");
    await expect(findMembers("bo", AbortSignal.abort(new Error("stopped")))).rejects.toThrow("stopped");
  });

  it("finds people by handle", async () => {
    const person = { state: "member", memberId: member(ana), handle: "ana_test", displayName: "Ana" };
    answers(() => Response.json({ version: 1, view: "find", people: [person] }));
    expect(await findMembers("ana", new AbortController().signal)).toEqual({ ok: true, value: [person] });
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe("/api/pilot/people?view=find&handle=ana");
  });
});
