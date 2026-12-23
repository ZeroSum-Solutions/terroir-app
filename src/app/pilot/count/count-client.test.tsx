import { createHash, randomUUID } from "node:crypto";
import { readableTime } from "../service/service-words";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { canonicalPhysicalRequest, physicalRequestSchema } from "@/domains/custody/physical-request";
import { canonicalCountSessionPayload } from "@/domains/custody/count-session";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import {freezePhysicalRequest,retainPhysicalOutcome,readPhysicalJournal} from "@/domains/custody/physical-recovery";
import { countFormKey, freshCountForm, readCountForm, saveCountForm } from "@/domains/custody/count-form";
import {countLines,retainCountReview,countReviewKey,readCountReviews} from "./count-progress";
import {countConflictArchiveKey} from "@/domains/custody/count-attempt";
import {physicalRecoveryKey} from "@/domains/custody/physical-recovery";
import { readCountPlan } from "@/domains/custody/count-plan-recovery";
import { CountClient } from "./count-client";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency,
      animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});
const roots: Root[] = [];
const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine",
  vintageKind: "year" as const, vintageYear: 2021, volumeMl: 750 };
const workspace: StockWorkspace = { actorUserId: id(90), scope, context: { businessName: "Business A", venueName: "Venue A" },
  bottles: [{ bottle, custodyLocationId: id(15), locationLabel: "Bin A5", identity },{bottle:{...bottle,bottleId:id(32),lotId:id(30),status:"sealed",remainingMl:750,stateVersion:0},custodyLocationId:id(31),locationLabel:"Bin B1",identity}],
  lots: [{ lotId: id(30), tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: id(31),
    locationLabel: "Bin B1", packageCount: 6, packageVolumeMl: 750, materializedCount: 1, identity }] };
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("crypto", { randomUUID, subtle: { digest: async (_algorithm: string, input: ArrayBuffer) => Uint8Array.from(createHash("sha256").update(new Uint8Array(input)).digest()).buffer } });
  localStorage.clear(); vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); localStorage.clear(); vi.unstubAllGlobals(); });
