import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, secondBottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { canonicalServicePayload, previewServiceCommand } from "@/domains/custody/physical-command";
import { canonicalPhysicalRequest, physicalRequestSchema } from "@/domains/custody/physical-request";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { saveServiceForm, serviceFormKey } from "@/domains/custody/service-form";
import { physicalRecoveryKey } from "@/domains/custody/physical-recovery";
import { emptyVenuePlaceDraft, venuePlaceRecoveryKey, venuePlaceSha256 } from "@/domains/custody/venue-place-recovery";
import { canonicalVenuePlaceRequest, venuePlaceRequestSchema } from "@/domains/custody/venue-place-contract";
import { historyFixture } from "@/domains/custody/bottle-history.test-helper";
import { ServiceActionForm } from "./service-bottle-card";
import { ServiceClient } from "./service-client";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency,
      animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});
const roots: Root[] = [];
const workspace: StockWorkspace = { actorUserId: id(90), scope,
  context: { businessName: "Business A", venueName: "Venue A" }, lots: [],
  bottles: [bottle, secondBottle].map((physical) => ({ bottle: physical, custodyLocationId: id(15), locationLabel: "Bin A5",
    identity: { wineId: physical.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine",
      vintageKind: "year", vintageYear: 2021, volumeMl: physical.capturedCapacityMl } })) };
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function mount() { const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root); await act(async () => root.render(<ServiceClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />)); return { container, root }; }
function labelled(container: ParentNode, start: string, end = "") { const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => { const label = item.getAttribute("aria-label") ?? ""; return label.startsWith(start) && label.endsWith(end); }); if (!found) throw new Error(`Missing button labelled ${start}…${end}`); return found; }
function button(container: ParentNode, text: string) { const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === text); if (!found) throw new Error(`Missing button ${text}`); return found; }
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function type(element: HTMLInputElement, value: string) { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value); element.dispatchEvent(new Event("input", { bubbles: true })); }); }
function serviceSearch(container: ParentNode) { return container.querySelector<HTMLInputElement>('[aria-label="Bottles"] input[type="search"]')!; }
function quick(container: ParentNode, kind: string, bottleId = bottle.bottleId) { const found = container.querySelector<HTMLButtonElement>(`[data-bottle-id="${bottleId}"] [data-bottle-action="${kind}"]`); if (!found) throw new Error(`Missing ${kind} for ${bottleId}`); return found; }
const card = (container: ParentNode, bottleId = bottle.bottleId) => container.querySelector<HTMLLIElement>(`li[data-bottle-id="${bottleId}"]`)!;
async function selectPour(container: HTMLElement) { await click(quick(container, "pour")); await type(container.querySelector('input[inputmode="numeric"]')!, "125"); }
/** Browsers tell every other window about each stored change; jsdom has one window, and one that is up to date ignores it. */
const tellWindows = () => act(async () => { for (const key of Object.keys(localStorage)) window.dispatchEvent(new StorageEvent("storage", { key })); });
describe("real-data service workflow", () => {
  it("offers historical bottle discovery after a fresh session without selecting service stock", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...workspace, bottles: [] })));
    const { container } = await mount();
    expect(container.querySelector('[aria-pressed="true"]')).toBeNull();
    expect(button(container, "Past bottles and their history")).toBeDefined();
    expect(localStorage.length).toBe(0);
  });
  it("browses a historical bottle without changing the selected service bottle or its retained draft", async () => {
    const historicalId = id(80);
    const transport = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.startsWith("/api/pilot/physical/history/bottles")) return Response.json({ version: 1, actorUserId: workspace.actorUserId, scope, after: null, nextAfter: null,
        bottles: [{ bottleId: historicalId, lotId: id(14), custodyLocationId: id(15), status: "closed", retired: true, identity: workspace.bottles[0].identity }],
        observation: { startedAt: "2026-10-16T12:00:00.000Z", completedAt: "2026-10-16T12:00:01.000Z", consistency: "multiquery" } });
      if (url.startsWith("/api/pilot/physical/history")) return Response.json(historyFixture({ bottle: { ...bottle, bottleId: historicalId, status: "closed", remainingMl: 0 }, events: [], retired: true }));
      return Response.json(workspace);
    });
    vi.stubGlobal("fetch", transport); const { container } = await mount(); await selectPour(container);
    const before = Object.fromEntries(Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!).map(key => [key, localStorage.getItem(key)]));
    const form = container.querySelector("form");
    await click(button(container, "Past bottles and their history"));
    await click(labelled(container, "Show history:", `bottle ${historicalId.slice(-6)}`));
    expect(container.querySelector("form")).toBe(form);
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("125");
    expect(card(container).querySelector("form")).toBe(form);
    expect(Object.fromEntries(Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!).map(key => [key, localStorage.getItem(key)]))).toEqual(before);
    const historical = container.querySelector('[aria-label="Past bottles"]')!;
    expect(historical.textContent).toContain(historicalId.slice(-6)); expect(historical.querySelector('input[type="checkbox"]')).toBeNull();
    expect(transport.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });
  it("attaches the single reviewed action to its pressed bottle card and keeps its draft visible through search", async () => {
    const transport = vi.fn().mockResolvedValue(Response.json(workspace)); vi.stubGlobal("fetch", transport);
    const { container } = await mount();
    const searchStatus=container.querySelector('[aria-label="Bottle search results"]')!;expect(searchStatus.textContent).toBe("");
    expect(container.querySelectorAll("form")).toHaveLength(0);
    expect(quick(container, "pour").getAttribute("aria-label")).toBe(`Pour: Wine, Bin A5, bottle ${bottle.bottleId.slice(-6)}`);
    await selectPour(container);
    const selected = card(container);
    expect(selected.className).toContain("selectedCard");
    const form = selected.querySelector("form")!;
    expect(form.querySelector('[aria-pressed="true"]')?.textContent).toBe("Pour");
    const amount = form.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    expect(selected.textContent).toContain(`bottle ${bottle.bottleId.slice(-6)}`); expect(selected.textContent).not.toContain(bottle.bottleId);
    await type(serviceSearch(container), "No matching wine");
    expect(container.contains(form)).toBe(true); expect(card(container).querySelector("form")).toBe(form);
    expect(selected.querySelector('input[inputmode="numeric"]')).toBe(amount); expect(amount.value).toBe("125");
    expect(container.querySelectorAll("form")).toHaveLength(1);
    expect(container.querySelector('[aria-label="Bottle search results"]')).toBe(searchStatus);
    expect(searchStatus.textContent).toContain("No bottles match this search. The chosen bottle stays visible with its unsent entry");
    expect(transport.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });
  it("does not claim a retained form for a merely selected search miss", async()=>{
    const transport=vi.fn().mockResolvedValue(Response.json(workspace));vi.stubGlobal("fetch",transport);
    const {container}=await mount();const status=container.querySelector('[aria-label="Bottle search results"]')!;
    await click(quick(container,"history"));
    await type(serviceSearch(container),"No matching wine");
    expect(container.querySelector('[aria-label="Bottle search results"]')).toBe(status);
    expect(status.textContent).toContain("chosen bottle stays visible, even though it doesn’t match the search");
    expect(status.textContent).not.toContain("unsent entry");expect(transport.mock.calls.some(([,init])=>init?.method==="POST")).toBe(false);
  });
  it("describes a saved closed selection as closed without inventing a search mismatch or form",async()=>{
    saveServiceForm(localStorage,{version:1,actorUserId:workspace.actorUserId,scope,selectedId:bottle.bottleId,forms:{}});
    const closed={...workspace,bottles:workspace.bottles.map(row=>row.bottle.bottleId===bottle.bottleId?{...row,bottle:{...row.bottle,status:"closed",remainingMl:0,stateVersion:row.bottle.stateVersion+1}}:row)};
    const transport=vi.fn().mockResolvedValue(Response.json(closed));vi.stubGlobal("fetch",transport);
    const {container}=await mount();const status=container.querySelector('[aria-label="Bottle search results"]')!;
    expect(status.textContent).toContain("chosen bottle is finished");expect(status.textContent).not.toContain("search");expect(status.textContent).not.toContain("unsent entry");
    await type(serviceSearch(container),"No matching wine");
    expect(container.querySelector('[aria-label="Bottle search results"]')).toBe(status);
    expect(status.textContent).toContain("No other bottles match this search");expect(status.textContent).toContain("chosen bottle is finished");
    expect(card(container).textContent).toContain(`Finished · bottle ${bottle.bottleId.slice(-6)}`);expect(transport.mock.calls.some(([,init])=>init?.method==="POST")).toBe(false);
  });
  it("does not claim browser retention when saving a current draft fails",async()=>{
    saveServiceForm(localStorage,{version:1,actorUserId:workspace.actorUserId,scope,selectedId:bottle.bottleId,forms:{[bottle.bottleId]:{bottle,action:"pour",amount:"125",reason:"",sameBottlePresent:false,preservationMethod:"none"}}});
    const transport=vi.fn().mockResolvedValue(Response.json(workspace));vi.stubGlobal("fetch",transport);
    const {container}=await mount();
    const original=window.localStorage;const setItem=vi.fn(()=>{throw new Error("unavailable");});
    vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:original.getItem.bind(original),setItem,removeItem:original.removeItem.bind(original),clear:original.clear.bind(original),key:original.key.bind(original),get length(){return original.length;}});
    await type(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!,"100");
    await type(serviceSearch(container),"No matching wine");
    const status=container.querySelector('[aria-label="Bottle search results"]')!;
    expect(status.textContent).toContain("with its unsent entry");expect(status.textContent).not.toMatch(/saved/i);
    expect(setItem).toHaveBeenCalled();
    expect(container.textContent).not.toContain("Saved on this device");
    expect(button(container,"Record pour").disabled).toBe(true);
    expect(transport.mock.calls.some(([,init])=>init?.method==="POST")).toBe(false);
  });
  it("keeps retained edits neutral and failed action validation in risk ink", async () => {
    const transport = vi.fn().mockResolvedValue(Response.json(workspace));
    vi.stubGlobal("fetch", transport);
    const { container } = await mount(); await selectPour(container);
    const notice = () => [...container.querySelectorAll('[role="status"]')].find(p => p.textContent?.startsWith("Saved on this device") || p.textContent?.startsWith("Check the entry"))!;
    expect(notice().className).toContain("text-ink-soft");
    await type(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, "0");
    await click(button(container, "Record pour"));
    expect(notice().textContent).toContain("Check the entry");
    expect(notice().className).toContain("text-risk-ink");
    // Announced from the page's own status, which stays where it was; the entry repeats it in plain text by its button.
    const form = card(container).querySelector("form")!;
    const said = () => [...form.querySelectorAll("p")].filter(p => p.textContent!.startsWith("Check the entry"));
    expect(form.contains(notice())).toBe(false);
    expect(said()).toHaveLength(1); expect(said()[0].closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    expect(said()[0].nextElementSibling!.contains(button(form, "Record pour"))).toBe(true);
    await type(form.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, "5"); expect(said()).toHaveLength(0);
    await type(form.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, "0"); await click(button(form, "Record pour")); expect(said()).toHaveLength(1);
    await click(quick(container, "history", secondBottle.bottleId)); expect(card(container, secondBottle.bottleId).textContent).not.toContain("Check the entry");
    await click(quick(container, "history")); expect(card(container).textContent).not.toContain("Check the entry");
    expect(transport.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });
  it("says in the entry itself that another tab changed the saved entries, when its own button is refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(workspace)));
    const { container } = await mount(); await selectPour(container);
    const key = serviceFormKey(id(90), scope), theirs = localStorage.getItem(key)!.replace('"125"', '"50"');
    localStorage.setItem(key, theirs);
    await click(button(container, "Record pour"));
    await vi.waitFor(() => expect(card(container).querySelector("form")!.textContent).toContain("Something changed in another tab"));
    expect(card(container).querySelector('[role="status"]')).toBeNull();
    // What is on screen may be the only copy, so nothing says it is kept.
    expect(container.textContent).not.toContain("are kept");
    // The other window's change arrives: only the recovery words count now, and the typed amount is still here.
    await tellWindows();
    expect(container.textContent).toContain("Load the other window’s entries, then check them");
    expect(container.textContent).not.toMatch(/Something changed in another tab|Reload the page/);
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("125");
    expect(localStorage.getItem(key)).toBe(theirs);
  });
  it("drops an earlier refusal once the entry is really sent, and doesn't bring it back when the server refuses", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => init?.method === "POST" ? Response.json({ code: "PHYSICAL_IDENTITY_MISMATCH" }, { status: 409 }) : Response.json(workspace)));
    const { container } = await mount(); await selectPour(container);
    const key = serviceFormKey(id(90), scope), mine = localStorage.getItem(key)!;
    localStorage.removeItem(key); await click(button(container, "Record pour"));
    await vi.waitFor(() => expect(card(container).textContent).toContain("Something changed in another tab"));
    localStorage.setItem(key, mine); await click(button(container, "Record pour"));
    await vi.waitFor(() => expect(container.textContent).toContain("Not recorded: this entry was refused"));
    expect(container.textContent).not.toContain("Something changed in another tab");
    await click(button(container, "Discard and reload stock"));
    await vi.waitFor(() => expect(container.textContent).not.toContain("this entry was refused"));
    expect(container.textContent).not.toContain("Something changed in another tab");
  });
  it("drops an earlier refusal when another window sends the entry and the server refuses it, and after its discard", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => init?.method === "POST" ? Response.json({ code: "PHYSICAL_IDENTITY_MISMATCH" }, { status: 409 }) : Response.json(workspace)));
    const one = (await mount()).container; await selectPour(one);
    const key = serviceFormKey(id(90), scope), mine = localStorage.getItem(key)!;
    localStorage.removeItem(key); await click(button(one, "Record pour"));
    await vi.waitFor(() => expect(card(one).textContent).toContain("Something changed in another tab"));
    localStorage.setItem(key, mine);
    const two = (await mount()).container; await click(button(two, "Record pour"));
    await vi.waitFor(() => expect(two.textContent).toContain("Not recorded: this entry was refused"));
    await tellWindows();
    expect(one.textContent).toContain("Not recorded: this entry was refused");
    expect(one.textContent).not.toContain("Something changed in another tab");
    expect(one.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("125");
    await click(button(two, "Discard and reload stock"));
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: physicalRecoveryKey(id(90), scope, "service") })); });
    expect(one.textContent).not.toMatch(/this entry was refused|Something changed in another tab/);
  });
  it.each([
    ["nothing newer to say", {}, true],
    ["the bottle changed since", { draft: { action: "pour", bottle: { ...bottle, stateVersion: bottle.stateVersion - 1 } } }, false],
    ["there is nothing left to undo", { draft: { action: "undo", bottle } }, false],
    ["stock is behind the last entry", { stockBehind: true }, false],
  ] as const)("shows a refusal in the entry only until its card says something newer: %s", async (_what, props, shown) => {
    const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root);
    const entry = { bottle, action: "pour", amount: "0", reason: "", sameBottlePresent: false, preservationMethod: "none" } as const;
    const draft = "draft" in props ? { ...entry, ...props.draft } : entry;
    await act(async () => root.render(<ServiceActionForm row={workspace.bottles[0]} refusal="Check the entry" recorded={false} awaiting={false} stockBehind={"stockBehind" in props} locked={false} busy={false} undoable={false} historyAhead={false} clearDisabled={false} onChange={vi.fn()} onSubmit={vi.fn()} onClear={vi.fn()} draft={draft} />));
    expect(container.textContent!.includes("Check the entry")).toBe(shown);
  });
  it("keeps a failure to set up received bottles out of the chosen bottle's entry, and leaves the focus alone", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...workspace, lots: [{ lotId: id(40), tenantId: scope.tenantId, venueId: scope.venueId, packageVolumeMl: bottle.capturedCapacityMl, custodyLocationId: id(15), locationLabel: "Bin A5", identity: workspace.bottles[0].identity, packageCount: 2, materializedCount: 0 }] })));
    const { container } = await mount(); await click(quick(container, "history"));
    // Another window changed the saved entries, and this one hasn't heard yet.
    localStorage.removeItem(serviceFormKey(id(90), scope));
    const search = serviceSearch(container); search.focus();
    await click(button(container, "Set up 2 bottles"));
    await vi.waitFor(() => expect([...container.querySelectorAll('[role="status"]')].some(p => p.textContent!.includes("Something changed in another tab"))).toBe(true));
    expect(card(container).textContent).not.toContain("Something changed in another tab");
    expect(document.activeElement).toBe(search);
  });
  it("shows recorded volume gauges and real location cues without inventing a wine style", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(workspace)));
    const { container } = await mount();
    const gauges = container.querySelectorAll('[role="meter"]');
    expect(gauges).toHaveLength(workspace.bottles.length);
    expect(gauges[0].getAttribute("aria-valuenow")).toBe(String(bottle.remainingMl));
    expect(gauges[0].getAttribute("aria-valuemax")).toBe(String(bottle.capturedCapacityMl));
    expect(container.textContent).toContain("Bin A5");
    expect(container.textContent).not.toMatch(/red wine|white wine|sparkling wine/i);
  });
  it("retains an exact bottle draft across navigation/reload and never silently rebases it", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(workspace)));
    const first = await mount(); await selectPour(first.container);
    const navigation = new Event("terroir:workspace-navigation", { cancelable: true }); window.dispatchEvent(navigation); expect(navigation.defaultPrevented).toBe(false);
    await act(async () => first.root.unmount()); roots.splice(roots.indexOf(first.root), 1);
    const updated = { ...workspace, bottles: workspace.bottles.map((row) => ({ ...row, bottle: { ...row.bottle, stateVersion: row.bottle.stateVersion + 1, remainingMl: row.bottle.remainingMl - 1 } })) };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(updated)));
    const second = await mount();
    expect((second.container.querySelector('input[inputmode="numeric"]') as HTMLInputElement).value).toBe("125");
    expect(second.container.textContent).toContain(`This bottle changed since you started this entry (it had ${bottle.remainingMl} ml, now ${bottle.remainingMl - 1} ml), so it can’t be recorded as it is.`);
    // The server refuses a stale version, so the screen never sends one, by button or by Enter.
    expect(button(second.container, "Record pour").disabled).toBe(true);
    await act(async () => second.container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    await click(button(second.container, "Cancel"));
    expect(second.container.textContent).not.toContain("This bottle changed since");
    await click(button(second.container, "Pour"));
    expect(button(second.container, "Record pour").disabled).toBe(false);
  });
  it("sends one retained identity on fast double submit and retries it after a lost acknowledgement", async () => {
    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(workspace);
      sent.push(String(init.body)); if (sent.length === 1) throw new Error("lost ack");
      const request = physicalRequestSchema.parse(JSON.parse(String(init.body)));
      if (request.action !== "service") throw new Error("fixture");
      return Response.json({ actorUserId: request.actorUserId, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request),
        receipt: { version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey,
          canonicalPayload: canonicalServicePayload(request.command), eventId: id(21), replayed: true, postState: previewServiceCommand(request.command, bottle, scope) } });
    }));
    const { container } = await mount(); await selectPour(container);
    const form = container.querySelector("form")!;
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(sent).toHaveLength(1); expect(container.textContent).toContain("couldn’t confirm this was recorded");
    // It may already be recorded, so nothing on the screen may say it isn't.
    await type(serviceSearch(container), "No matching wine");
    expect(container.querySelector('[aria-label="Bottle search results"]')!.textContent).toContain("The chosen bottle stays visible");
    expect(container.textContent).not.toContain("Not recorded yet"); expect(container.textContent).not.toContain("unsent entry");
    await click(button(container, "Check and send again"));
    expect(sent).toHaveLength(2); expect(sent[1]).toBe(sent[0]); expect(container.textContent).toContain("Recorded.");
  });
  it("shows a recorded pour as recorded, never as refused, and starts a new entry on the next choice", async () => {
    let stock = workspace; const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(stock);
      sent.push(String(init.body)); const request = physicalRequestSchema.parse(JSON.parse(String(init.body)));
      if (request.action !== "service") throw new Error("fixture");
      const before = stock.bottles.find(row => row.bottle.bottleId === bottle.bottleId)!.bottle, postState = previewServiceCommand(request.command, before, scope);
      stock = { ...stock, bottles: stock.bottles.map(row => row.bottle.bottleId === bottle.bottleId ? { ...row, bottle: postState } : row) };
      return Response.json({ actorUserId: request.actorUserId, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request),
        receipt: { version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey,
          canonicalPayload: canonicalServicePayload(request.command), eventId: id(21), replayed: false, postState } });
    }));
    const { container } = await mount(); await selectPour(container);
    expect(document.activeElement).toBe(container.querySelector('input[inputmode="numeric"]'));
    await click(button(container, "Record pour"));
    await vi.waitFor(() => expect(card(container).textContent).toContain("Your last entry for this bottle is recorded."));
    expect(container.textContent).not.toContain("This bottle changed since");
    expect(container.textContent).not.toContain("Not recorded yet"); expect(container.textContent).not.toContain("unsent entry");
    expect(card(container).querySelector('input[inputmode="numeric"]')).toBeNull();
    // A second submit of the finished entry sends nothing.
    await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(sent).toHaveLength(1);
    await click(button(container, "Pour"));
    const amount = container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    expect(amount.value).toBe(""); await type(amount, "50"); await click(button(container, "Record pour"));
    expect(sent).toHaveLength(2); expect(JSON.parse(sent[1]).command).toMatchObject({ amountMl: 50, expectedRemainingMl: bottle.remainingMl - 125 });
    // Moving to another bottle drops the finished entry, so it can never come back looking unsent.
    await vi.waitFor(() => expect(card(container).textContent).toContain("Your last entry for this bottle is recorded."));
    await click(quick(container, "history", secondBottle.bottleId));
    const saved = Object.keys(localStorage).map(key => JSON.parse(localStorage.getItem(key)!)).find(value => "forms" in value);
    expect(saved).toMatchObject({ selectedId: secondBottle.bottleId, forms: {} });
  });
  it("says an entry is recorded even when stock can't refresh, and takes nothing more until it does", async () => {
    let stock = workspace, moved = workspace, down = false; const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return down ? new Response("{}", { status: 503 }) : Response.json(stock);
      sent.push(String(init.body)); const request = physicalRequestSchema.parse(JSON.parse(String(init.body)));
      if (request.action !== "service") throw new Error("fixture");
      const postState = previewServiceCommand(request.command, bottle, scope); down = true;
      moved = { ...stock, bottles: stock.bottles.map(row => row.bottle.bottleId === bottle.bottleId ? { ...row, bottle: postState } : row) };
      return Response.json({ actorUserId: request.actorUserId, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request),
        receipt: { version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey,
          canonicalPayload: canonicalServicePayload(request.command), eventId: id(24), replayed: false, postState } });
    }));
    const { container } = await mount(); await selectPour(container); await click(button(container, "Record pour"));
    await vi.waitFor(() => expect(container.textContent).toContain("Stock couldn’t refresh"));
    expect(card(container).textContent).toContain("Your last entry for this bottle is recorded. Refresh stock to see the new level");
    expect(container.textContent).not.toContain("Not recorded yet"); expect(button(container, "Pour").disabled).toBe(true);
    const forms = () => Object.keys(localStorage).map(key => JSON.parse(localStorage.getItem(key)!)).find(value => "forms" in value).forms;
    // While stock is out of date nothing can be saved here, so no button offers to.
    expect(container.querySelector('form [type="submit"]')).toBeNull();
    expect(button(container, "Done").disabled).toBe(true); expect(quick(container, "pour", secondBottle.bottleId).disabled).toBe(true);
    expect(Object.keys(forms())).toEqual([bottle.bottleId]);
    // Stock loads, but from before the pour: the entry can be cleared and the bottle still takes nothing new.
    down = false; await click(button(container, "Refresh stock"));
    await vi.waitFor(() => expect(button(container, "Done").disabled).toBe(false));
    await click(button(container, "Done")); expect(forms()).toEqual({});
    expect(card(container).textContent).toContain("Refresh stock to see the new level");
    expect(button(container, "Pour").disabled).toBe(true); expect(sent).toHaveLength(1);
    stock = moved; await click(button(container, "Refresh stock"));
    await vi.waitFor(() => expect(button(container, "Pour").disabled).toBe(false));
    expect(card(container).textContent).toContain(`${bottle.remainingMl - 125} ml left`);
  });
  const answer = (request: ReturnType<typeof physicalRequestSchema.parse>, before = bottle) => {
    if (request.action !== "service") throw new Error("fixture");
    const postState = previewServiceCommand(request.command, before, scope);
    return { postState, response: () => Response.json({ actorUserId: request.actorUserId, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request),
      receipt: { version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey, canonicalPayload: canonicalServicePayload(request.command), eventId: id(25), replayed: false, postState } }) };
  };
  const withBottle = (next: typeof bottle): StockWorkspace => ({ ...workspace, bottles: workspace.bottles.map(row => row.bottle.bottleId === next.bottleId ? { ...row, bottle: next } : row) });
  it("never tells anyone to enter a pour again while its confirmation is missing, even once stock shows it", async () => {
    let stock = workspace;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(stock);
      stock = withBottle(answer(physicalRequestSchema.parse(JSON.parse(String(init.body)))).postState);
      throw new Error("lost ack");
    }));
    const { container } = await mount(); await selectPour(container); await click(button(container, "Record pour"));
    await click(button(container, "Refresh stock"));
    await vi.waitFor(() => expect(card(container).textContent).toContain(`${bottle.remainingMl - 125} ml left`));
    expect(card(container).textContent).toContain("It may already be recorded, so don’t enter it again");
    expect(container.textContent).not.toContain("This bottle changed since"); expect(container.textContent).not.toContain("enter it again only if");
    expect(button(container, "Cancel").disabled).toBe(true); expect(button(container, "Check and send again").disabled).toBe(false);
  });
  it("keeps a recorded pour recorded: bottles can't be set up until Done clears it", async () => {
    let stock: StockWorkspace = { ...workspace, lots: [{ lotId: id(40), tenantId: scope.tenantId, venueId: scope.venueId, packageVolumeMl: bottle.capturedCapacityMl, custodyLocationId: id(15), locationLabel: "Bin A5", identity: workspace.bottles[0].identity, packageCount: 2, materializedCount: 0 }] };
    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(stock);
      const request = physicalRequestSchema.parse(JSON.parse(String(init.body))); sent.push(request.action);
      if (request.action === "materialize") throw new Error("lost ack");
      const { postState, response } = answer(request); stock = { ...withBottle(postState), lots: stock.lots }; return response();
    }));
    const { container } = await mount(); await selectPour(container); await click(button(container, "Record pour"));
    await vi.waitFor(() => expect(card(container).textContent).toContain("Your last entry for this bottle is recorded."));
    expect(button(container, "Set up 2 bottles").disabled).toBe(true);
    expect(container.textContent).toContain("Finish or clear the bottle entry above first.");
    await click(button(container, "Done"));
    expect(container.textContent).not.toContain("Finish or clear the bottle entry above first.");
    await click(button(container, "Set up 2 bottles")); await vi.waitFor(() => expect(sent).toEqual(["service", "materialize"]));
    expect(container.textContent).not.toContain("Not recorded yet"); expect(container.textContent).not.toContain("This bottle changed since");
  });
  it("follows what another window on this device recorded and cleared, so a recorded pour is never called unsent", async () => {
    let stock = workspace;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(stock);
      const { postState, response } = answer(physicalRequestSchema.parse(JSON.parse(String(init.body)))); stock = withBottle(postState); return response();
    }));
    const one = (await mount()).container; await selectPour(one);
    const two = (await mount()).container; expect(two.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("125");
    await click(button(one, "Record pour")); await vi.waitFor(() => expect(card(one).textContent).toContain("Your last entry for this bottle is recorded."));
    await tellWindows(); expect(two.querySelector('[aria-label="Last entry"]')!.textContent).toContain("Recorded");
    await click(button(two, "Refresh stock")); await vi.waitFor(() => expect(card(two).textContent).toContain(`${bottle.remainingMl - 125} ml left`));
    expect(card(two).textContent).toContain("Your last entry for this bottle is recorded."); expect(two.textContent).not.toContain("This bottle changed since");
    await type(serviceSearch(two), "No matching wine"); expect(two.textContent).not.toContain("unsent entry");
    await click(button(one, "Done")); await tellWindows();
    // Cleared and replaced elsewhere: this window shows the new entry and can still save to it.
    await click(quick(one, "pour", secondBottle.bottleId)); await type(one.querySelector('input[inputmode="numeric"]')!, "50"); await tellWindows();
    expect(two.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("50");
    await type(two.querySelector('input[inputmode="numeric"]')!, "60"); expect(two.textContent).not.toContain("couldn’t save");
    expect(button(two, "Record pour").disabled).toBe(false);
  });
  it("reloads stock when another window records pours, and takes no entry until the new level shows", async () => {
    let stock = workspace, held: Promise<void> | null = null, release = () => {};
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") { const now = stock; await held; return Response.json(now); }
      const { postState, response } = answer(physicalRequestSchema.parse(JSON.parse(String(init.body))), stock.bottles[0].bottle); stock = withBottle(postState); return response();
    }));
    const one = (await mount()).container, two = (await mount()).container;
    const pour = (root: HTMLElement) => [...card(root).querySelectorAll("button")].find(item => item.textContent === "Pour")!;
    for (const left of [125, 250]) {
      if (left === 125) await selectPour(one); else { await click(pour(one)); await type(card(one).querySelector('input[inputmode="numeric"]')!, "125"); }
      await click(button(one, "Record pour"));
      await vi.waitFor(() => expect(card(one).textContent).toContain(`${bottle.remainingMl - left} ml left`)); await vi.waitFor(() => expect(button(one, "Done").disabled).toBe(false));
      await click(button(one, "Done"));
    }
    held = new Promise(resolve => { release = resolve; }); await tellWindows();
    expect(card(two).textContent).toContain(`${bottle.remainingMl} ml left`); expect(pour(two).disabled).toBe(true);
    await act(async () => release()); await vi.waitFor(() => expect(card(two).textContent).toContain(`${bottle.remainingMl - 250} ml left`));
    expect(pour(two).disabled).toBe(false);
    // A window that opens now but is answered with the level from before both pours takes no entry either.
    stock = workspace; const three = (await mount()).container;
    expect(card(three).textContent).toContain(`${bottle.remainingMl} ml left`); expect(pour(three).disabled).toBe(true);
  });
  it("keeps an entry being typed when another window changes it, and saves nothing over that window", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(workspace)));
    const amount = (root: HTMLElement) => root.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    const one = (await mount()).container; await selectPour(one);
    const two = (await mount()).container; await type(amount(two), "50"); const theirs = JSON.stringify(localStorage);
    await tellWindows();
    expect(amount(one).value).toBe("125"); expect(one.textContent).toContain("changed in another window"); expect(button(one, "Record pour").disabled).toBe(true);
    await type(amount(one), "1251"); expect(JSON.stringify(localStorage)).toBe(theirs);
    await click(button(one, "Load the other window’s entries")); expect(amount(one).value).toBe("50"); expect(one.textContent).not.toContain("changed in another window");
    await type(amount(one), "60"); expect(button(one, "Record pour").disabled).toBe(false);
  });
  it("opens an unfinished entry as it was left, whichever quick action is tapped, and switches one with nothing filled in", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(workspace)));
    const { container } = await mount(), kept = () => JSON.parse(localStorage.getItem(serviceFormKey(id(90), scope))!).forms[bottle.bottleId];
    await click(quick(container, "waste")); await type(container.querySelector('input[inputmode="numeric"]')!, "125");
    await click(quick(container, "pour", secondBottle.bottleId)); const before = kept(); expect(before).toMatchObject({ action: "waste", amount: "125" });
    await click(quick(container, "pour")); expect(kept()).toEqual(before); expect(container.textContent).toContain("Waste, 125 ml");
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("125");
    await click(quick(container, "waste", secondBottle.bottleId)); await click(quick(container, "pour"));
    await click(quick(container, "pour", secondBottle.bottleId));
    expect(JSON.parse(localStorage.getItem(serviceFormKey(id(90), scope))!).forms[secondBottle.bottleId].action).toBe("pour");
  });
  it("keeps the typed entry when the other window’s entries can’t be read, and still loads them once they can", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(workspace)));
    const amount = (root: HTMLElement) => root.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    const one = (await mount()).container; await selectPour(one);
    const two = (await mount()).container; await type(amount(two), "50"); await tellWindows();
    const broken = vi.spyOn(localStorage, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    await click(button(one, "Load the other window’s entries"));
    expect(amount(one).value).toBe("125"); expect(button(one, "Record pour").disabled).toBe(true); expect(one.textContent).toContain("couldn’t be read just now");
    broken.mockRestore(); await click(button(one, "Load the other window’s entries")); expect(amount(one).value).toBe("50");
  });
  it("drops its own “not recorded yet” note once another window has recorded and cleared the entry", async () => {
    let stock = workspace;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(stock);
      const { postState, response } = answer(physicalRequestSchema.parse(JSON.parse(String(init.body)))); stock = withBottle(postState); return response();
    }));
    const one = (await mount()).container; await selectPour(one); expect(one.textContent).toContain("Not recorded yet");
    const two = (await mount()).container; await click(button(two, "Record pour")); await vi.waitFor(() => expect(card(two).textContent).toContain("is recorded."));
    await tellWindows(); await click(button(two, "Done")); await tellWindows();
    expect(one.textContent).not.toContain("Not recorded yet"); expect(one.querySelector('input[inputmode="numeric"]')).toBeNull(); expect(one.textContent).not.toContain("changed in another window");
  });
  it("takes the answer another window already stored when both check the same unanswered pour", async () => {
    let stock = workspace; const waiting: Array<() => void> = []; let lost = false;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(stock);
      if (!lost) { lost = true; throw new Error("lost"); }
      const { postState, response } = answer(physicalRequestSchema.parse(JSON.parse(String(init.body)))); await new Promise<void>(resolve => waiting.push(resolve)); stock = withBottle(postState); return response();
    }));
    const one = (await mount()).container; await selectPour(one); await click(button(one, "Record pour")); await vi.waitFor(() => expect(one.textContent).toContain("Check and send again"));
    const two = (await mount()).container;
    await click(button(one, "Check and send again")); await click(button(two, "Check and send again")); await vi.waitFor(() => expect(waiting).toHaveLength(2));
    await act(async () => waiting[0]()); await vi.waitFor(() => expect(one.querySelector('[aria-label="Last entry"]')!.textContent).toContain("Recorded"));
    await tellWindows(); await act(async () => waiting[1]());
    await vi.waitFor(() => expect(two.querySelector('[aria-label="Last entry"]')!.textContent).toContain("Recorded")); expect(two.textContent).not.toContain("reload the page");
    await vi.waitFor(() => expect(button(two, "Done").disabled).toBe(false));
  });
  it("won't offer a saved Undo last once another entry has been recorded", async () => {
    let stock = workspace; const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(stock);
      const request = physicalRequestSchema.parse(JSON.parse(String(init.body))); sent.push(request.action);
      const before = stock.bottles.find(row => request.action === "service" && row.bottle.bottleId === request.command.bottleId)!.bottle, { postState, response } = answer(request, before);
      stock = { ...stock, bottles: stock.bottles.map(row => row.bottle.bottleId === postState.bottleId ? { ...row, bottle: postState } : row) }; return response();
    }));
    const { container } = await mount(); await selectPour(container); await click(button(container, "Record pour"));
    await vi.waitFor(() => expect(button(container, "Undo last").disabled).toBe(false)); await click(button(container, "Undo last"));
    await click(quick(container, "pour", secondBottle.bottleId)); await type(container.querySelector('input[inputmode="numeric"]')!, "50"); await click(button(container, "Record pour"));
    await vi.waitFor(() => expect(card(container, secondBottle.bottleId).textContent).toContain("Your last entry for this bottle is recorded."));
    await click(quick(container, "history"));
    expect(card(container).textContent).toContain("“Undo last” no longer applies to this bottle. Cancel, then look at its history."); expect(button(container, "Undo last pour or waste").disabled).toBe(true);
    await click(button(container, "Cancel")); expect(card(container).textContent).not.toContain("no longer applies"); expect(sent).toHaveLength(2);
  });
  it.each([["the same amount", 0, ""], ["less", 50, ` (it had ${bottle.remainingMl - 125} ml, now ${bottle.remainingMl - 175} ml)`]])("sends a kept Undo last to the bottle's history after a count that found %s", async (_found, less, change) => {
    let stock = workspace;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(stock);
      const { postState, response } = answer(physicalRequestSchema.parse(JSON.parse(String(init.body)))); stock = withBottle(postState); return response();
    }));
    const { container } = await mount(); await selectPour(container); await click(button(container, "Record pour"));
    await vi.waitFor(() => expect(button(container, "Undo last").disabled).toBe(false)); await click(button(container, "Undo last"));
    stock = withBottle({ ...bottle, remainingMl: bottle.remainingMl - 125 - less, stateVersion: bottle.stateVersion + 2 }); await click(button(container, "Refresh stock"));
    await vi.waitFor(() => expect(card(container).textContent).toContain("This bottle changed since"));
    expect(card(container).textContent).toContain(`This bottle changed since you chose “Undo last”${change}, so it can’t be recorded. Cancel, then look at this bottle’s history.`);
    expect(card(container).textContent).not.toMatch(/enter it again|undo it from/); expect(button(container, "Undo last pour or waste").disabled).toBe(true);
  });
  it("offers Undo last only while that pour is the bottle's latest change", async () => {
    let stock = workspace;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(stock);
      const { postState, response } = answer(physicalRequestSchema.parse(JSON.parse(String(init.body)))); stock = withBottle(postState); return response();
    }));
    const { container } = await mount(); await selectPour(container); await click(button(container, "Record pour"));
    await vi.waitFor(() => expect(button(container, "Undo last").disabled).toBe(false));
    // Someone else undoes it on another device.
    stock = withBottle({ ...bottle, stateVersion: bottle.stateVersion + 2 }); await click(button(container, "Refresh stock"));
    await vi.waitFor(() => expect(card(container).textContent).toContain(`${bottle.remainingMl} ml left`));
    expect(() => button(container, "Undo last")).toThrow(); expect(button(container, "Pour").disabled).toBe(false);
  });
  it("offers no button that can't act when an ordinary refresh fails, and gives them back with the entry kept", async () => {
    let down = false;
    vi.stubGlobal("fetch", vi.fn(async () => down ? new Response("{}", { status: 503 }) : Response.json(workspace)));
    const { container } = await mount(); await selectPour(container); down = true;
    await click(button(container, "Refresh stock"));
    await vi.waitFor(() => expect(container.textContent).toContain("Stock couldn’t refresh"));
    expect(button(container, "Cancel").disabled).toBe(true); expect(button(container, "Record pour").disabled).toBe(true);
    expect(quick(container, "history", secondBottle.bottleId).disabled).toBe(true);
    down = false; await click(button(container, "Refresh stock"));
    await vi.waitFor(() => expect(button(container, "Cancel").disabled).toBe(false));
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("125");
    await click(button(container, "Cancel")); expect(container.querySelector('input[inputmode="numeric"]')).toBeNull();
  });
  it("lists an entry whose bottle was finished by someone else, so it can be removed", async () => {
    const draft = { bottle, action: "pour" as const, amount: "75", reason: "", sameBottlePresent: false, preservationMethod: "none" as const };
    saveServiceForm(localStorage, { version: 1, actorUserId: workspace.actorUserId, scope, selectedId: secondBottle.bottleId, forms: { [bottle.bottleId]: draft } });
    const finished = { ...workspace, bottles: workspace.bottles.map(row => row.bottle.bottleId === bottle.bottleId ? { ...row, bottle: { ...bottle, status: "closed", remainingMl: 0 } } : row) };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(finished)));
    const { container } = await mount();
    const kept = () => container.querySelector('[aria-label="Entries kept on this device"]');
    expect(kept()!.textContent).toContain("nothing more can be recorded"); expect(kept()!.textContent).toContain("Pour, 75 ml · not recorded");
    await click(button(container, "Remove entry")); expect(kept()).toBeNull();
    expect(Object.keys(localStorage).map(key => JSON.parse(localStorage.getItem(key)!)).find(value => "forms" in value)).toMatchObject({ forms: {} });
  });
  it("lists a finished chosen bottle apart from the open ones", async () => {
    saveServiceForm(localStorage, { version: 1, actorUserId: workspace.actorUserId, scope, selectedId: bottle.bottleId, forms: {} });
    const closed = { ...workspace, bottles: [{ ...workspace.bottles[0], bottle: { ...bottle, status: "closed", remainingMl: 0 } }] };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(closed)));
    const { container } = await mount();
    expect(container.textContent).toContain("Open bottles (0)"); expect(container.querySelector('[aria-label="Open bottles"]')).toBeNull();
    expect(container.querySelector('[aria-label="Finished bottle"]')!.contains(card(container))).toBe(true);
  });
  it("holds Undo last while the bottle's history is newer than the stock shown", async () => {
    let stock = workspace; const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/pilot/physical/history")) return Response.json(historyFixture({ bottle: { ...bottle, remainingMl: 375, stateVersion: bottle.stateVersion + 2 } }));
      if (init?.method !== "POST") return Response.json(stock);
      const request = physicalRequestSchema.parse(JSON.parse(String(init.body))), { postState, response } = answer(request); sent.push(request.action); stock = withBottle(postState); return response();
    }));
    const { container } = await mount(); await selectPour(container); await click(button(container, "Record pour"));
    await vi.waitFor(() => expect(button(container, "Undo last").disabled).toBe(false)); await click(button(container, "Undo last"));
    await click(card(container).querySelector<HTMLInputElement>('form input[type="checkbox"]')!); expect(button(container, "Undo last pour or waste").disabled).toBe(false);
    expect(card(container).textContent).not.toContain("history is newer");
    // The bottle was counted on another device; its history is read before stock is.
    await click(button(container, "Bottle history")); await vi.waitFor(() => expect(card(container).textContent).toContain("Now: Open · 375 of 750 ml left"));
    expect(button(container, "Undo last").disabled).toBe(true); expect(button(container, "Undo last pour or waste").disabled).toBe(true);
    expect(card(container).textContent).toContain("This bottle’s history is newer than the stock shown. Refresh stock before you undo.");
    await act(async () => card(container).querySelector("form")!.requestSubmit()); expect(sent).toHaveLength(1);
    stock = withBottle({ ...bottle, remainingMl: 375, stateVersion: bottle.stateVersion + 2 }); await click(button(container, "Refresh stock"));
    await vi.waitFor(() => expect(card(container).textContent).toContain("375 ml left"));
    expect(card(container).textContent).not.toContain("history is newer"); expect(button(container, "Undo last pour or waste").disabled).toBe(true); expect(sent).toHaveLength(1);
  });
  it("says why Undo last waits right after a pour, when only the history is open", async () => {
    let stock = workspace;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/pilot/physical/history")) return Response.json(historyFixture({ bottle: { ...bottle, remainingMl: 375, stateVersion: bottle.stateVersion + 2 } }));
      if (init?.method !== "POST") return Response.json(stock);
      const { postState, response } = answer(physicalRequestSchema.parse(JSON.parse(String(init.body)))); stock = withBottle(postState); return response();
    }));
    const { container } = await mount(); await selectPour(container); await click(button(container, "Record pour"));
    await vi.waitFor(() => expect(button(container, "Undo last").disabled).toBe(false)); await click(button(container, "Bottle history"));
    await vi.waitFor(() => expect(button(container, "Undo last").disabled).toBe(true));
    expect(card(container).textContent).toContain("Refresh stock before you undo.");
  });
  describe("a newer history seen anywhere on the screen", () => {
    const starting = (container: ParentNode, text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.startsWith(text))!;
    /** One pour is recorded, then the bottle is counted on another device: only its history knows. */
    async function pouredThenCountedElsewhere() {
      let stock = workspace; const counted = { ...bottle, remainingMl: 200, stateVersion: bottle.stateVersion + 2 };
      vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
        if (url.startsWith("/api/pilot/physical/history/bottles")) return Response.json({ version: 1, actorUserId: workspace.actorUserId, scope, after: null, nextAfter: null,
          bottles: [{ bottleId: bottle.bottleId, lotId: bottle.lotId, custodyLocationId: id(15), status: "open", retired: false, identity: workspace.bottles[0].identity }],
          observation: { startedAt: "2026-10-16T12:00:00.000Z", completedAt: "2026-10-16T12:00:01.000Z", consistency: "multiquery" } });
        if (url.startsWith("/api/pilot/physical/history")) return Response.json(historyFixture({ bottle: url.includes(bottle.bottleId) ? counted : secondBottle, events: [] }));
        if (init?.method !== "POST") return Response.json(stock);
        const { postState, response } = answer(physicalRequestSchema.parse(JSON.parse(String(init.body)))); stock = withBottle(postState); return response();
      }));
      const { container } = await mount(); await selectPour(container); await click(button(container, "Record pour"));
      await vi.waitFor(() => expect(button(container, "Undo last").disabled).toBe(false)); return container;
    }
    async function held(container: ParentNode) {
      await vi.waitFor(() => expect(button(container, "Undo last").disabled).toBe(true));
      expect(card(container).textContent).toContain("Refresh stock before you undo.");
    }
    it("holds Undo last when it was read under Stock by wine, until the session changes", async () => {
      const container = await pouredThenCountedElsewhere();
      await click(starting(container, "Show places"));
      await click(starting(container.querySelector(`li[data-bottle-id="${bottle.bottleId}"]:not(:has(form))`)!, "View history"));
      await held(container);
      await act(async () => { window.dispatchEvent(new Event("terroir:session-changed")); });
      await vi.waitFor(() => expect(button(container, "Undo last").disabled).toBe(false));
    });
    it("holds Undo last when it was read under past bottles", async () => {
      const container = await pouredThenCountedElsewhere();
      await click(button(container, "Past bottles and their history")); await click(labelled(container, "Show history:", `bottle ${bottle.bottleId.slice(-6)}`));
      await held(container);
    });
    it("still holds Undo last after another bottle's history was read", async () => {
      const container = await pouredThenCountedElsewhere();
      await click(button(container, "Bottle history")); await held(container);
      await click(quick(container, "history", secondBottle.bottleId)); await vi.waitFor(() => expect(card(container, secondBottle.bottleId).textContent).toContain("Now: "));
      await click(quick(container, "pour")); await held(container);
    });
  });
  it("offers only a discard for an entry the server refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => init?.method === "POST" ? Response.json({ code: "PHYSICAL_IDENTITY_MISMATCH" }, { status: 409 }) : Response.json(workspace)));
    const { container } = await mount(); await selectPour(container); await click(button(container, "Record pour"));
    const last = container.querySelector('[aria-label="Last entry"]')!;
    expect(last.textContent).toContain("Not recorded: this entry was refused"); expect(last.textContent).not.toContain("stock changed"); expect(last.textContent).not.toContain("Check and send again");
    expect(button(last, "Discard and reload stock").disabled).toBe(false);
  });
  it("prevents double-submit while async admission digest verification is in flight and releases the lock afterward", async () => {
    let stock = workspace; const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(stock);
      sent.push(String(init.body));
      const request = physicalRequestSchema.parse(JSON.parse(String(init.body)));
      if (request.action !== "service") throw new Error("fixture");
      const before = stock.bottles.find(row => row.bottle.bottleId === bottle.bottleId)!.bottle, postState = previewServiceCommand(request.command, before, scope);
      stock = { ...stock, bottles: stock.bottles.map(row => row.bottle.bottleId === bottle.bottleId ? { ...row, bottle: postState } : row) };
      return Response.json({ actorUserId: request.actorUserId, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request),
        receipt: { version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey,
          canonicalPayload: canonicalServicePayload(request.command), eventId: id(22), replayed: false, postState } });
    }));
    const placeRequest = venuePlaceRequestSchema.parse({
      actorUserId: workspace.actorUserId, scope, operationKey: id(70),
      command: { version: 1, kind: "create", placeId: id(71), parentId: id(72), placeKind: "bin", name: "Bin B1" },
    });
    const requestSha256 = await venuePlaceSha256(canonicalVenuePlaceRequest(placeRequest));
    localStorage.setItem(venuePlaceRecoveryKey(workspace.actorUserId, scope), JSON.stringify({
      version: 1, actorUserId: workspace.actorUserId, scope,
      draft: emptyVenuePlaceDraft(),
      journal: {
        request: placeRequest,
        requestSha256,
        status: "confirmed",
        receipt: {
          version: 1, kind: "venue_place_create", operationKey: placeRequest.operationKey,
          ...scope, command: placeRequest.command, replayed: false,
          place: { placeId: id(71), parentId: id(72), kind: "bin", name: "Bin B1", active: true },
        },
      },
    }));

    const { container } = await mount();
    // Pours open only once the saved place change has been checked, which takes real digest time.
    await vi.waitFor(async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); }); expect(container.textContent).not.toContain("A place change is still open"); }, 10_000);
    await selectPour(container);
    const form = container.querySelector("form")!;

    const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
    let enteredDigest!: () => void;
    const digestEntered = new Promise<void>((resolve) => { enteredDigest = resolve; });
    let releaseDigest!: (value: ArrayBuffer) => void;
    const digestGate = new Promise<ArrayBuffer>((resolve) => { releaseDigest = resolve; });
    let digestCalls = 0;
    let firstDigestArgs: [AlgorithmIdentifier, BufferSource] | null = null;
    vi.spyOn(crypto.subtle, "digest").mockImplementation((algorithm, data) => {
      if (++digestCalls === 1) {
        firstDigestArgs = [algorithm, data];
        enteredDigest();
        return digestGate;
      }
      return originalDigest(algorithm, data);
    });

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await digestEntered;
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(digestCalls).toBe(1);
    await act(async () => {
      releaseDigest(await originalDigest(firstDigestArgs![0], firstDigestArgs![1]));
    });
    expect(sent).toHaveLength(1);
    expect(container.querySelector('[aria-label="Last entry"]')!.textContent).toBe("125 ml poured from Wine. Recorded.");

    // Lock was released in finally; the next entry can be made and sent.
    await vi.waitFor(() => expect(button(container, "Pour").disabled).toBe(false)); await click(button(container, "Pour"));
    await type(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, "75");
    await click(button(container, "Record pour"));
    await vi.waitFor(() => expect(sent).toHaveLength(2));
  });
  it("recovers from a storage-blocked save failure via Try saving again without losing the entered draft", async () => {
    saveServiceForm(localStorage, { version: 1, actorUserId: workspace.actorUserId, scope, selectedId: bottle.bottleId, forms: { [bottle.bottleId]: { bottle, action: "pour", amount: "125", reason: "", sameBottlePresent: false, preservationMethod: "none" } } });
    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(workspace);
      sent.push(String(init.body));
      const request = physicalRequestSchema.parse(JSON.parse(String(init.body)));
      if (request.action !== "service") throw new Error("fixture");
      return Response.json({ actorUserId: request.actorUserId, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request),
        receipt: { version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey,
          canonicalPayload: canonicalServicePayload(request.command), eventId: id(23), replayed: false, postState: previewServiceCommand(request.command, bottle, scope) } });
    }));
    const { container } = await mount();
    const original = window.localStorage;
    const storageSpy = vi.spyOn(window, "localStorage", "get").mockReturnValue({
      getItem: original.getItem.bind(original),
      setItem: () => { throw new Error("quota"); },
      removeItem: original.removeItem.bind(original),
      clear: original.clear.bind(original),
      key: original.key.bind(original),
      get length() { return original.length; },
    });
    await type(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, "100");
    expect(button(container, "Record pour").disabled).toBe(true);

    // Recovery is for every saved entry on this device, so it is never part of one bottle's.
    for (const name of ["Try saving again", "Reload saved entries"]) expect(button(container, name).closest("form, li")).toBeNull();
    expect(card(container).textContent).not.toContain("couldn’t save");
    storageSpy.mockRestore();
    await click(button(container, "Try saving again"));
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("100");
    expect(button(container, "Record pour").disabled).toBe(false);
    await click(button(container, "Record pour"));
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]).command.amountMl).toBe(100);
  });
});


