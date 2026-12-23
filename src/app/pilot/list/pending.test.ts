import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const asked = { accountId: id(90), businessId: id(1), venueId: id(2) };
const kept = (key = 9) => ({ kind: "change" as const, request: { action: "remove" as const, requestKey: id(key), ...asked, approvalId: id(201) }, packageIds: [id(101)], words: "Remove a wine." });
/** A new copy of the module has an empty memory, as after a reload. */
const reloaded = async () => { vi.resetModules(); return import("./pending"); };

beforeEach(() => { sessionStorage.clear(); vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 503 }))); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("the request kept for an unclear answer", () => {
  it("is stored before it is sent, and stays held while it is on its way", async () => {
    const page = await reloaded();
    let stored: string | null = null, during: unknown;
    vi.stubGlobal("fetch", vi.fn(async () => { stored = sessionStorage.getItem(sessionStorage.key(0)!); during = page.pendingRequest(asked); return Response.json({}, { status: 503 }); }));
    expect(await page.sendKept(kept(), { again: false })).toEqual({ state: "unclear" });
    expect(stored).toContain(id(9));
    expect(during).toEqual({ kept: kept(), sending: true });
    expect(page.pendingRequest(asked)).toEqual({ kept: kept(), sending: false });
  });

  it("survives a reload, for the same account and venue only", async () => {
    await (await reloaded()).sendKept(kept(), { again: false });
    const page = await reloaded();
    expect(page.pendingRequest(asked)).toEqual({ kept: kept(), sending: false });
    expect(page.pendingRequest({ ...asked, venueId: id(3) })).toBeNull();
    expect(page.pendingRequest({ ...asked, accountId: id(91) })).toBeNull();
    page.forgetOtherAccounts(asked.accountId);
    expect(page.pendingRequest(asked)).toEqual({ kept: kept(), sending: false });
    page.forgetOtherAccounts(id(91));
    expect(page.pendingRequest(asked)).toBeNull();
  });

  it("ignores a stored entry it can't read", async () => {
    sessionStorage.setItem(`terroir:pilot-list:${asked.accountId}:${asked.businessId}:${asked.venueId}`, "[{\"kind\":\"other\"}]");
    expect((await reloaded()).pendingRequest(asked)).toBeNull();
  });
});