async function mount() { const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root); await act(async () => root.render(<CountClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />)); return { container, root }; }
function button(container: ParentNode, text: string) { const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === text); if (!found) throw new Error(`Missing button ${text}`); return found; }
async function click(element: HTMLElement) {
  // Workflow setup explicitly reviews the newly required complete slice before begin.
  if (element.textContent?.startsWith("Start counting")) {
    const review = document.querySelector<HTMLInputElement>('input[data-count-slice-review]');
    if (review && !review.checked) await act(async () => review.click());
  }
  await act(async () => element.click());
}
async function reviewAll(container: ParentNode) { for (const input of container.querySelectorAll<HTMLInputElement>('input[data-count-review-key]')) if (!input.checked) await click(input); }
async function type(element: HTMLInputElement, value: string) { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value); element.dispatchEvent(new Event("input", { bubbles: true })); }); }
function fetcher(sent: string[], loseAck: boolean) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json(workspace);
    const request = physicalRequestSchema.parse(JSON.parse(String(init.body)));
    const envelope = { actorUserId: request.actorUserId, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request) };
    if (request.action === "begin_count") return Response.json({ ...envelope, receipt: { version: request.command.version, ...(request.command.version === 2 ? { selector: request.command, display: { bottles: [{ bottleId: bottle.bottleId, locationLabel: "Bin A5", wineName: "Wine" }], lots: request.command.lotLocations.map(pair => ({ ...pair, locationLabel: "Bin B1", wineName: "Wine" })) } } : {}), kind: "count_session",
      operationKey: request.operationKey, sessionId: id(50), scope, replayed: false, cutoff: "2026-10-11T23:00:00Z", bottles: [bottle],
      lots: request.command.version === 2 ? request.command.lotLocations.filter(pair => pair.custodyLocationId === id(31)).map(pair => ({ ...pair, packageCount: 6, postingVersion: 2 })) : [{ lotId: id(30), custodyLocationId: id(31), packageCount: 6, postingVersion: 2 }] } });
    if (request.action !== "count") throw new Error("fixture");
    sent.push(String(init.body)); if (loseAck && sent.length === 1) throw new Error("lost ack");
    return Response.json({ ...envelope, receipt: { version: 2, kind: "physical_count", ...scope, sessionId: id(50),
      operationKey: request.operationKey, canonicalPayload: canonicalCountSessionPayload(request.command), replayed: sent.length > 1,
      entries: request.command.entries.map((entry, index) => ({ entryOrdinal: index, eventId: id(60 + index),
        postState: { ...bottle, remainingMl: entry.targetRemainingMl, stateVersion: entry.expectedVersion + 1 } })),
      sealedEntries: request.command.sealedEntries.map((entry, index) => ({ entryOrdinal: index, eventId: id(70 + index), lotId: entry.lotId,
        custodyLocationId: entry.custodyLocationId, packageCount: entry.targetPackages, postingVersion: entry.expectedPostingVersion + (entry.targetPackages === entry.expectedPackages ? 0 : 1) })) } });
  });
}
describe("frozen open and sealed count workflow", () => {
  it("says an older count of one wine in two places can’t be recorded, and starts no new count over it", async () => {
    vi.stubGlobal("fetch", fetcher([], false));
    const lot = { lotId: id(30), custodyLocationId: id(31), packageCount: 6, postingVersion: 2 };
    const session = { version: 1 as const, kind: "count_session" as const, sessionId: id(50), operationKey: id(51), scope, cutoff: "2026-10-13T12:00:00Z", bottles: [bottle], lots: [lot, { ...lot, custodyLocationId: id(33) }] };
    const key = countFormKey(workspace.actorUserId, scope), raw = JSON.stringify({ ...freshCountForm(workspace.actorUserId, session), version: 1, sealedTargets: { [id(30)]: "5" } });
    localStorage.setItem(key, raw); const { container } = await mount();
    expect(container.textContent).toContain("a new count can’t start on this device while it’s here");
    for (const start of [...container.querySelectorAll("button")].filter(item => item.textContent?.startsWith("Start counting"))) expect(start.disabled).toBe(true);
    expect(localStorage.getItem(key)).toBe(raw);
  });
  it.each(["form", "retirement"])("offers read-only retry and permits leaving initial blocked %s recovery without changing bytes", async target => {
    const transport = fetcher([], false); vi.stubGlobal("fetch", transport);
    const key = countFormKey(workspace.actorUserId, scope) + (target === "retirement" ? ":retired" : ""); localStorage.setItem(key, "broken");
    const { container } = await mount(); const original = localStorage.getItem(key);
    const leave = new CustomEvent("terroir:workspace-navigation", { cancelable: true });
    expect(window.dispatchEvent(leave)).toBe(true);
    await click(button(container, "Try reading the saved count again"));
    expect(localStorage.getItem(key)).toBe(original);
    expect(transport.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    const recovered = freshCountForm(workspace.actorUserId, { version: 1, kind: "count_session", sessionId: id(52), operationKey: id(53), scope,
      cutoff: "2026-10-13T12:00:00Z", bottles: [bottle], lots: [] });
    if (target === "retirement") localStorage.setItem(key, JSON.stringify({ version: 1, actorUserId: workspace.actorUserId, scope, sessionIds: [] }));
    saveCountForm(localStorage, recovered); const repaired = localStorage.getItem(key);
    await click(button(container, "Try reading the saved count again"));
    expect(localStorage.getItem(key)).toBe(repaired); expect(container.textContent).toContain("can be read again. Nothing was changed");
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')?.disabled).toBe(false);
  });
  it("does not auto-create a fresh form from an old confirmed receipt after read-only retry", async () => {
    vi.stubGlobal("fetch", fetcher([], false)); const first = await mount();
    await click(button(first.container, "Start counting (2 lines)"));
    await act(async () => first.root.unmount()); roots.splice(roots.indexOf(first.root), 1);
    const key = countFormKey(workspace.actorUserId, scope); localStorage.setItem(key, "broken");
    const restored = await mount(); localStorage.removeItem(key);
    await click(button(restored.container, "Try reading the saved count again"));
    expect(localStorage.getItem(key)).toBeNull(); expect(restored.container.querySelector('input[inputmode="numeric"]')).toBeNull();
    expect(restored.container.textContent).toContain("can be read again. Nothing was changed");
  });
  it("keeps a retired form read-only after failed removal and reload, with explicit clear-only recovery", async () => {
    vi.stubGlobal("fetch", fetcher([], false)); const first = await mount();
    await click(button(first.container, "Start counting (2 lines)"));
    await type(first.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, "350");
    const actual = window.localStorage; let fail = true;
    vi.spyOn(window, "localStorage", "get").mockReturnValue({ getItem: actual.getItem.bind(actual), setItem: actual.setItem.bind(actual),
      removeItem: (key: string) => { if (fail && key === countFormKey(workspace.actorUserId, scope)) throw new Error("blocked"); actual.removeItem(key); } } as Storage);
    const original = actual.getItem(countFormKey(workspace.actorUserId, scope));
    await click(button(first.container, "Discard this count and start over"));
    expect(actual.getItem(countFormKey(workspace.actorUserId, scope))).toBe(original);
    await act(async () => first.root.unmount()); roots.splice(roots.indexOf(first.root), 1);
    const restored = await mount();
    const input = restored.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    expect(input.value).toBe("350"); expect(input.disabled).toBe(true);
    expect(restored.container.textContent).toContain("This count was closed");
    expect(window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true }))).toBe(true);
    fail = false; await click(button(restored.container, "Clear this closed count"));
    expect(readCountForm(actual, workspace.actorUserId, scope)).toBeNull();
    expect(restored.container.textContent).toContain("Start a count");
    const replayed = await mount(); expect(replayed.container.textContent).not.toContain("Counting now");
  });
  it("excludes only an oversized exact place and preserves the other place in the slice", async () => {
    const requests: unknown[] = [], base = fetcher([], false);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json({ ...workspace, lots: [...workspace.lots, { ...workspace.lots[0], custodyLocationId: id(35), packageCount: 1001 }] });
      requests.push(JSON.parse(String(init.body))); const response = await base(url, init); const value = await response.json();
      return Response.json(value);
    }));
    const { container } = await mount();
    expect(container.textContent).toContain("1001 sealed bottles expected · Can’t be counted here");
    await click(button(container, "Start counting (2 lines)"));
    expect(requests[0]).toMatchObject({ action: "begin_count", command: { version: 2, lotLocations: [{ lotId: id(30), custodyLocationId: id(31) }], bottleIds: [bottle.bottleId] } });
  });
  it("never creates an editable form if the server cutoff became unsupported after selection", async () => {
    const base = fetcher([], false); vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const response = await base(url, init), value = await response.json();
      if (value.receipt?.kind === "count_session") value.receipt.lots[0].packageCount = 1001;
      return Response.json(value);
    }));
    const { container } = await mount(); await click(button(container, "Start counting (2 lines)"));
    expect(container.textContent).toContain("couldn’t confirm this was recorded");
    expect(container.querySelector('input[inputmode="numeric"]')).toBeNull();
    expect(readCountForm(localStorage, workspace.actorUserId, scope)).toBeNull();
  });
  it("preserves corrupt form bytes beside a confirmed begin receipt", async () => {
    vi.stubGlobal("fetch", fetcher([], false)); const first = await mount();
    await click(button(first.container, "Start counting (2 lines)"));
    await act(async () => first.root.unmount()); roots.splice(roots.indexOf(first.root), 1);
    const key = countFormKey(workspace.actorUserId, scope), corrupt = "{ original broken observations";
    localStorage.setItem(key, corrupt);
    const restored = await mount();
    expect(localStorage.getItem(key)).toBe(corrupt);
    expect(restored.container.textContent).toContain("couldn’t be read, so it can’t be recorded");
    expect(button(restored.container, "Start counting (2 lines)").disabled).toBe(true);
  });
  it("refuses a stale chooser begin and adopts an existing cutoff without a POST or rewrite", async () => {
    const transport = fetcher([], false); vi.stubGlobal("fetch", transport); const { container } = await mount();
    const f = freshCountForm(workspace.actorUserId, { version: 1, kind: "count_session", sessionId: id(52), operationKey: id(53), scope,
      cutoff: "2026-10-13T12:00:00Z", bottles: [bottle], lots: [] }); f.openTargets[bottle.bottleId] = "300";
    saveCountForm(localStorage, f); const raw = localStorage.getItem(countFormKey(workspace.actorUserId, scope));
    await click(button(container, "Start counting (2 lines)"));
    expect(transport.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect(localStorage.getItem(countFormKey(workspace.actorUserId, scope))).toBe(raw);
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')?.value).toBe("300");
  });
  it("preserves another cutoff created while begin acknowledgement is pending", async () => {
    let resolveAck!: () => void; const ack = new Promise<void>(resolve => { resolveAck = resolve; });
    const base = fetcher([], false);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (init?.method === "POST") await ack; return base(url, init); }));
    const { container } = await mount(); await click(button(container, "Start counting (2 lines)"));
    const other = freshCountForm(workspace.actorUserId, { version: 1, kind: "count_session", sessionId: id(52), operationKey: id(53), scope,
      cutoff: "2026-10-13T12:00:00Z", bottles: [bottle], lots: [] }); other.openTargets[bottle.bottleId] = "300";
    saveCountForm(localStorage, other); const raw = localStorage.getItem(countFormKey(workspace.actorUserId, scope));
    await act(async () => resolveAck());
    expect(localStorage.getItem(countFormKey(workspace.actorUserId, scope))).toBe(raw);
    expect(container.textContent).toContain("The saved count changed in another tab");
    expect(readPhysicalJournal(localStorage, workspace.actorUserId, scope, "count")).toMatchObject({ ok: true, journal: { status: "uncertain", request: { action: "begin_count" } } });
  });
  it("retries an initially unretained server cutoff without losing the in-tab snapshot", async () => {
    vi.stubGlobal("fetch", fetcher([], false)); const { container } = await mount();
    const originalStorage = window.localStorage; let fail = true;
    vi.spyOn(window, "localStorage", "get").mockReturnValue({ getItem: originalStorage.getItem.bind(originalStorage),
      setItem: (key: string, value: string) => { if (fail && key === countFormKey(workspace.actorUserId, scope)) throw new Error("quota"); originalStorage.setItem(key, value); },
      removeItem: originalStorage.removeItem.bind(originalStorage) } as Storage);
    await click(button(container, "Start counting (2 lines)"));
    expect(container.textContent).toContain("This device couldn’t save the new count");
    expect(readCountForm(originalStorage, workspace.actorUserId, scope)).toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')?.value).toBe("400");
    fail = false; await click(button(container, "Try saving again"));
    expect(readCountForm(originalStorage, workspace.actorUserId, scope)?.session.sessionId).toBe(id(50));
    expect(container.textContent).toContain("You can keep counting");
  });
  it.each([false, true])("keeps failed-write edits in the tab and retries only the last retained snapshot; competing edit=%s", async competing => {
    vi.stubGlobal("fetch", fetcher([], false)); const { container } = await mount();
    await click(button(container, "Start counting (2 lines)"));
    const originalStorage = window.localStorage; let fail = true;
    vi.spyOn(window, "localStorage", "get").mockReturnValue({ getItem: originalStorage.getItem.bind(originalStorage),
      setItem: (key: string, value: string) => { if (fail && key === countFormKey(workspace.actorUserId, scope)) throw new Error("quota"); originalStorage.setItem(key, value); },
      removeItem: originalStorage.removeItem.bind(originalStorage) } as Storage);
    await type(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, "350");
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')?.value).toBe("350");
    expect(readCountForm(originalStorage, workspace.actorUserId, scope)?.openTargets[bottle.bottleId]).toBe("400");
    await act(async () => { expect(window.dispatchEvent(new CustomEvent("terroir:workspace-navigation", { cancelable: true }))).toBe(false); });
    fail = false;
    if (competing) { const other = readCountForm(originalStorage, workspace.actorUserId, scope)!; other.openTargets[bottle.bottleId] = "300"; saveCountForm(originalStorage, other); }
    await click(button(container, "Try saving again"));
    expect(readCountForm(originalStorage, workspace.actorUserId, scope)?.openTargets[bottle.bottleId]).toBe(competing ? "300" : "350");
    expect(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')?.value).toBe("350");
    expect(container.textContent).toContain(competing ? "Your numbers are still in this tab" : "You can keep counting");
  });
  it("records independent targets for the same lot at two locations", async () => {
    const sent: string[] = [], base = fetcher(sent, false);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const response = await base(url, init); const value = await response.json();
      if (init?.method !== "POST") value.lots.push({ ...value.lots[0], custodyLocationId: id(35), locationLabel: "Bin C1", packageCount: 4 });
      if (value.receipt?.kind === "count_session") value.receipt.lots.push({ ...value.receipt.lots[0], custodyLocationId: id(35), packageCount: 4 });
      return Response.json(value);
    }));
    const { container } = await mount();
    expect(container.textContent).toContain("Bin B1 · Wine");
    expect(container.textContent).toContain("Bin C1 · Wine");
    await click(button(container, "Start counting (3 lines)"));
    const inputs = container.querySelectorAll<HTMLInputElement>('input[aria-label^="Sealed bottles counted"]');
    expect(inputs).toHaveLength(2); expect(inputs[0].getAttribute("aria-label")).not.toBe(inputs[1].getAttribute("aria-label"));
    await type(inputs[1], "3"); expect(inputs[0].value).toBe("6"); await reviewAll(container);
    await click(button(container, "Record count"));
    expect(JSON.parse(sent[0]).command.sealedEntries).toEqual([
      expect.objectContaining({ lotId: id(30), custodyLocationId: id(31), targetPackages: 6 }),
      expect.objectContaining({ lotId: id(30), custodyLocationId: id(35), targetPackages: 3 })]);
  });
  it("reveals full pre-snapshot IDs through independent disclosures without changing checkbox selection", async () => {
    const transport = vi.fn().mockResolvedValue(Response.json(workspace)); vi.stubGlobal("fetch", transport);
    const { container } = await mount();
    const review = container.querySelector<HTMLInputElement>('input[data-count-slice-review]')!;
    expect(review.checked).toBe(false);
    for (const details of container.querySelectorAll<HTMLDetailsElement>('article details')) {
      const summary = details.querySelector("summary")!;
      expect(details.querySelector("p")?.textContent).toMatch(/^(bottle|lot):00000000/);
      expect(details.open).toBe(false); await click(summary); expect(details.open).toBe(true);
      expect(review.checked).toBe(false); await click(summary); expect(details.open).toBe(false);
    }
    expect(transport.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  });
  it("requires the explicit review record button for a one-observation count", async () => {
    const sent: string[] = []; const baseline = fetcher(sent, false);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json({ ...workspace, lots: [], bottles: [workspace.bottles[0]] });
      const response = await baseline(url, init);
      const value = await response.json();
      if (value.receipt.kind === "count_session") value.receipt.lots = [];
      return Response.json(value);
    }));
    const { container } = await mount();
    await click(button(container, "Start counting (1 line)"));
    await type(container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, "350");
    const retained = [...container.querySelectorAll('[role="status"]')].find(p => p.textContent?.startsWith("Saved on this device"))!;
    expect(retained.className).toContain("text-ink-soft");
    const form = container.querySelector("form")!;
    expect(form.querySelector('button[type="submit"]')).toBeNull();
    await act(async () => { form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true })); });
    expect(sent).toHaveLength(0);

    // A submit without the record button stays inert; Record count sits outside the form, so Enter in a field can never record.
    await act(async () => { form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true })); });
    expect(sent).toHaveLength(0);
    await reviewAll(container); await click(button(container, "Record count"));
    expect(sent).toHaveLength(1);
    expect(container.textContent).toContain("Count recorded. Stock was updated to match your count at the time");
  });
  it("lists unprepared exact stock and begins only supported prepared targets", async () => {
    const extra = { ...workspace.lots[0], lotId: id(80), materializedCount: 0, identity: { ...identity, wineName: "Unprepared receipt" } };
    const base = fetcher([], false); const requests: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json({ ...workspace, lots: [...workspace.lots, extra] });
      requests.push(JSON.parse(String(init.body))); return base(url, init);
    }));
    const { container } = await mount(); expect(container.textContent).toContain("Not set up yet");
    const row = [...container.querySelectorAll("article")].find(article => article.textContent?.includes("Unprepared receipt"))!;
    expect(row.textContent).toContain(`Ref ${id(80).slice(-6)}`); expect(row.textContent).toContain("Can’t be counted here");
    const list = row.closest("details")!; await click(list.querySelector("summary")!); expect(list.open).toBe(true);
    await click(button(container, "Start counting (2 lines)"));
    expect(requests).toHaveLength(1); expect(requests[0]).toMatchObject({ action: "begin_count", command: { version: 2,
      bottleIds: [bottle.bottleId], lotLocations: [{ lotId: id(30), custodyLocationId: id(31) }] } });
    expect(container.textContent).toContain("Counting now");
  });
  it("retries the original unprepared-lot attempt until its named rejection is retained and explicitly cleared",async()=>{const original=physicalRequestSchema.parse({version:1,actorUserId:workspace.actorUserId,scope,operationKey:id(81),action:"begin_count",command:{version:1,bottleIds:[],lotIds:[id(80)]}});freezePhysicalRequest(localStorage,"count",original,null);retainPhysicalOutcome(localStorage,"count",original,"uncertain");const sent:string[]=[];vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json(workspace);sent.push(String(init.body));return Response.json({code:"PHYSICAL_IDENTITY_MISMATCH"},{status:409});}));const {container}=await mount();await click(button(container,"Check and send again"));expect(sent).toEqual([canonicalPhysicalRequest(original)]);expect(readPhysicalJournal(localStorage,workspace.actorUserId,scope,"count")).toMatchObject({ok:true,journal:{status:"conflict",request:{operationKey:id(81)}}});await click(button(container,"Discard and reload stock"));expect(readPhysicalJournal(localStorage,workspace.actorUserId,scope,"count")).toEqual({ok:true,journal:null});expect(sent).toHaveLength(1);});
  it("retains observations and original cutoff across reload", async () => {
    vi.stubGlobal("fetch", fetcher([], false)); const first = await mount();
    await click(button(first.container, "Start counting (2 lines)"));
    const inputs = first.container.querySelectorAll<HTMLInputElement>('input[inputmode="numeric"]');
    await type(inputs[0], "350"); await type(inputs[1], "5");
    await act(async () => first.root.unmount()); roots.splice(roots.indexOf(first.root), 1);
    const second = await mount(); const restored = second.container.querySelectorAll<HTMLInputElement>('input[inputmode="numeric"]');
    expect(restored[0].value).toBe("350"); expect(restored[1].value).toBe("5");
    expect(second.container.textContent).toContain(readableTime("2026-10-11T23:00:00Z"));
    expect(second.container.textContent).toContain("Expected 400 ml · 50 ml less than expected");
    expect(second.container.textContent).toContain("Expected 6 sealed bottles · 1 bottle fewer than expected");

    expect(second.container.textContent).toContain("If stock changed after the count started, nothing is recorded");
  });
  it("retires a confirmed cutoff before clearing and never restores it across reload", async () => {
    const baseline = fetcher([], false); let sessions = 0;
    const transport = vi.fn(async (url: string, init?: RequestInit) => {
      const response = await baseline(url, init);
      if (init?.method !== "POST") return response;
      const result = await response.json(); sessions += 1;
      return Response.json({ ...result, receipt: { ...result.receipt, sessionId: id(49 + sessions),
        cutoff: sessions === 1 ? "2026-10-11T23:00:00Z" : "2026-10-11T23:05:00Z" } });
    });
    vi.stubGlobal("fetch", transport); const first = await mount();
    await click(button(first.container, "Start counting (2 lines)"));
    await click(button(first.container, "Discard this count and start over"));
    expect(first.container.textContent).toContain("Start a count");
    expect(first.container.querySelector('input[inputmode="numeric"]')).toBeNull();
    await act(async () => first.root.unmount()); roots.splice(roots.indexOf(first.root), 1);
    const second = await mount();
    expect(second.container.textContent).toContain("Start a count");
    expect(second.container.textContent).not.toContain("Counting now");
    expect([...Array(localStorage.length)].map((_, index) => localStorage.key(index)).some((key) => key?.endsWith(":retired"))).toBe(true);
    expect(transport.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    await click(button(second.container, "Plan a new count from current stock"));
    await click(button(second.container, "Start counting (2 lines)"));
    expect(second.container.textContent).toContain(readableTime("2026-10-11T23:05:00Z"));
    const attempts = transport.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(JSON.parse(String(attempts[0][1]?.body)).operationKey).not.toBe(JSON.parse(String(attempts[1][1]?.body)).operationKey);
  });
  it("keeps observations if retirement cannot persist and selects all 70 mixed entries as 41 lines", async () => {
    const many = { ...workspace,
      bottles: [...Array.from({ length: 40 }, (_, index) => ({ ...workspace.bottles[0], bottle: { ...bottle, bottleId: id(100 + index) } })),...Array.from({length:30},(_,index)=>({...workspace.bottles[1],bottle:{...workspace.bottles[1].bottle,bottleId:id(300+index),lotId:id(200+index)}}))],
      lots: Array.from({ length: 30 }, (_, index) => ({ ...workspace.lots[0], lotId: id(200 + index) })) };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(many))); const first = await mount();
    expect(button(first.container, "Start counting (41 lines)").disabled).toBe(true);
    expect(first.container.textContent).toContain("of 41 lines counted");
    await click(first.container.querySelector<HTMLInputElement>('input[data-count-slice-review]')!);
    expect(button(first.container, "Start counting (41 lines)").disabled).toBe(false);
    await act(async () => first.root.unmount()); roots.splice(roots.indexOf(first.root), 1);
    localStorage.clear(); // The retirement-failure scenario starts with a separate fixture.
    vi.stubGlobal("fetch", fetcher([], false)); const second = await mount();
    await click(button(second.container, "Start counting (2 lines)"));
    const actualStorage = window.localStorage;
    vi.spyOn(window, "localStorage", "get").mockReturnValue({
      getItem: (key: string) => actualStorage.getItem(key), removeItem: (key: string) => actualStorage.removeItem(key),
      setItem: (key: string, value: string) => { if (key.endsWith(":retired")) throw new Error("storage blocked"); actualStorage.setItem(key, value); },
    } as Storage);
    await click(button(second.container, "Discard this count and start over"));
    expect(second.container.textContent).toContain("The count couldn’t be closed");
    expect([...second.container.querySelectorAll('[role="status"]')].find(p => p.textContent?.includes("The count couldn’t be closed"))!.className).toContain("text-risk-ink");
    expect(second.container.querySelector('input[inputmode="numeric"]')).not.toBeNull();
  });
  it("names observation controls from visible wine, place and ref tail, and explains an invalid value and its disabled review", async () => {
    vi.stubGlobal("fetch", fetcher([], false)); const { container } = await mount();
    await click(button(container, "Start counting (2 lines)"));
    for (const input of container.querySelectorAll<HTMLInputElement>('input[data-count-key], input[data-count-review-key]')) {
      const name = input.getAttribute("aria-label")!;
      expect(name, "no full 36-character UUID in an accessible name").not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
      expect(name).toMatch(/ at .+, ref …/);
      expect(name).toContain(input.closest("label")!.textContent!.replace(/\.$/, "").trim());
    }
    const bottle = container.querySelector<HTMLInputElement>('input[data-count-key^="bottle:"]')!;
    const review = container.querySelector<HTMLInputElement>('input[data-count-review-key^="bottle:"]')!;
    expect(bottle.getAttribute("aria-invalid")).toBe("false"); expect(bottle.getAttribute("aria-describedby")).toBeNull();
    await type(bottle, "abc");
    const errorId = bottle.getAttribute("aria-describedby")!; const error = container.querySelector(`[id="${errorId}"]`)!;
    expect(bottle.getAttribute("aria-invalid")).toBe("true");
    expect(error.textContent).toMatch(/Enter whole ml from 0 to \d+\..*tick it once the number is valid/);
    expect(review.disabled).toBe(true); expect(review.getAttribute("aria-describedby")).toBe(errorId);
  });
  it("lengthens ID tails deterministically when two accessible names would collide", async () => {
    const base = fetcher([], false); const twin = "00000000-0000-0000-0001-00000000001f";
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const value = await (await base(url, init)).json();
      if (init?.method !== "POST") value.lots.push({ ...value.lots[0], custodyLocationId: twin, locationLabel: value.lots[0].locationLabel });
      if (value.receipt?.kind === "count_session") value.receipt.lots.push({ ...value.receipt.lots[0], custodyLocationId: twin });
      return Response.json(value);
    }));
    const { container } = await mount(); await click(button(container, "Start counting (3 lines)"));
    const names = [...container.querySelectorAll<HTMLInputElement>('input[data-count-key^="lot:"]')].map(input => input.getAttribute("aria-label")!);
    expect(names).toHaveLength(2); expect(new Set(names).size).toBe(2);
    const reviews = [...container.querySelectorAll<HTMLInputElement>('input[data-count-review-key^="lot:"]')].map(input => input.getAttribute("aria-label")!);
    expect(new Set(reviews).size).toBe(2);
  });
  it("keeps names unique when different wine and place splits render the same text", async () => {
    const base = fetcher([], false); let begun = false; const twin = "00000000-0000-0000-0001-00000000001f";
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const value = await (await base(url, init)).json();
      if (init?.method !== "POST") value.lots.push({ ...value.lots[0], custodyLocationId: twin });
      if (init?.method !== "POST" && begun) { value.lots = []; value.bottles = [value.bottles[0]]; } // Stock no longer has the lot: captured names are used.
      if (value.receipt?.kind === "count_session") {
        begun = true;
        value.receipt.lots.push({ ...value.receipt.lots[0], custodyLocationId: twin });
        value.receipt.display.lots = value.receipt.display.lots.map((row: { custodyLocationId: string }) => row.custodyLocationId === twin
          ? { ...row, wineName: "Wine at Bin", locationLabel: "B1" } : { ...row, wineName: "Wine", locationLabel: "Bin at B1" });
      }
      return Response.json(value);
    }));
    const { container } = await mount(); await click(button(container, "Start counting (3 lines)"));
    const names = [...container.querySelectorAll<HTMLInputElement>('input[data-count-key^="lot:"]')].map(input => input.getAttribute("aria-label")!);
    expect(names).toHaveLength(2); expect(names.every(name => name.includes("Wine at Bin at B1"))).toBe(true); expect(new Set(names).size).toBe(2);
  });
  it("starts unreviewed and never sends a count until every valid visible or hidden observation is explicitly checked", async () => {
    const sent: string[] = []; vi.stubGlobal("fetch", fetcher(sent, false)); const { container } = await mount();
    await click(button(container, "Start counting (2 lines)"));
    expect(container.textContent).toContain("0 of 2 checked · 2 to go");

    expect(button(container, "Record count").disabled).toBe(true);
    await click(container.querySelector<HTMLInputElement>('input[data-count-review-key^="bottle:"]')!);
    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    await type(search, id(30));
    expect(container.querySelectorAll('input[inputmode="numeric"]')).toHaveLength(1);
    expect(container.textContent).toContain("Showing 1 of 2");
    expect(button(container, "Record count").disabled).toBe(true);
    await click(container.querySelector<HTMLInputElement>('input[data-count-review-key^="lot:"]')!);
    await click(button(container, "Record count"));
    expect(sent).toHaveLength(1);
    const request = physicalRequestSchema.parse(JSON.parse(sent[0]));
    if (request.action !== "count") throw new Error("count expected");
    expect(request.command.entries).toHaveLength(1); expect(request.command.sealedEntries).toHaveLength(1);
  });
  it("retains reviews through reload, clears them on edits and blocks stale tab writes or clearing", async () => {
    const sent: string[] = []; vi.stubGlobal("fetch", fetcher(sent, false)); const first = await mount();
    await click(button(first.container, "Start counting (2 lines)")); await reviewAll(first.container);
    await act(async () => first.root.unmount()); roots.splice(roots.indexOf(first.root), 1);
    const second = await mount(); expect(second.container.textContent).toContain("2 of 2 checked · 0 to go");
    await type(second.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, "9999");
    expect(second.container.textContent).toContain("1 of 2 checked · 1 to go");
    expect(second.container.querySelector<HTMLInputElement>('input[data-count-review-key^="bottle:"]')!.disabled).toBe(true);
    const key = `terroir:count-form:v1:${workspace.actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`;
    const other = JSON.parse(localStorage.getItem(key)!); other.openTargets[bottle.bottleId] = "300";
    localStorage.setItem(key, JSON.stringify(other));
    await act(async () => window.dispatchEvent(new StorageEvent("storage", { key })));
    await click(button(second.container, "Discard this count and start over"));
    expect(JSON.parse(localStorage.getItem(key)!).openTargets[bottle.bottleId]).toBe("300");
    expect(second.container.textContent).toContain("changed in another tab"); expect(sent).toHaveLength(0);
  });
  it("keeps every observed line and one session-bound payload through lost acknowledgement/retry", async () => {
    const sent: string[] = []; vi.stubGlobal("fetch", fetcher(sent, true)); const { container } = await mount();
    await click(button(container, "Start counting (2 lines)"));
    const inputs = container.querySelectorAll<HTMLInputElement>('input[inputmode="numeric"]'); await type(inputs[0], "350"); await type(inputs[1], "5");
    await reviewAll(container); await click(button(container, "Record count"));
    expect(sent).toHaveLength(1); expect(container.textContent).toContain("couldn’t confirm this was recorded");
    expect((container.querySelector('input[inputmode="numeric"]') as HTMLInputElement).disabled).toBe(true);
    await click(button(container, "Check and send again")); expect(sent).toHaveLength(2); expect(sent[1]).toBe(sent[0]);
    expect(container.textContent).toContain("Count recorded. Stock was updated to match your count at the time");
  });
});

