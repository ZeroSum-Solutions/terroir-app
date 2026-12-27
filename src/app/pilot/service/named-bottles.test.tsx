import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, secondBottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { canonicalServicePayload, createServiceCommand, previewServiceCommand, type ServiceCommandInput } from "@/domains/custody/physical-command";
import { physicalRecoveryKey } from "@/domains/custody/physical-recovery";
import { canonicalPhysicalRequest, physicalRequestSchema, type PhysicalRequest } from "@/domains/custody/physical-request";
import { saveServiceForm } from "@/domains/custody/service-form";
import { FINISHED_BOTTLES_MAX, STOCK_TOO_LARGE_MESSAGE, type LocatedBottle, type StockWorkspace } from "@/domains/custody/stock-read";
import { serviceNamedBottles } from "./named-bottles";
import { loadStock, loadStockNaming } from "./physical-client-api";
import { ServiceClient } from "./service-client";

const located = (physical: LocatedBottle["bottle"]): LocatedBottle => ({ bottle: physical, custodyLocationId: id(15), locationLabel: "Bin A5",
  identity: { wineId: physical.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine", vintageKind: "year", vintageYear: 2021, volumeMl: physical.capturedCapacityMl } });
const stock = (bottles: LocatedBottle[]): StockWorkspace => ({ actorUserId: id(90), scope, context: { businessName: "Business A", venueName: "Venue A" }, lots: [], bottles });
const selection = { businessId: scope.tenantId, venueId: scope.venueId };
const empty = { ...bottle, status: "open" as const, remainingMl: 0 };
const finished = { ...empty, status: "closed" as const, stateVersion: empty.stateVersion + 1 };
const asksFor = (url: string) => new URL(url, "http://localhost").searchParams.getAll("bottleId");
/** The stock route: live bottles, plus the finished ones asked for. */
const reply = (url: string, bottles: LocatedBottle[]) => Response.json(stock(bottles.filter(row => row.bottle.status !== "closed" || asksFor(url).includes(row.bottle.bottleId))));

let root: Root, container: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const mount = () => act(async () => root.render(<ServiceClient initialScope={selection} />));
const remount = async () => { await act(async () => root.unmount()); root = createRoot(container); await mount(); };
const button = (text: string) => { const found = [...container.querySelectorAll("button")].find(item => item.textContent?.trim() === text); if (!found) throw new Error(`Missing button ${text}`); return found; };
const chosen = (selectedId: string | null, forms = {}) => saveServiceForm(localStorage, { version: 1, actorUserId: id(90), scope, selectedId, forms });

function confirmed(request: PhysicalRequest, before: LocatedBottle["bottle"]) {
  if (request.action !== "service") throw new Error("fixture");
  return { version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey, canonicalPayload: canonicalServicePayload(request.command),
    eventId: id(22), replayed: false, postState: previewServiceCommand(request.command, before, scope) };
}
/** Leaves the device as it is after `command` was sent and confirmed. */
function sent(input: ServiceCommandInput, before: LocatedBottle["bottle"]) {
  const command = createServiceCommand(before, scope, input);
  const request: PhysicalRequest = { version: 1, actorUserId: id(90), scope, operationKey: input.operationKey, action: "service", command };
  localStorage.setItem(physicalRecoveryKey(id(90), scope, "service"), JSON.stringify({ version: 1, request, canonicalRequest: canonicalPhysicalRequest(request), status: "confirmed", receipt: confirmed(request, before) }));
}

describe("which bottles Service still refers to", () => {
  it("names the last entry's bottle, the chosen bottle and the kept entries, each once", () => {
    sent({ operationKey: id(70), kind: "close" }, empty);
    chosen(secondBottle.bottleId, { [bottle.bottleId]: { bottle, action: "pour", amount: "75", reason: "", sameBottlePresent: false, preservationMethod: "none" } });
    expect(serviceNamedBottles(stock([]))).toEqual([bottle.bottleId, secondBottle.bottleId]);
  });
  it("names nothing on a fresh device, or from records it cannot read", () => {
    expect(serviceNamedBottles(stock([]))).toEqual([]);
    localStorage.setItem(physicalRecoveryKey(id(90), scope, "service"), "{");
    expect(serviceNamedBottles(stock([]))).toEqual([]);
  });
});

describe("reading stock with the finished bottles a device names", () => {
  const signal = () => new AbortController().signal;
  it("accepts a reply for the same venue when the selection arrived in upper case", async () => {
    const lower = { tenantId: "abcdef00-0000-4000-8000-00000000abcd", venueId: "abcdef00-0000-4000-8000-00000000dcba" };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...stock([]), scope: { ...scope, ...lower } })));
    const result = await loadStock({ businessId: lower.tenantId.toUpperCase(), venueId: lower.venueId.toUpperCase() }, signal());
    expect(result.kind).toBe("loaded");
  });
  it("accepts a too-large reply for the same venue when the selection arrived in upper case", async () => {
    const lower = { tenantId: "abcdef00-0000-4000-8000-00000000abcd", venueId: "abcdef00-0000-4000-8000-00000000dcba" };
    const refusal = { code: "stock_too_large", message: "Too many bottles to show.", actorUserId: id(90), scope: { ...scope, ...lower } };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(refusal, { status: 413 })));
    const same = await loadStock({ businessId: lower.tenantId.toUpperCase(), venueId: lower.venueId.toUpperCase() }, signal());
    expect(same.kind).toBe("too-large");
    const other = await loadStock({ businessId: lower.tenantId.toUpperCase(), venueId: id(77).toUpperCase() }, signal());
    expect(other.kind).toBe("unavailable");
  });
  it("asks a second time only for a named bottle the first reply left out, then once per read", async () => {
    const fetch = vi.fn(async (url: string) => reply(url, [located(finished), located(secondBottle)])); vi.stubGlobal("fetch", fetch);
    const asked = new Set<string>(), named = () => [bottle.bottleId, secondBottle.bottleId];
    const result = await loadStockNaming(selection, signal(), named, asked);
    expect(result.kind === "loaded" && result.data.bottles.map(row => row.bottle.status).sort()).toEqual(["closed", secondBottle.status].sort());
    expect(fetch.mock.calls.map(([url]) => asksFor(url))).toEqual([[], [bottle.bottleId]]);
    await loadStockNaming(selection, signal(), named, asked);
    expect(fetch).toHaveBeenCalledTimes(3);
    await loadStockNaming(selection, signal(), () => [], asked);
    expect(asked.size).toBe(0);
  });
  it("does not keep asking for a bottle that is gone, and never asks for more than one read takes", async () => {
    const fetch = vi.fn(async (url: string) => reply(url, [])); vi.stubGlobal("fetch", fetch);
    const asked = new Set<string>(), named = () => Array.from({ length: FINISHED_BOTTLES_MAX + 10 }, (_, n) => id(200 + n));
    await loadStockNaming(selection, signal(), named, asked); await loadStockNaming(selection, signal(), named, asked);
    expect(fetch.mock.calls.map(([url]) => asksFor(url).length)).toEqual([0, FINISHED_BOTTLES_MAX, FINISHED_BOTTLES_MAX]);
  });
  it("says when more finished bottles are named than one read takes", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => reply(url, [])));
    const ids = (count: number) => () => Array.from({ length: count }, (_, n) => id(200 + n));
    expect(await loadStockNaming(selection, signal(), ids(FINISHED_BOTTLES_MAX), new Set())).not.toHaveProperty("finishedUnread");
    expect(await loadStockNaming(selection, signal(), ids(FINISHED_BOTTLES_MAX + 1), new Set())).toMatchObject({ kind: "loaded", finishedUnread: "too-many" });
  });
  it("keeps the live stock when only the finished bottles fail, and asks for them again next time", async () => {
    let down = true;
    const fetch = vi.fn(async (url: string) => down && asksFor(url).length ? new Response("{}", { status: 503 }) : reply(url, [located(finished), located(secondBottle)]));
    vi.stubGlobal("fetch", fetch);
    const asked = new Set<string>(), named = () => [bottle.bottleId];
    expect(await loadStockNaming(selection, signal(), named, asked)).toEqual({ kind: "loaded", data: stock([located(secondBottle)]), finishedUnread: "failed" });
    expect([...asked]).toEqual([]);
    down = false;
    expect(await loadStockNaming(selection, signal(), named, asked)).toEqual({ kind: "loaded", data: stock([located(finished), located(secondBottle)]) });
    expect([...asked]).toEqual([bottle.bottleId]);
  });
  it.each([[401, "signed-out"], [403, "denied"]])("does not keep stock when the second read answers %s", async (status, kind) => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => asksFor(url).length ? new Response("{}", { status }) : reply(url, [])));
    expect(await loadStockNaming(selection, signal(), () => [bottle.bottleId], new Set())).toMatchObject({ kind });
  });
  it("drops a finished bottle nothing names any more from the same answer", async () => {
    const fetch = vi.fn(async (url: string) => reply(url, [located(finished), located(secondBottle)])); vi.stubGlobal("fetch", fetch);
    expect(await loadStockNaming(selection, signal(), () => [], new Set([bottle.bottleId]))).toEqual({ kind: "loaded", data: stock([located(secondBottle)]) });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("tells stock past the cap apart from a failed read, and refuses that answer for another venue", async () => {
    const refusal = (venueId: string) => Response.json({ code: "stock_too_large", message: STOCK_TOO_LARGE_MESSAGE, actorUserId: id(90), scope: { ...scope, venueId } }, { status: 413 });
    vi.stubGlobal("fetch", vi.fn(async () => refusal(scope.venueId)));
    expect(await loadStock(selection)).toEqual({ kind: "too-large", actorUserId: id(90), scope, message: STOCK_TOO_LARGE_MESSAGE });
    vi.stubGlobal("fetch", vi.fn(async () => refusal(id(99))));
    expect(await loadStock(selection)).toEqual({ kind: "unavailable" });
  });
});

