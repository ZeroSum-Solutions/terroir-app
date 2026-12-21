import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, secondBottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { canonicalServicePayload, previewServiceCommand } from "@/domains/custody/physical-command";
import { canonicalPhysicalRequest, physicalRequestSchema } from "@/domains/custody/physical-request";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { saveServiceForm } from "@/domains/custody/service-form";
import { emptyVenuePlaceDraft, venuePlaceRecoveryKey, venuePlaceSha256 } from "@/domains/custody/venue-place-recovery";
import { canonicalVenuePlaceRequest, venuePlaceRequestSchema } from "@/domains/custody/venue-place-contract";
import { historyFixture } from "@/domains/custody/bottle-history.test-helper";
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
function button(container: ParentNode, text: string) { const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === text); if (!found) throw new Error(`Missing button ${text}`); return found; }
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function choose(element: HTMLSelectElement, value: string) { await act(async () => { element.value = value; element.dispatchEvent(new Event("change", { bubbles: true })); }); }
async function type(element: HTMLInputElement, value: string) { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value); element.dispatchEvent(new Event("input", { bubbles: true })); }); }
function serviceSearch(container: ParentNode) { return [...container.querySelectorAll("label")].find((node) => node.textContent === "Search wines, locations or physical bottle IDs")!.querySelector<HTMLInputElement>('input[type="search"]')!; }
async function selectPour(container: HTMLElement) { await click(button(container, `Physical bottle ${bottle.bottleId.slice(-6)}`)); await click(button(container, "Open bottle actions")); await choose(container.querySelector<HTMLSelectElement>('[aria-label="Physical venue bottles"] select')!, "pour"); await type(container.querySelector('input[inputmode="numeric"]')!, "125"); }
describe("real-data service workflow", () => {
  it("offers historical bottle discovery after a fresh session without selecting service stock", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...workspace, bottles: [] })));
    const { container } = await mount();
    expect(container.querySelector('[aria-pressed="true"]')).toBeNull();
    expect(button(container, "Browse bottle history")).toBeDefined();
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
    await click(button(container, "Browse bottle history"));
    await click(button(container, `Inspect bottle history · ${historicalId.slice(-8)}`));
    expect(container.querySelector("form")).toBe(form);
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("125");
    expect(button(container, `Physical bottle ${bottle.bottleId.slice(-6)}`).getAttribute("aria-pressed")).toBe("true");
    expect(Object.fromEntries(Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!).map(key => [key, localStorage.getItem(key)]))).toEqual(before);
    const historical = container.querySelector('[aria-label="Historical bottle discovery"]')!;
    expect(historical.textContent).toContain(historicalId); expect(historical.querySelector('input[type="checkbox"]')).toBeNull();
    expect(transport.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });
  it("attaches the single reviewed action to its pressed bottle card and keeps its draft visible through search", async () => {
    const transport = vi.fn().mockResolvedValue(Response.json(workspace)); vi.stubGlobal("fetch", transport);
    const { container } = await mount();
    const searchStatus=container.querySelector('[aria-label="Physical bottle search results"]')!;expect(searchStatus.textContent).toBe("");
    const toggle = button(container, `Physical bottle ${bottle.bottleId.slice(-6)}`); const name = toggle.textContent;
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await selectPour(container); expect(toggle.textContent).toBe(name);
    const selected = button(container, `Physical bottle ${bottle.bottleId.slice(-6)}`);
    expect(selected.getAttribute("aria-pressed")).toBe("true");
    expect(selected.className).toContain("selectedButton");
    const card = selected.closest("li")!;
    const form = card.querySelector("form")!;
    const amount = form.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    expect(card.querySelector("summary")?.textContent).toContain(`…${bottle.bottleId.slice(-8)}`);
    expect(card.querySelector("details p")?.textContent).toBe(bottle.bottleId);
    await type(serviceSearch(container), "No matching wine");
    expect(container.contains(form)).toBe(true); expect(card.querySelector("form")).toBe(form);
    expect(card.querySelector('input[inputmode="numeric"]')).toBe(amount); expect(amount.value).toBe("125");
    expect(container.querySelectorAll("form")).toHaveLength(1);
    expect(container.querySelector('[aria-label="Physical bottle search results"]')).toBe(searchStatus);
    expect([...container.querySelectorAll('[role="status"]')].some(status => status.textContent?.includes("No physical bottles match this search. The selected bottle remains visible with its current form"))).toBe(true);
    expect(transport.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });
  it("does not claim a retained form for a merely selected search miss", async()=>{
    const transport=vi.fn().mockResolvedValue(Response.json(workspace));vi.stubGlobal("fetch",transport);
    const {container}=await mount();const status=container.querySelector('[aria-label="Physical bottle search results"]')!;
    await click(button(container,`Physical bottle ${bottle.bottleId.slice(-6)}`));
    await type(serviceSearch(container),"No matching wine");
    expect(container.querySelector('[aria-label="Physical bottle search results"]')).toBe(status);
    expect(status.textContent).toContain("selected bottle remains visible; it does not match this search");
    expect(status.textContent).not.toContain("retained form");expect(transport.mock.calls.some(([,init])=>init?.method==="POST")).toBe(false);
  });
  it("describes a saved closed selection as closed without inventing a search mismatch or form",async()=>{
    saveServiceForm(localStorage,{version:1,actorUserId:workspace.actorUserId,scope,selectedId:bottle.bottleId,forms:{}});
    const closed={...workspace,bottles:workspace.bottles.map(row=>row.bottle.bottleId===bottle.bottleId?{...row,bottle:{...row.bottle,status:"closed",remainingMl:0,stateVersion:row.bottle.stateVersion+1}}:row)};
    const transport=vi.fn().mockResolvedValue(Response.json(closed));vi.stubGlobal("fetch",transport);
    const {container}=await mount();const status=container.querySelector('[aria-label="Physical bottle search results"]')!;
    expect(status.textContent).toContain("recorded as closed");expect(status.textContent).not.toContain("search");expect(status.textContent).not.toContain("retained form");
    await type(serviceSearch(container),"No matching wine");
    expect(container.querySelector('[aria-label="Physical bottle search results"]')).toBe(status);
    expect(status.textContent).toContain("No other physical bottles match this search");expect(status.textContent).toContain("recorded as closed");
    expect(container.textContent).toContain(bottle.bottleId);expect(transport.mock.calls.some(([,init])=>init?.method==="POST")).toBe(false);
  });
  it("does not claim browser retention when saving a current draft fails",async()=>{
    saveServiceForm(localStorage,{version:1,actorUserId:workspace.actorUserId,scope,selectedId:bottle.bottleId,forms:{[bottle.bottleId]:{bottle,action:"pour",amount:"125",reason:"",sameBottlePresent:false,preservationMethod:"none"}}});
    const transport=vi.fn().mockResolvedValue(Response.json(workspace));vi.stubGlobal("fetch",transport);
    const {container}=await mount();await click(button(container,"Open bottle actions"));
    const original=window.localStorage;const setItem=vi.fn(()=>{throw new Error("unavailable");});
    vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:original.getItem.bind(original),setItem,removeItem:original.removeItem.bind(original),clear:original.clear.bind(original),key:original.key.bind(original),get length(){return original.length;}});
    await type(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!,"100");
    await type(serviceSearch(container),"No matching wine");
    const status=container.querySelector('[aria-label="Physical bottle search results"]')!;
    expect(status.textContent).toContain("with its current form");expect(status.textContent).not.toMatch(/retained|saved/);
    expect(setItem).toHaveBeenCalled();
    expect(button(container,"Retain and record action").disabled).toBe(true);
    expect(transport.mock.calls.some(([,init])=>init?.method==="POST")).toBe(false);
  });
  it("keeps retained edits neutral and failed action validation in risk ink", async () => {
    const transport = vi.fn().mockResolvedValue(Response.json(workspace));
    vi.stubGlobal("fetch", transport);
    const { container } = await mount(); await selectPour(container);
    const notice = () => [...container.querySelectorAll('[role="status"]')].find(p => p.textContent?.startsWith("Bottle form retained") || p.textContent?.startsWith("Check this bottle"))!;
    expect(notice().className).toContain("text-ink-soft");
    await type(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, "0");
    await click(button(container, "Retain and record action"));
    expect(notice().textContent).toContain("Check this bottle");
    expect(notice().className).toContain("text-risk-ink");
    expect(transport.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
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
    const second = await mount(); await click(button(second.container, "Open bottle actions"));
    expect((second.container.querySelector('input[inputmode="numeric"]') as HTMLInputElement).value).toBe("125");
    expect(second.container.textContent).toContain(`Saved form: version ${bottle.stateVersion} · ${bottle.remainingMl} ml`);
    expect(second.container.textContent).toContain("If the bottle changed since this form was saved, recording is rejected.");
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
    expect(sent).toHaveLength(1); expect(container.textContent).toContain("response is uncertain");
    await click(button(container, "Check receipt / retry exact attempt"));
    expect(sent).toHaveLength(2); expect(sent[1]).toBe(sent[0]); expect(container.textContent).toContain("Matching receipt retained");
  });
  it("prevents double-submit while async admission digest verification is in flight and releases the lock afterward", async () => {
    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(workspace);
      sent.push(String(init.body));
      const request = physicalRequestSchema.parse(JSON.parse(String(init.body)));
      if (request.action !== "service") throw new Error("fixture");
      return Response.json({ actorUserId: request.actorUserId, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request),
        receipt: { version: 1, kind: "physical_service", ...scope, operationKey: request.operationKey,
          canonicalPayload: canonicalServicePayload(request.command), eventId: id(22), replayed: false, postState: previewServiceCommand(request.command, bottle, scope) } });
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
    expect(container.textContent).toContain("Matching receipt retained");

    // Lock was released in finally; a subsequent edit + submit succeeds.
    await type(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, "75");
    await click(button(container, "Retain and record action"));
    await vi.waitFor(() => expect(sent).toHaveLength(2));
  });
  it("recovers from a storage-blocked save failure via Retry retaining bottle form without losing the entered draft", async () => {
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
    await click(button(container, "Open bottle actions"));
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
    expect(button(container, "Retain and record action").disabled).toBe(true);

    storageSpy.mockRestore();
    await click(button(container, "Retry retaining bottle form"));
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("100");
    expect(button(container, "Retain and record action").disabled).toBe(false);
    await click(button(container, "Retain and record action"));
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]).command.amountMl).toBe(100);
  });
});