async function retained350Attempt(version:1|2,loseAck:boolean){
 const sent:string[]=[];vi.stubGlobal("fetch",fetcher(sent,loseAck));
 if(version===1)saveCountForm(localStorage,freshCountForm(workspace.actorUserId,{version:1,kind:"count_session",sessionId:id(50),operationKey:id(51),scope,cutoff:"2026-10-11T23:00:00Z",bottles:[bottle],lots:[{lotId:id(30),custodyLocationId:id(31),packageCount:6,postingVersion:2}]}));
 const first=await mount();if(version===2)await click(button(first.container,"Start counting (2 lines)"));await type(first.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!,"350");await reviewAll(first.container);await click(button(first.container,"Record count"));
 expect(sent).toHaveLength(1);await act(async()=>first.root.unmount());roots.splice(roots.indexOf(first.root),1);
 const different=readCountForm(localStorage,workspace.actorUserId,scope)!;different.openTargets[bottle.bottleId]="300";saveCountForm(localStorage,different);for(const line of countLines(different,{}))retainCountReview(localStorage,different,line.key,true);
 return {sent,different,raw:localStorage.getItem(countFormKey(workspace.actorUserId,scope))!,view:await mount()};
}
describe("C10 complete frozen attempt review and recovery",()=>{
 it.each([1,2] as const)("v%s never retries350 while displaying300; explicit recovery preserves300 and requires review350",async version=>{
  const {sent,different,raw,view}=await retained350Attempt(version,true),key=countFormKey(workspace.actorUserId,scope);
  expect(view.container.textContent).toContain("The numbers already sent for this count are different");expect(view.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("300");expect(button(view.container,"Check and send again").disabled).toBe(true);
  expect(view.container.textContent).not.toContain("Count recorded. Stock was updated to match your count at the time");await click(button(view.container,"Check and send again"));expect(sent).toHaveLength(1);expect(localStorage.getItem(key)).toBe(raw);
  await click(button(view.container,"Bring back the sent numbers to check"));expect(sent).toHaveLength(1);expect(view.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("350");expect(view.container.querySelector('[aria-label="Other saved numbers"]')?.textContent).toContain("300 ml");expect(button(view.container,"Check and send again").disabled).toBe(true);
  const pending=readPhysicalJournal(localStorage,workspace.actorUserId,scope,"count");if(!pending.ok||!pending.journal)throw new Error("fixture");expect(JSON.parse(localStorage.getItem(countConflictArchiveKey(different,pending.journal.request))!).conflictingFormRaw).toBe(raw);
  await reviewAll(view.container);await click(button(view.container,"Check and send again"));expect(sent).toHaveLength(2);expect(sent[1]).toBe(sent[0]);expect(view.container.textContent).toContain("Count recorded. Stock was updated to match your count at the time");
  await act(async()=>view.root.unmount());roots.splice(roots.indexOf(view.root),1);const reloaded=await mount();expect(reloaded.container.querySelector('[aria-label="Other saved numbers"]')?.textContent).toContain("300 ml");expect(reloaded.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("350");
 });
 it("does not label a300 form recorded by a350 receipt, keeping both until explicit recovery",async()=>{
  const {sent,raw,view}=await retained350Attempt(2,false);expect(view.container.textContent).toContain("The numbers already sent for this count are different");expect(view.container.textContent).not.toContain("Count recorded. Stock was updated to match your count at the time");expect(localStorage.getItem(countFormKey(workspace.actorUserId,scope))).toBe(raw);
  await click(button(view.container,"Bring back the sent numbers to check"));expect(sent).toHaveLength(1);expect(view.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("350");expect(view.container.textContent).toContain("Count recorded. Stock was updated to match your count at the time");expect(view.container.querySelector('[aria-label="Other saved numbers"]')?.textContent).toContain("300 ml");
 });
 it("visibly tells equal-name places apart with a short ref",async()=>{
  const session={version:1 as const,kind:"count_session" as const,sessionId:id(50),operationKey:id(51),scope,cutoff:"2026-10-11T23:00:00Z",bottles:[],lots:[{lotId:id(30),custodyLocationId:id(31),packageCount:6,postingVersion:2},{lotId:id(30),custodyLocationId:id(35),packageCount:6,postingVersion:2}],display:{bottles:[],lots:[id(31),id(35)].map(custodyLocationId=>({lotId:id(30),custodyLocationId,locationLabel:"Same room / Same bin",wineName:"Wine"}))}};
  saveCountForm(localStorage,freshCountForm(workspace.actorUserId,session));vi.stubGlobal("fetch",fetcher([],false));const {container}=await mount();const sections=[...container.querySelectorAll('input[aria-label^="Sealed bottles counted"]')].map(input=>input.closest("section")!);
  expect(sections).toHaveLength(2);for(const [index,section] of sections.entries()){expect(section.textContent).toContain(`ref …${id(30).slice(-8)}/…${(index===0?id(31):id(35)).slice(-8)}`);}
 });
 it.each(["format","state","corrupt","remove","readfail"] as const)("does not settle an ACK over%s at the journal consuming read",async mode=>{
  let finish!:(value:Response)=>void,body="",raw="",changed:string|null=null,armed=false,reads=0,writes=0;
  const backing=window.localStorage,key=physicalRecoveryKey(workspace.actorUserId,scope,"count"),base=fetcher([],false);
  // Install one stable adapter before the operation captures it; arm only the
  // later consuming read. Happy DOM binds Storage methods per instance.
  vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:(k:string)=>{if(armed&&k===key){reads++;if(reads===1){if(mode==="readfail")throw new Error("refused");if(changed===null)backing.removeItem(key);else backing.setItem(key,changed);}}return backing.getItem(k);},setItem:(k:string,value:string)=>{if(armed&&k===key)writes++;backing.setItem(k,value);},removeItem:backing.removeItem.bind(backing)} as Storage);
  vi.stubGlobal("fetch",vi.fn(async(url:string,init?:RequestInit)=>{if(init?.method!=="POST")return base(url,init);const r=physicalRequestSchema.parse(JSON.parse(String(init.body)));if(r.action!=="count")return base(url,init);body=String(init.body);return new Promise<Response>(resolve=>{finish=resolve;});}));
  const view=await mount();await click(button(view.container,"Start counting (2 lines)"));await type(view.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!,"350");await reviewAll(view.container);await click(button(view.container,"Record count"));expect(body).not.toBe("");
  const response=await base("/api/pilot/count",{method:"POST",body});raw=backing.getItem(key)!;changed=mode==="format"?raw+"\n":mode==="state"?JSON.stringify({...JSON.parse(raw),status:"conflict"}):mode==="corrupt"?"{corrupt":null;armed=true;
  await act(async()=>finish(response));for(let wait=0;wait<100&&!view.container.textContent?.includes("The saved count changed in another tab");wait++)await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5));});expect(reads).toBe(1);expect(writes).toBe(0);expect(backing.getItem(key)).toBe(mode==="readfail"?raw:changed);expect(view.container.textContent).not.toContain("Count recorded. Stock was updated to match your count at the time");expect(view.container.textContent).toContain("The saved count changed in another tab");
 });
});
it("never adopts competing valid begin batch B installed immediately after intended readback A",async()=>{
 const transport=fetcher([],false);vi.stubGlobal("fetch",transport);const view=await mount(),backing=window.localStorage,key=physicalRecoveryKey(workspace.actorUserId,scope,"count");let armed=false,reads=0,other="";
 vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:(k:string)=>{const raw=backing.getItem(k);if(k===key&&armed){reads++;if(reads===1){const value=JSON.parse(raw!),request=physicalRequestSchema.parse({...value.request,operationKey:id(999)}),body=canonicalPhysicalRequest(request);other=JSON.stringify({...value,request,canonicalRequest:body,requestSha256:createHash("sha256").update(body).digest("hex")});backing.setItem(k,other);}}return raw;},setItem:(k:string,value:string)=>{backing.setItem(k,value);if(k===key&&JSON.parse(value).status==="uncertain")armed=true;},removeItem:backing.removeItem.bind(backing)} as Storage);
 await click(button(view.container,"Start counting (2 lines)"));expect(reads).toBe(2);expect(other).not.toBe("");expect(backing.getItem(key)).toBe(other);expect(transport.mock.calls.filter(([,init])=>init?.method==="POST")).toHaveLength(0);expect(view.container.textContent).toContain("The saved count changed in another tab");
});

