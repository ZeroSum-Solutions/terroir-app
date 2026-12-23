import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle as openBottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { canonicalServicePayload, previewServiceCommand } from "@/domains/custody/physical-command";
import { canonicalPhysicalRequest, physicalRequestSchema } from "@/domains/custody/physical-request";
import { physicalRecoveryKey } from "@/domains/custody/physical-recovery";
import { readServiceForm, saveServiceForm, serviceFormKey } from "@/domains/custody/service-form";
import { canonicalDisposalPayload, previewDisposalCommand } from "@/domains/custody/write-off";
import { ServiceClient } from "./service-client";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});

/** Two windows of one browser: they share the saved entries, and hear of each other's changes only when told. */
type Bottle = Omit<typeof openBottle, "status"> & { status: "sealed" | "open" | "closed" };
const sealed: Bottle = { ...openBottle, status: "sealed", remainingMl: 750, stateVersion: 1 };
const spare: Bottle = { ...sealed, bottleId: id(7) }, empty: Bottle = { ...openBottle, bottleId: id(8), remainingMl: 0 };
let stock: Bottle[], posts: number, onPost: () => void, release: Promise<void> | null, roots: Root[];

async function server(url: string, init?: RequestInit): Promise<Response> {
  if (init?.method === "POST") {
    posts++; const request = physicalRequestSchema.parse(JSON.parse(String(init.body)));
    if (request.action !== "service" && request.action !== "write_off") throw new Error("fixture");
    const before = stock.find(row => row.bottleId === request.command.bottleId)!;
    const sent = request.action === "service" ? { kind: "physical_service", canonicalPayload: canonicalServicePayload(request.command), postState: previewServiceCommand(request.command, before, scope) }
      : { kind: "bottle_disposal", canonicalPayload: canonicalDisposalPayload(request.command), postState: previewDisposalCommand(request.command, before, scope) };
    stock = stock.map(row => row === before ? sent.postState : row);
    onPost(); await release;
    return Response.json({ actorUserId: id(90), scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request),
      receipt: { version: 1, ...sent, ...scope, operationKey: request.operationKey, eventId: id(21), replayed: false } });
  }
  if (!url.startsWith("/api/pilot/stock")) return url.startsWith("/api/pilot/workspaces") ? Response.json({ contexts: [] }) : new Response("{}", { status: 503 });
  const named = new URL(url, "http://localhost").searchParams.getAll("bottleId");
  return Response.json({ actorUserId: id(90), scope, context: { businessName: "Business A", venueName: "Venue A" }, lots: [],
    bottles: stock.filter(row => row.status !== "closed" || named.includes(row.bottleId)).map(row => ({ bottle: row, custodyLocationId: id(15), locationLabel: "Bin A5",
      identity: { wineId: row.wineId, packageId: id(16), producerName: "Producer", wineName: "Rosé", vintageKind: "year", vintageYear: 2021, volumeMl: 750 } })) });
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); stock = [sealed, spare, empty]; posts = 0; onPost = () => {}; release = null; roots = [];
  vi.stubGlobal("fetch", vi.fn(server));
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
});
afterEach(async () => { for (const root of roots) await act(async () => root.unmount()); document.body.innerHTML = ""; localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function open() {
  const page = document.createElement("div"); document.body.append(page); const root = createRoot(page); roots.push(root);
  await act(async () => root.render(<ServiceClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />));
  return page;
}
const card = (page: HTMLElement, { bottleId }: Bottle) => page.querySelector<HTMLElement>(`li[data-bottle-id="${bottleId}"]`)!;
const find = (within: HTMLElement, text: string) => [...within.querySelectorAll("button")].find(item => item.textContent?.trim() === text);
const press = (within: HTMLElement, text: string) => act(async () => { const found = find(within, text); if (!found) throw new Error(`Missing button ${text}`); found.click(); });
const reason = (page: HTMLElement) => act(async () => { const field = page.querySelector<HTMLSelectElement>("form select")!; field.value = "broken"; field.dispatchEvent(new Event("change", { bubbles: true })); });
const tell = () => { for (const key of Object.keys(localStorage)) window.dispatchEvent(new StorageEvent("storage", { key })); };
const tellWindows = () => act(async () => tell());
const lastEntry = (page: HTMLElement) => page.querySelector('[aria-label="Last entry"]')?.textContent;
const saved = () => readServiceForm(localStorage, id(90), scope)!;

describe("a choice another window overtakes", () => {
  it("asks for a fresh choice once another entry is recorded, and never calls that entry not recorded", async () => {
    saveServiceForm(localStorage, { version: 1, actorUserId: id(90), scope, selectedId: empty.bottleId, forms: { [empty.bottleId]: { bottle: empty, action: "close", amount: "", reason: "", sameBottlePresent: false, preservationMethod: "none" } } });
    const a = await open(), b = await open();
    let answer!: () => void; release = new Promise(resolve => { answer = resolve; });
    await act(async () => { card(a, empty).querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await vi.waitFor(() => expect(posts).toBe(1));
    await press(card(b, sealed), "Sold whole"); expect(find(b, "Record as sold whole")).toBeDefined();
    await act(async () => answer()); release = null; await tellWindows();
    await vi.waitFor(() => expect(lastEntry(b)).toContain("closed. Recorded."));
    expect(find(b, "Record as sold whole")).toBeUndefined(); expect(posts).toBe(1);
    expect(b.textContent).toContain("Another entry was recorded after you chose this, so the choice was cleared. It wasn’t sent. Choose again.");
    await press(card(b, sealed), "Sold whole"); expect(saved().forms).toEqual({});
    await press(b, "Record as sold whole"); await vi.waitFor(() => expect(lastEntry(b)).toContain("sold whole. Recorded."));
    await tellWindows(); for (const page of [a, b]) expect(page.textContent).not.toMatch(/not recorded/i);
  });
  it("won't send over an entry recorded elsewhere that this page hasn't drawn yet", async () => {
    const a = await open(), b = await open();
    await press(card(b, sealed), "Sold whole"); await tellWindows(); await press(card(b, sealed), "Cancel"); await press(card(b, sealed), "Sold whole");
    // The journal of another window's entry: recorded, then told to this window in the same moment as the tap here.
    const form = localStorage.getItem(serviceFormKey(id(90), scope))!; await press(card(a, spare), "Sold whole"); await press(a, "Record as sold whole");
    await vi.waitFor(() => expect(lastEntry(a)).toContain("Recorded.")); localStorage.setItem(serviceFormKey(id(90), scope), form);
    const journal = localStorage.getItem(physicalRecoveryKey(id(90), scope, "service"));
    await act(async () => { tell(); find(b, "Record as sold whole")!.click(); });
    expect(posts).toBe(1); expect(localStorage.getItem(physicalRecoveryKey(id(90), scope, "service"))).toBe(journal);
    expect(find(b, "Record as sold whole")).toBeUndefined(); expect(b.textContent).toContain("It wasn’t sent. Choose again.");
  });
  it("says nothing about unsent when its own entry went out as another window changed the saved entries", async () => {
    const page = await open(); await press(card(page, sealed), "Write off"); await reason(page);
    onPost = () => { saveServiceForm(localStorage, { ...saved(), selectedId: spare.bottleId }); tell(); };
    await press(page, "Write off this bottle"); await vi.waitFor(() => expect(lastEntry(page)).toContain("written off: broken. Recorded."));
    expect(posts).toBe(1); expect(page.textContent).not.toContain("wasn’t sent"); expect(find(page, "Write off this bottle")).toBeUndefined();
  });
  it("drops its choice quietly when another window wrote the same bottle off, and never asks again for the finished bottle", async () => {
    const a = await open(), b = await open();
    await press(card(a, sealed), "Write off"); await reason(a); await tellWindows();
    await press(card(b, sealed), "Write off"); await reason(b); await press(b, "Write off this bottle");
    await vi.waitFor(() => expect(lastEntry(b)).toContain("Recorded.")); await tellWindows();
    expect(lastEntry(a)).toContain("written off: broken"); expect(a.textContent).not.toContain("wasn’t sent"); expect(find(a, "Write off this bottle")).toBeUndefined();
    await press(card(b, spare), "History"); await tellWindows();
    expect(a.textContent).not.toContain("wasn’t sent");
    saveServiceForm(localStorage, { ...saved(), selectedId: sealed.bottleId }); await tellWindows();
    expect(find(a, "Write off this bottle")).toBeUndefined(); expect(posts).toBe(1);
  });
});

const openDraft = { bottle: sealed, action: "open", amount: "", reason: "", sameBottlePresent: false, preservationMethod: "none" } as const;
describe("loading the other window's entries", () => {
  it("clears an open confirmation, since the entries it was chosen beside are gone", async () => {
    saveServiceForm(localStorage, { version: 1, actorUserId: id(90), scope, selectedId: sealed.bottleId, forms: { [sealed.bottleId]: openDraft } });
    const page = await open(); await press(card(page, sealed), "Sold whole"); expect(find(page, "Record as sold whole")).toBeDefined();
    saveServiceForm(localStorage, { ...saved(), selectedId: sealed.bottleId, forms: {} }); await tellWindows();
    await press(page, "Load the other window’s entries");
    expect(find(page, "Record as sold whole")).toBeUndefined(); expect(posts).toBe(0);
  });
  it("drops the unsent note once a later entry is sent", async () => {
    saveServiceForm(localStorage, { version: 1, actorUserId: id(90), scope, selectedId: empty.bottleId, forms: { [empty.bottleId]: { bottle: empty, action: "close", amount: "", reason: "", sameBottlePresent: false, preservationMethod: "none" } } });
    const page = await open(); await press(card(page, sealed), "Sold whole");
    saveServiceForm(localStorage, { ...saved(), selectedId: empty.bottleId }); await tellWindows();
    expect(page.textContent).toContain("It wasn’t sent");
    await act(async () => { card(page, empty).querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await vi.waitFor(() => expect(lastEntry(page)).toContain("closed. Recorded."));
    expect(page.textContent).not.toContain("wasn’t sent");
  });
  it("drops the unsent note once a later entry is sent from another window", async () => {
    saveServiceForm(localStorage, { version: 1, actorUserId: id(90), scope, selectedId: empty.bottleId, forms: { [empty.bottleId]: { bottle: empty, action: "close", amount: "", reason: "", sameBottlePresent: false, preservationMethod: "none" } } });
    const a = await open(), b = await open(); await press(card(b, sealed), "Sold whole");
    saveServiceForm(localStorage, { ...saved(), selectedId: empty.bottleId }); await tellWindows();
    expect(b.textContent).toContain("It wasn’t sent");
    await act(async () => { card(a, empty).querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await vi.waitFor(() => expect(lastEntry(a)).toContain("closed. Recorded."));
    await tellWindows(); await vi.waitFor(() => expect(lastEntry(b)).toContain("closed. Recorded."));
    expect(b.textContent).not.toContain("wasn’t sent");
  });
  it("says the saved entries were loaded after loading the other window's entries", async () => {
    saveServiceForm(localStorage, { version: 1, actorUserId: id(90), scope, selectedId: sealed.bottleId, forms: { [sealed.bottleId]: openDraft } });
    const page = await open();
    saveServiceForm(localStorage, { ...saved(), selectedId: sealed.bottleId, forms: {} }); await tellWindows();
    await press(page, "Load the other window’s entries");
    expect(page.textContent).toContain("Loaded the entries saved on this device.");
  });
  it("says the choice was cleared by loading, not by another window, when a confirmation was open", async () => {
    saveServiceForm(localStorage, { version: 1, actorUserId: id(90), scope, selectedId: sealed.bottleId, forms: { [sealed.bottleId]: openDraft } });
    const page = await open(); await press(card(page, sealed), "Sold whole");
    saveServiceForm(localStorage, { ...saved(), selectedId: sealed.bottleId, forms: {} }); await tellWindows();
    await press(page, "Load the other window’s entries");
    expect(page.textContent).toContain("loaded here"); expect(page.textContent).not.toContain("another window, so");
  });
});
