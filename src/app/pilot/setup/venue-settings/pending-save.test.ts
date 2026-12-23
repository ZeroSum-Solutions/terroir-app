import { afterEach, describe, expect, it, vi } from "vitest";

import { clearSetupStorage } from "../setup-api";
import { clearPending, keepPending, readPending, type PendingSave } from "./pending-save";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scope = { businessId: id(1), venueId: id(2) };
const base = { timeZone: null, dayStartHour: null, currency: null };
const pending = (key: number): PendingSave => ({ request: { ...scope, requestKey: id(key), expectedVersion: 0, settings: { ...base, currency: "EUR" } }, base });
const name = (account: string) => `terroir:pilot-unanswered:${account}:venue-settings:${id(2)}`;

afterEach(() => { sessionStorage.clear(); vi.restoreAllMocks(); });

describe("a save waiting for its answer", () => {
  it("is found by the same account and venue only, until it is answered", () => {
    keepPending(id(50), pending(9));
    expect(readPending(id(50), scope)).toEqual(pending(9));
    expect(readPending(id(51), scope)).toBeNull();
    expect(readPending(id(50), { ...scope, venueId: id(3) })).toBeNull();
    expect(readPending(id(50), { ...scope, businessId: id(3) })).toBeNull();
    clearPending(id(50), pending(8));
    expect(readPending(id(50), scope)).toEqual(pending(9));
    clearPending(id(50), pending(9));
    expect(readPending(id(50), scope)).toBeNull();
    expect(sessionStorage).toHaveLength(0);
  });
  it.each([["the session changes", undefined], ["another account opens setup", id(61)]])("is still there for its own account after %s and the page is loaded again", async (_name, keep) => {
    keepPending(id(60), pending(9));
    clearSetupStorage(keep);
    vi.resetModules();
    const reloaded = await import("./pending-save");
    expect(reloaded.readPending(id(60), scope)).toEqual(pending(9));
    expect(reloaded.readPending(id(61), scope)).toBeNull();
  });
  it("is read from this tab's storage after a reload", () => {
    sessionStorage.setItem(name(id(52)), JSON.stringify(pending(9)));
    expect(readPending(id(52), scope)).toEqual(pending(9));
  });
  it.each(["{", "null", "[]", JSON.stringify({ ...pending(9), base: {} }), JSON.stringify({ request: { ...pending(9).request, venueId: id(3) }, base })])("ignores what it can't use: %s", (text) => {
    sessionStorage.setItem(name(id(53)), text);
    expect(readPending(id(53), scope)).toBeNull();
  });
  it("is kept in memory when storage is unavailable", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("no", "SecurityError"); });
    keepPending(id(54), pending(9));
    expect(readPending(id(54), scope)).toEqual(pending(9));
    clearPending(id(54), pending(9));
    expect(readPending(id(54), scope)).toBeNull();
  });
});