describe("C10 durable frozen recovery ordering",()=>{
 it.each([1,2] as const)("v%s never publishes350 before the one whole-review clear; reload survives first-clear and former partial-clear schedules",async version=>{
  const setup=await retained350Attempt(version,true),backing=window.localStorage,reviewKey=countReviewKey(setup.different),formKey=countFormKey(workspace.actorUserId,scope),journalKey=physicalRecoveryKey(workspace.actorUserId,scope,"count"),journal=backing.getItem(journalKey);let fail=true,clearWrites=0;
  const getter=vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:backing.getItem.bind(backing),setItem:(key:string,raw:string)=>{if(key===reviewKey){clearWrites++;expect(JSON.parse(raw).reviewed).toEqual({});if(fail)throw new Error("first whole clear refused");if(clearWrites>1)throw new Error("old second sealed clear must never happen");}backing.setItem(key,raw);},removeItem:backing.removeItem.bind(backing)} as Storage);
  await click(button(setup.view.container,"Bring back the sent numbers to check"));expect(clearWrites).toBe(1);expect(backing.getItem(formKey)).toBe(setup.raw);expect(backing.getItem(journalKey)).toBe(journal);expect(setup.sent).toHaveLength(1);await click(button(setup.view.container,"Try saving again"));expect(clearWrites).toBe(1);expect(backing.getItem(formKey)).toBe(setup.raw);
  await act(async()=>setup.view.root.unmount());roots.splice(roots.indexOf(setup.view.root),1);getter.mockRestore();const reloaded=await mount();expect(reloaded.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("300");expect(button(reloaded.container,"Check and send again").disabled).toBe(true);
  // A new explicit recovery succeeds with just ONE write. A hypothetical old
  // second per-line sealed clear is rejected by this adapter, never reached.
  clearWrites=0;fail=false;const secondGetter=vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:backing.getItem.bind(backing),setItem:(key:string,raw:string)=>{if(key===reviewKey){clearWrites++;if(clearWrites>1)throw new Error("partial sealed clear");expect(JSON.parse(raw).reviewed).toEqual({});}backing.setItem(key,raw);},removeItem:backing.removeItem.bind(backing)} as Storage);
  await click(button(reloaded.container,"Bring back the sent numbers to check"));expect(clearWrites).toBe(1);expect(readCountReviews(backing,setup.different)).toEqual({});expect(reloaded.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("350");
  await act(async()=>reloaded.root.unmount());roots.splice(roots.indexOf(reloaded.root),1);secondGetter.mockRestore();const final=await mount();expect(final.container.textContent).toContain("0 of 2 checked");const bottleReview=final.container.querySelector<HTMLInputElement>(`input[data-count-review-key="bottle:${bottle.bottleId}"]`)!;await click(bottleReview);expect(button(final.container,"Check and send again").disabled).toBe(true);expect(readCountReviews(backing,readCountForm(backing,workspace.actorUserId,scope)!)[`lot:${id(30)}:${id(31)}`]).toBeUndefined();expect(backing.getItem(journalKey)).toBe(journal);
 });
 it.each([1,2] as const)("v%s retains archive and empty reviews across clear-readback/form-write/form-readback failures",async version=>{
  for(const mode of ["clear-readback","form-write","form-readback"] as const){
   const setup=await retained350Attempt(version,true),backing=window.localStorage,reviewKey=countReviewKey(setup.different),formKey=countFormKey(workspace.actorUserId,scope),journalKey=physicalRecoveryKey(workspace.actorUserId,scope,"count"),journal=backing.getItem(journalKey);let cleared=false,wroteForm=false;
   const getter=vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:(key:string)=>{if(mode==="clear-readback"&&cleared&&key===reviewKey)throw new Error("clear readback");if(mode==="form-readback"&&wroteForm&&key===formKey)throw new Error("form readback");return backing.getItem(key);},setItem:(key:string,raw:string)=>{if(key===formKey&&mode==="form-write")throw new Error("form write");backing.setItem(key,raw);if(key===reviewKey)cleared=true;if(key===formKey)wroteForm=true;},removeItem:backing.removeItem.bind(backing)} as Storage);
   await click(button(setup.view.container,"Bring back the sent numbers to check"));expect(cleared).toBe(true);expect(readCountReviews(backing,setup.different)).toEqual({});expect(backing.getItem(journalKey)).toBe(journal);expect(setup.sent).toHaveLength(1);
   await act(async()=>setup.view.root.unmount());roots.splice(roots.indexOf(setup.view.root),1);getter.mockRestore();const reloaded=await mount();expect(reloaded.container.textContent).toContain("0 of 2 checked");expect(reloaded.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe(mode==="form-readback"?"350":"300");expect(button(reloaded.container,"Check and send again").disabled).toBe(true);expect(reloaded.container.querySelector('[aria-label="Other saved numbers"]')?.textContent).toContain("300 ml");
   await act(async()=>reloaded.root.unmount());roots.splice(roots.indexOf(reloaded.root),1);backing.clear();
  }
 });
 it.each(["readfail","corrupt","oversize","context"] as const)("keeps%s archive errors visible and blocks progress until explicit read-only verification",async mode=>{
  const setup=await retained350Attempt(2,true),backing=window.localStorage;await click(button(setup.view.container,"Bring back the sent numbers to check"));const pending=readPhysicalJournal(backing,workspace.actorUserId,scope,"count");if(!pending.ok||!pending.journal)throw new Error("fixture");const key=countConflictArchiveKey(setup.different,pending.journal.request),archive=backing.getItem(key)!;
  await act(async()=>setup.view.root.unmount());roots.splice(roots.indexOf(setup.view.root),1);let fail=mode==="readfail",writes=0;
  const invalid=mode==="corrupt"?"{corrupt":mode==="oversize"?"x".repeat(512001):mode==="context"?JSON.stringify({...JSON.parse(archive),actorUserId:id(999)}):archive;backing.setItem(key,invalid);
  const getter=vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:(k:string)=>{if(k===key&&fail)throw new Error("read refused");return backing.getItem(k);},setItem:(k:string,raw:string)=>{writes++;backing.setItem(k,raw);},removeItem:(k:string)=>{writes++;backing.removeItem(k);}} as Storage);
  const view=await mount();expect(view.container.querySelector('[aria-label="Other saved count can’t be checked"]')).not.toBeNull();expect(view.container.querySelector('[aria-label="Other saved numbers"]')).toBeNull();expect(button(view.container,"Check and send again").disabled).toBe(true);for(const checkbox of view.container.querySelectorAll<HTMLInputElement>('input[data-count-review-key]'))expect(checkbox.disabled).toBe(true);
  expect(button(view.container,"Discard this count and start over").disabled).toBe(true);await click(button(view.container,"Check and send again"));await click(button(view.container,"Check the other saved numbers again"));expect(writes).toBe(0);expect(backing.getItem(key)).toBe(invalid);expect(setup.sent).toHaveLength(1);
  fail=false;backing.setItem(key,archive);await click(button(view.container,"Check the other saved numbers again"));expect(writes).toBe(0);expect(view.container.querySelector('[aria-label="Other saved numbers"]')?.textContent).toContain("300 ml");expect(view.container.querySelector('[aria-label="Other saved count can’t be checked"]')).toBeNull();getter.mockRestore();
 });
});