describe("a finished bottle after a reload", () => {
  it("shows live stock and says the finished bottles are missing when only their read fails", async () => {
    sent({ operationKey: id(70), kind: "close" }, empty);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => asksFor(url).length ? new Response("{}", { status: 503 }) : reply(url, [located(finished), located(secondBottle)])));
    await mount();
    expect(container.querySelector(`li[data-bottle-id="${secondBottle.bottleId}"]`)).not.toBeNull();
    expect(container.textContent).toContain("finished bottles in your last or saved entries couldn’t be looked up");
  });
  it("brings the finished bottle, its last entry and the kept entry back once the read works, with nothing lost meanwhile", async () => {
    let down = true;
    const entry = { bottle: empty, action: "pour" as const, amount: "75", reason: "", sameBottlePresent: false, preservationMethod: "none" as const };
    sent({ operationKey: id(70), kind: "close" }, empty); chosen(bottle.bottleId, { [bottle.bottleId]: entry });
    const saved = JSON.stringify({ ...localStorage });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => down && asksFor(url).length ? new Response("{}", { status: 503 }) : reply(url, [located(finished), located(secondBottle)])));
    await mount();
    expect(container.querySelector('[aria-label="Finished bottle"]')).toBeNull();
    const kept = container.querySelector('[aria-label="Entries kept on this device"]')!.textContent;
    expect(kept).toContain("Pour, 75 ml"); expect(kept).toContain("not listed right now"); expect(kept).not.toContain("no longer");
    expect(JSON.stringify({ ...localStorage })).toBe(saved);
    down = false;
    await act(async () => button("Refresh stock").click());
    await vi.waitFor(() => expect(container.querySelector('[aria-label="Finished bottle"]')).not.toBeNull());
    expect(container.textContent).not.toContain("couldn’t be looked up");
    expect(container.querySelector('[aria-label="Last entry"]')!.textContent).toContain("Wine");
    expect(JSON.stringify({ ...localStorage })).toBe(saved);
  });
  it("shows the new account's stock, not the old one's, when its second read fails", async () => {
    let account = id(90);
    const other = physicalRecoveryKey(id(91), scope, "service");
    sent({ operationKey: id(70), kind: "close" }, empty);
    localStorage.setItem(other, localStorage.getItem(physicalRecoveryKey(id(90), scope, "service"))!.replaceAll(id(90), id(91)));
    localStorage.removeItem(physicalRecoveryKey(id(90), scope, "service"));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => asksFor(url).length ? new Response("{}", { status: 503 })
      : Response.json({ ...stock([located(account === id(90) ? bottle : secondBottle)]), actorUserId: account })));
    await mount();
    expect(container.querySelector(`li[data-bottle-id="${bottle.bottleId}"]`)).not.toBeNull();
    account = id(91);
    await act(async () => button("Refresh stock").click());
    await vi.waitFor(() => expect(container.querySelector(`li[data-bottle-id="${secondBottle.bottleId}"]`)).not.toBeNull());
    expect(container.textContent).toContain("couldn’t be looked up");
    expect(container.querySelector(`li[data-bottle-id="${bottle.bottleId}"]`)).toBeNull();
  });
  it("still shows the bottle just closed, and its last entry by wine", async () => {
    let current: LocatedBottle["bottle"] = empty;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return url.startsWith("/api/pilot/stock") ? reply(url, [located(current), located(secondBottle)]) : new Response("{}", { status: 503 });
      const request = physicalRequestSchema.parse(JSON.parse(String(init.body)));
      const receipt = confirmed(request, current); current = receipt.postState;
      return Response.json({ actorUserId: id(90), scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request), receipt });
    }));
    await mount();
    await act(async () => container.querySelector<HTMLButtonElement>(`[data-bottle-id="${bottle.bottleId}"] [data-bottle-action="close"]`)!.click());
    await act(async () => container.querySelector<HTMLButtonElement>(`li[data-bottle-id="${bottle.bottleId}"] form button[type="submit"]`)!.click());
    await vi.waitFor(() => expect(current.status).toBe("closed"));
    await vi.waitFor(() => expect(container.querySelector('[aria-label="Finished bottle"]')).not.toBeNull());
    await remount();
    expect(container.querySelector('[aria-label="Finished bottle"]')!.textContent).toContain(bottle.bottleId.slice(-6));
    expect(container.querySelector('[aria-label="Last entry"]')!.textContent).toContain("Wine");
  });
  it("still offers to undo the pour that emptied a bottle", async () => {
    const before = { ...bottle, status: "open" as const, remainingMl: 125 };
    sent({ operationKey: id(71), kind: "pour", amountMl: 125 }, before); chosen(bottle.bottleId);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => reply(url, [located({ ...before, remainingMl: 0, stateVersion: before.stateVersion + 1 })])));
    await mount(); await remount();
    expect(button("Undo last").disabled).toBe(false);
  });
});