it("preserves an in-memory failed-save edit and storage block through successful same-identity refresh", async () => {
  saveServiceForm(localStorage,{version:1,actorUserId:workspace.actorUserId,scope,selectedId:bottle.bottleId,forms:{[bottle.bottleId]:{bottle,action:"pour",amount:"125",reason:"",sameBottlePresent:false,preservationMethod:"none"}}});
  const transport=vi.fn(async()=>Response.json(workspace)); vi.stubGlobal("fetch",transport);
  const {container}=await mount();
  const original=window.localStorage;
  vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:original.getItem.bind(original),setItem:()=>{throw new Error("full");},removeItem:original.removeItem.bind(original),clear:original.clear.bind(original),key:original.key.bind(original),get length(){return original.length;}});
  const amount=container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
  await type(amount,"100"); expect(button(container,"Record pour").disabled).toBe(true);
  await click(button(container,"Refresh stock"));
  expect(container.querySelector('input[inputmode="numeric"]')).toBe(amount); expect(amount.value).toBe("100");
  expect(button(container,"Record pour").disabled).toBe(true);
  expect(container.textContent).toContain("couldn’t save the entry");
  expect(transport.mock.calls).toHaveLength(2);
});


it("loads history after reload and retries a historical undo with the exact retained request after lost acknowledgement", async () => {
  const history=historyFixture({bottle:{...bottle,stateVersion:4}}); const sent:string[]=[];
  vi.stubGlobal("fetch",vi.fn(async(url:string,init?:RequestInit)=>{
    if(url.startsWith("/api/pilot/physical/history")) return Response.json(history);
    if(init?.method!=="POST")return Response.json({...workspace,bottles:workspace.bottles.map(row=>row.bottle.bottleId===bottle.bottleId?{...row,bottle:history.bottle}:row)});
    sent.push(String(init.body)); if(sent.length===1)throw new Error("lost ack");
    const request=physicalRequestSchema.parse(JSON.parse(String(init.body)));if(request.action!=="service")throw new Error("fixture");
    return Response.json({actorUserId:request.actorUserId,scope,operationKey:request.operationKey,canonicalRequest:canonicalPhysicalRequest(request),
      receipt:{version:1,kind:"physical_service",...scope,operationKey:request.operationKey,canonicalPayload:canonicalServicePayload(request.command),
        eventId:id(900),replayed:true,postState:previewServiceCommand(request.command,history.bottle,scope)}});
  }));
  const {container}=await mount(); await click(quick(container,"history"));
  expect(button(container,"Bottle history").getAttribute("aria-expanded")).toBe("true"); expect(document.activeElement?.textContent).toBe("This bottle’s history");
  await click(labelled(container,"Undo 125 ml pour",`entry ${history.events[0].eventId.slice(-6)}`));
  await click(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  await click(button(container,"Put 125 ml back")); expect(sent).toHaveLength(1); expect(container.textContent).toContain("couldn’t confirm this was recorded");
  await click(button(container,"Check and send again")); expect(sent).toHaveLength(2); expect(sent[1]).toBe(sent[0]);
  expect(container.textContent).toContain("Recorded.");
  const command=physicalRequestSchema.parse(JSON.parse(sent[0]));expect(command.command).toMatchObject({kind:"undo",expectedVersion:4,restoreMl:125,reversalOfOperationKey:history.events[0].operationKey});
});