describe("C10 fourth recovery original displayed prestate",()=>{
 it("stale A preserves editable B's250 and fresh reviews without archive poisoning or a POST",async()=>{
  const setup=await retained350Attempt(2,true),backing=window.localStorage,formKey=countFormKey(workspace.actorUserId,scope),reviewKey=countReviewKey(setup.different),journalKey=physicalRecoveryKey(workspace.actorUserId,scope,"count"),pending=backing.getItem(journalKey)!;
  // B opened the same cutoff before this journal was available to it. Do not
  // deliver a storage event to A until its recovery click has been tested.
  backing.removeItem(journalKey);const b=await mount();backing.setItem(journalKey,pending);
  await type(b.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!,"250");await reviewAll(b.container);
  const bForm=backing.getItem(formKey),bReviews=backing.getItem(reviewKey),saved=readPhysicalJournal(backing,workspace.actorUserId,scope,"count");if(!saved.ok||!saved.journal)throw new Error("fixture");const archiveKey=countConflictArchiveKey(setup.different,saved.journal.request);let writes=0;
  const adapter=vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:backing.getItem.bind(backing),setItem:(key:string,raw:string)=>{writes++;backing.setItem(key,raw);},removeItem:(key:string)=>{writes++;backing.removeItem(key);}} as Storage);
  await click(button(setup.view.container,"Bring back the sent numbers to check"));expect(writes).toBe(0);expect(backing.getItem(formKey)).toBe(bForm);expect(backing.getItem(reviewKey)).toBe(bReviews);expect(backing.getItem(archiveKey)).toBeNull();expect(backing.getItem(journalKey)).toBe(pending);expect(setup.sent).toHaveLength(1);expect(b.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!.value).toBe("250");adapter.mockRestore();
 });
 it("stale A with identical existing300 archive cannot erase B's freshly restored350 reviews",async()=>{
  const setup=await retained350Attempt(2,true),backing=window.localStorage,reviewKey=countReviewKey(setup.different);let refuse=true;
  const fail=vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:backing.getItem.bind(backing),setItem:(key:string,raw:string)=>{if(key===reviewKey&&refuse)throw new Error("first clear refused");backing.setItem(key,raw);},removeItem:backing.removeItem.bind(backing)} as Storage);
  await click(button(setup.view.container,"Bring back the sent numbers to check"));await act(async()=>setup.view.root.unmount());roots.splice(roots.indexOf(setup.view.root),1);refuse=false;fail.mockRestore();
  const a=await mount(),b=await mount();await click(button(b.container,"Bring back the sent numbers to check"));await reviewAll(b.container);
  const formKey=countFormKey(workspace.actorUserId,scope),form=backing.getItem(formKey),reviews=backing.getItem(reviewKey),saved=readPhysicalJournal(backing,workspace.actorUserId,scope,"count");if(!saved.ok||!saved.journal)throw new Error("fixture");const key=countConflictArchiveKey(setup.different,saved.journal.request),archive=backing.getItem(key);let writes=0;
  const adapter=vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:backing.getItem.bind(backing),setItem:(key:string,raw:string)=>{writes++;backing.setItem(key,raw);},removeItem:(key:string)=>{writes++;backing.removeItem(key);}} as Storage);
  await click(button(a.container,"Bring back the sent numbers to check"));expect(writes).toBe(0);expect(backing.getItem(formKey)).toBe(form);expect(backing.getItem(reviewKey)).toBe(reviews);expect(backing.getItem(key)).toBe(archive);expect(setup.sent).toHaveLength(1);expect(b.container.textContent).toContain("2 of 2 checked");adapter.mockRestore();
 });
 it("does not adopt review-only changes after the displayed review token was captured",async()=>{
  const setup=await retained350Attempt(1,true),backing=window.localStorage,key=countReviewKey(setup.different),old=JSON.parse(backing.getItem(key)!);old.reviewed={};const changed=JSON.stringify(old,null,2);backing.setItem(key,changed);let writes=0;
  const adapter=vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:backing.getItem.bind(backing),setItem:(key:string,raw:string)=>{writes++;backing.setItem(key,raw);},removeItem:backing.removeItem.bind(backing)} as Storage);
  await click(button(setup.view.container,"Bring back the sent numbers to check"));expect(writes).toBe(0);expect(backing.getItem(key)).toBe(changed);expect(backing.getItem(countFormKey(workspace.actorUserId,scope))).toBe(setup.raw);expect(setup.sent).toHaveLength(1);adapter.mockRestore();
 });
});