describe("stock past the cap on the screen", () => {
  const tooLarge = () => Response.json({ code: "stock_too_large", message: STOCK_TOO_LARGE_MESSAGE, actorUserId: id(90), scope }, { status: 413 });
  const page = { mode: "paged", actorUserId: id(90), scope, context: { businessName: "Business A", venueName: "Venue A" }, fingerprint: "f", staleFingerprint: false, items: [], nextCursor: null, totalSummaryRows: 0, asOf: "2026-12-01T12:00:00.000Z" };
  it("says so and opens the paged stock browser, with nothing there to select", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("mode=paged") ? Response.json(page) : tooLarge()));
    await mount();
    expect(container.textContent).toContain(STOCK_TOO_LARGE_MESSAGE); expect(container.textContent).not.toContain("couldn’t load");
    expect(container.querySelector('[aria-label="Cellar stock browser"]')).not.toBeNull();
    expect(container.textContent).not.toContain("before selecting one");
  });
  it("keeps the last stock and unsent entries when a refresh passes the cap", async () => {
    let large = false;
    chosen(bottle.bottleId, { [bottle.bottleId]: { bottle, action: "pour", amount: "75", reason: "", sameBottlePresent: false, preservationMethod: "none" } });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("mode=paged") ? Response.json(page) : large ? tooLarge() : reply(url, [located(bottle)])));
    await mount(); large = true;
    await act(async () => button("Refresh stock").click());
    await vi.waitFor(() => expect(container.textContent).toContain("more stock records than this screen can load at once"));
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("75");
    expect(button("Record pour").disabled).toBe(true);
    expect(container.querySelector('[aria-label="Cellar stock browser"]')).toBeNull();
    await act(async () => button("Browse stock page by page").click());
    expect(container.querySelector('[aria-label="Cellar stock browser"]')).not.toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("75");
    await act(async () => button("Close stock pages").click());
    expect(container.querySelector('[aria-label="Cellar stock browser"]')).toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("75");
  });
  it.each([["the same account", id(90), true], ["another account", id(91), false]])("ends the access check on returning to the tab, for %s", async (_who, actorUserId, kept) => {
    let large = false;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("mode=paged") ? new Response("{}", { status: 503 }) : !large ? reply(url, [located(bottle)])
      : Response.json({ code: "stock_too_large", message: STOCK_TOO_LARGE_MESSAGE, actorUserId, scope }, { status: 413 })));
    await mount(); large = true;
    await act(async () => { window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })); });
    await vi.waitFor(() => expect(container.textContent).toContain("more stock records than this screen can load at once"));
    const card = container.querySelector(`li[data-bottle-id="${bottle.bottleId}"]`);
    expect(card !== null).toBe(kept);
    if (card) expect(card.closest("[hidden]")).toBeNull();
    expect(container.textContent).not.toContain("Check access again");
  });
});
