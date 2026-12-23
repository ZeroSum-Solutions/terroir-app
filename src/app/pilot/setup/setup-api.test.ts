import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { pauseReads, READ_LIMIT_MS, READ_TIMEOUT_MESSAGE } from "@/lib/pilot/read-fetch";
import { clearSetupStorage, readDraft, requestKeyFor, saveDraft, sendSetup, settleRequestKey, type Sent } from "./setup-api";

const ACCOUNT = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";

const body = { businessName: "North", venueName: "Bar", places: [] };
const refused = (status: number, code: string): Sent<unknown> => ({ ok: false, status, code, message: "" });

afterEach(() => { sessionStorage.clear(); vi.unstubAllGlobals(); });

describe("requests while someone signs out", () => {
  it("holds a read back but never a write", async () => {
    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => { sent.push(url); return Response.json({}); }));
    const resume = pauseReads();
    const reading = sendSetup("/read", z.object({}));
    expect(await sendSetup("/write", z.object({}), { body })).toEqual({ ok: true, data: {} }); expect(sent).toEqual(["/write"]);
    resume();
    expect(await reading).toEqual({ ok: true, data: {} }); expect(sent).toEqual(["/write", "/read"]);
  });
});

describe("a slow connection", () => {
  const URL = "/api/pilot/setup";
  const never = () => new Promise<never>(() => undefined);
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it.each([
    ["never answers", never],
    ["stops halfway through its answer", async () => ({ ok: true, status: 200, json: never })],
  ])("ends a read that %s at the limit and says why", async (_how, answer) => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(answer));
    const settled = vi.fn();
    void sendSetup(URL, z.object({})).then(settled);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith({ ok: false, status: 0, code: "TIMEOUT", message: READ_TIMEOUT_MESSAGE });
  });

  const NO_ACCESS = "You don’t have access to this. Check which account is signed in.";

  it.each([
    ["never come", never],
    ["can't be read", async () => { throw new SyntaxError("not JSON"); }],
  ])("says that access was refused when the words of a 403 %s", async (_how, json) => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 403, json })));
    const sent = sendSetup(URL, z.object({}), { body: {}, refusalWait: 1_000 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await sent).toEqual({ ok: false, status: 403, code: "HTTP_403", message: NO_ACCESS });
  });

  it("leaves no timer behind once the words of a 403 are read", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: "SETUP_NOT_OWNER", message: "Only an owner can." }, { status: 403 })));
    expect(await sendSetup(URL, z.object({}), { body: {}, refusalWait: 1_000 })).toMatchObject({ status: 403, message: "Only an owner can." });
    expect(vi.getTimerCount()).toBe(0);
  });

  const refusedLate = () => new Promise((done) => setTimeout(done, READ_LIMIT_MS - 500, { ok: false, status: 403, json: never }));

  it("counts a 403 whose words are still missing at the limit as a refusal, not as a timeout", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(refusedLate));
    const settled = vi.fn();
    void sendSetup(URL, z.object({}), { refusalWait: 1_000 }).then(settled);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ ok: false, status: 403, code: "HTTP_403", message: NO_ACCESS }));
  });

  it("stays quiet when the page stops a read after its 403 arrived", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(refusedLate));
    const page = new AbortController(), settled = vi.fn();
    void sendSetup(URL, z.object({}), { signal: page.signal, refusalWait: 1_000 }).then(settled);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 100);
    page.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toHaveBeenCalledWith({ ok: false, status: 0, code: "ABORTED", message: "" });
  });

  it("never cuts a write short, because it may already be saved", async () => {
    vi.useFakeTimers();
    const send = vi.fn((_url: string, _init?: RequestInit) => never());
    vi.stubGlobal("fetch", send);
    const settled = vi.fn();
    void sendSetup(URL, z.object({}), { body: {} }).then(settled);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS * 10);
    expect(settled).not.toHaveBeenCalled();
    expect(send.mock.calls[0][1]?.signal?.aborted ?? false).toBe(false);
  });

  it("stays quiet when the page stops the read itself", async () => {
    vi.stubGlobal("fetch", vi.fn(never));
    const page = new AbortController();
    const sent = sendSetup(URL, z.object({}), { signal: page.signal });
    page.abort();
    expect(await sent).toMatchObject({ ok: false, code: "ABORTED", message: "" });
  });
});

describe("request keys after an answer", () => {
  it("drops the key after a refusal, so a lost-access replay is never sent again", () => {
    const first = requestKeyFor(ACCOUNT, "create", body);
    settleRequestKey(ACCOUNT, "create", refused(403, "SETUP_NOT_OWNER"));
    expect(requestKeyFor(ACCOUNT, "create", body)).not.toBe(first);
  });

  it("leaves the key of a newer request in the same place alone", () => {
    const first = requestKeyFor(ACCOUNT, "create", body), newer = { ...body, venueName: "Cellar" }, second = requestKeyFor(ACCOUNT, "create", newer);
    settleRequestKey(ACCOUNT, "create", { ok: true, data: {} }, first);
    expect(requestKeyFor(ACCOUNT, "create", newer)).toBe(second);
    settleRequestKey(ACCOUNT, "create", { ok: true, data: {} }, second);
    expect(requestKeyFor(ACCOUNT, "create", newer)).not.toBe(second);
  });

  it("drops the key after a success", () => {
    const first = requestKeyFor(ACCOUNT, "create", body);
    settleRequestKey(ACCOUNT, "create", { ok: true, data: {} });
    expect(requestKeyFor(ACCOUNT, "create", body)).not.toBe(first);
  });

  it.each([
    [0, "OFFLINE"], [401, "HTTP_401"], [408, "SETUP_REQUEST_TIMEOUT"], [429, "HTTP_429"], [502, "SETUP_UNREADABLE"], [503, "SETUP_BUSY"], [503, "SETUP_UNAVAILABLE"],
  ])("keeps the key while the outcome is unknown (%i %s)", (status, code) => {
    const first = requestKeyFor(ACCOUNT, "create", body);
    settleRequestKey(ACCOUNT, "create", refused(status, code));
    expect(requestKeyFor(ACCOUNT, "create", body)).toBe(first);
  });
});

describe("storage per account", () => {
  it("keeps each account's typing and keys apart", () => {
    saveDraft(ACCOUNT, "create", "first");
    const key = requestKeyFor(ACCOUNT, "create", body);
    expect(readDraft(OTHER, "create")).toBeNull();
    expect(requestKeyFor(OTHER, "create", body)).not.toBe(key);
  });

  it("removes what other accounts and older unscoped entries left, and keeps the named account's", () => {
    saveDraft(ACCOUNT, "create", "mine");
    saveDraft(OTHER, "create", "theirs");
    requestKeyFor(OTHER, "create", body);
    sessionStorage.setItem("terroir:pilot-setup:draft:create", "unscoped");
    sessionStorage.setItem("terroir:other", "kept");
    clearSetupStorage(ACCOUNT);
    expect(readDraft(ACCOUNT, "create")).toBe("mine");
    expect(Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index)).sort()).toEqual(["terroir:other", `terroir:pilot-setup:${ACCOUNT}:draft:create`]);
  });
});