it("preserves quota-failed count observations hidden/inert through a visibility check and blocks hidden retry storage writes", async () => {
  let resolve!: (response: Response) => void, checking = false;
  const normal = fetcher([], false);
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => checking && url.startsWith("/api/pilot/stock") ? new Promise<Response>(done => { resolve = done; }) : normal(url, init)));
  const saved = freshCountForm(workspace.actorUserId, { version: 1, kind: "count_session", sessionId: id(52), operationKey: id(53), scope, cutoff: "2026-10-13T12:00:00Z", bottles: [bottle], lots: [] });
  saveCountForm(localStorage, saved); const key = countFormKey(workspace.actorUserId, scope), original = localStorage.getItem(key);
  const { container } = await mount(); const input = container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
  const backing = window.localStorage, writes = vi.fn();
  vi.spyOn(window, "localStorage", "get").mockReturnValue({ getItem: backing.getItem.bind(backing), setItem: (entry: string, value: string) => { writes(entry); if (entry === key) throw new Error("quota"); backing.setItem(entry, value); }, removeItem: backing.removeItem.bind(backing) } as Storage);
  await type(input, "321"); expect(input.value).toBe("321"); const retry = button(container, "Try saving again"); writes.mockClear();
  checking = true;
  await act(async () => window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })));
  expect(input.closest("[hidden][inert][aria-hidden='true']")).not.toBeNull();
  await click(retry); expect(writes).not.toHaveBeenCalled(); expect(backing.getItem(key)).toBe(original);
  await act(async () => resolve(Response.json({ ...workspace, scope: { ...scope } })));
  expect(container.querySelector('input[inputmode="numeric"]')).toBe(input); expect(input.value).toBe("321"); expect(input.closest("[hidden]")).toBeNull();
  expect(container.textContent).toContain("This device couldn’t save that number"); expect(backing.getItem(key)).toBe(original);
});