it("preserves an in-memory failed-save edit and storage block through successful same-identity refresh", async () => {
  saveServiceForm(localStorage,{version:1,actorUserId:workspace.actorUserId,scope,selectedId:bottle.bottleId,forms:{[bottle.bottleId]:{bottle,action:"pour",amount:"125",reason:"",sameBottlePresent:false,preservationMethod:"none"}}});
  const transport=vi.fn(async()=>Response.json(workspace)); vi.stubGlobal("fetch",transport);
  const {container}=await mount(); await click(button(container,"Open bottle actions"));
  const original=window.localStorage;
  vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:original.getItem.bind(original),setItem:()=>{throw new Error("full");},removeItem:original.removeItem.bind(original),clear:original.clear.bind(original),key:original.key.bind(original),get length(){return original.length;}});
  const amount=container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
  await type(amount,"100"); expect(button(container,"Retain and record action").disabled).toBe(true);
  await click(button(container,"Refresh stock read"));
  expect(container.querySelector('input[inputmode="numeric"]')).toBe(amount); expect(amount.value).toBe("100");
  expect(button(container,"Retain and record action").disabled).toBe(true);
  expect(container.textContent).toContain("bottle form could not be retained");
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
  const {container}=await mount(); await click(button(container,`Physical bottle ${bottle.bottleId.slice(-6)}`)); await click(button(container,"Bottle history"));
  await click(button(container,`Review undo of 125 ml · ${history.events[0].eventId.slice(-6)}`));
  await click(container.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  await click(button(container,"Retain and record historical undo")); expect(sent).toHaveLength(1); expect(container.textContent).toContain("response is uncertain");
  await click(button(container,"Check receipt / retry exact attempt")); expect(sent).toHaveLength(2); expect(sent[1]).toBe(sent[0]);
  expect(container.textContent).toContain("Matching receipt retained");
  const command=physicalRequestSchema.parse(JSON.parse(sent[0]));expect(command.command).toMatchObject({kind:"undo",expectedVersion:4,restoreMl:125,reversalOfOperationKey:history.events[0].operationKey});
});