/** The same account and venue open in two windows that share this device's storage. */
async function twoWindows(sent: string[], loseAck = true) {
  vi.stubGlobal("fetch", fetcher(sent, loseAck));
  const a = await mount(); await click(button(a.container, "Start counting (2 lines)"));
  await type(a.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!, "350"); await reviewAll(a.container);
  return { a, b: await mount() };
}
describe("a second window beside a count that is waiting for its answer", () => {
  it("cannot discard the count window A sent and lost the answer to", async () => {
    const sent: string[] = [], { a, b } = await twoWindows(sent);
    await click(button(a.container, "Record count")); expect(sent).toHaveLength(1);
    const before = localStorage.getItem(countFormKey(workspace.actorUserId, scope));
    await click(button(b.container, "Discard this count and start over"));
    expect(localStorage.getItem(countFormKey(workspace.actorUserId, scope))).toBe(before);
    expect(b.container.textContent).toContain("another tab");
    await click(button(a.container, "Check and send again")); expect(sent).toHaveLength(2);
  });
  it("cannot untick the plan review of a count that window A started and lost the answer to", async () => {
    const base = fetcher([], false);
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST" && JSON.parse(String(init.body)).action === "begin_count") throw new Error("lost answer");
      return base(url, init);
    }));
    const a = await mount(), reviewBox = (view: { container: ParentNode }) => view.container.querySelector<HTMLInputElement>('input[data-count-slice-review]')!;
    await click(reviewBox(a)); const b = await mount();
    await click(button(a.container, "Start counting (2 lines)"));
    expect(readPhysicalJournal(localStorage, workspace.actorUserId, scope, "count")).toMatchObject({ ok: true, journal: { status: "uncertain" } });
    await click(reviewBox(b));
    const plan = readCountPlan(localStorage, workspace.actorUserId, scope).plan!;
    expect(plan.slices[0].reviewed).toBe(true);
    await click(button(a.container, "Check and send again"));
    expect(readPhysicalJournal(localStorage, workspace.actorUserId, scope, "count")).toMatchObject({ ok: true, journal: { status: "uncertain" } });
  });
});

describe("a count that started while stock could not be read afterwards", () => {
  it("offers a refresh and opens the form from the confirmed start once stock loads", async () => {
    const base = fetcher([], false); let down = false;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { const answer = await base(url, init); down = true; return answer; }
      return down ? new Response("", { status: 503 }) : base(url, init);
    }));
    const view = await mount(); await click(button(view.container, "Start counting (2 lines)"));
    expect(view.container.querySelector('input[inputmode="numeric"]')).toBeNull();
    down = false; await click(button(view.container, "Refresh stock"));
    expect(view.container.querySelector('input[inputmode="numeric"]')).not.toBeNull();
  });
});

describe("numbers that could not be saved here while another window saved its own", () => {
  it("lets this window give up its copy and open the saved one, so Count can be left", async () => {
    let full = false; const backing = window.localStorage, formKey = countFormKey(workspace.actorUserId, scope);
    const wrapped = { getItem: (key: string) => backing.getItem(key), removeItem: (key: string) => backing.removeItem(key), key: (index: number) => backing.key(index),
      get length() { return backing.length; }, clear: () => backing.clear(),
      setItem: (key: string, value: string) => { if (full && key === formKey) throw new Error("full"); backing.setItem(key, value); } };
    vi.spyOn(window, "localStorage", "get").mockReturnValue(wrapped as Storage);
    vi.stubGlobal("fetch", fetcher([], false));
    const a = await mount(); await click(button(a.container, "Start counting (2 lines)"));
    const field = (view: { container: ParentNode }) => view.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    full = true; await type(field(a), "350");
    const b = await mount(); full = false; await type(field(b), "300");
    await click(button(a.container, "Try saving again"));
    expect(field(a).value).toBe("350"); expect(readCountForm(localStorage, workspace.actorUserId, scope)!.openTargets[bottle.bottleId]).toBe("300");
    await click(button(a.container, "Discard my unsaved numbers and open the saved count"));
    expect(field(a).value).toBe("300");
    expect([...a.container.querySelectorAll("button")].some(item => item.textContent === "Try saving again")).toBe(false);
    const leave = new Event("terroir:workspace-navigation", { cancelable: true }); window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(false);
    expect(readCountForm(localStorage, workspace.actorUserId, scope)!.openTargets[bottle.bottleId]).toBe("300");
  });
  it("cannot open and edit the saved count when another window already sent it", async () => {
    let full = false; const backing = window.localStorage, formKey = countFormKey(workspace.actorUserId, scope), sent: string[] = [];
    const wrapped = { getItem: (key: string) => backing.getItem(key), removeItem: (key: string) => backing.removeItem(key), key: (index: number) => backing.key(index),
      get length() { return backing.length; }, clear: () => backing.clear(),
      setItem: (key: string, value: string) => { if (full && key === formKey) throw new Error("full"); backing.setItem(key, value); } };
    vi.spyOn(window, "localStorage", "get").mockReturnValue(wrapped as Storage);
    vi.stubGlobal("fetch", fetcher(sent, true));
    const a = await mount(); await click(button(a.container, "Start counting (2 lines)"));
    const field = (view: { container: ParentNode }) => view.container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
    const b = await mount(); full = true; await type(field(b), "111"); full = false;
    await type(field(a), "350"); await reviewAll(a.container); await click(button(a.container, "Record count")); expect(sent).toHaveLength(1);
    const before = localStorage.getItem(formKey);
    await click(button(b.container, "Discard my unsaved numbers and open the saved count"));
    expect(b.container.textContent).toContain("another tab");
    await type(field(b), "222"); expect(localStorage.getItem(formKey)).toBe(before);
    await click(button(a.container, "Check and send again")); expect(sent).toHaveLength(2);
  });
});

