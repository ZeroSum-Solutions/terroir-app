import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope, secondBottle } from "@/domains/custody/fixtures.test-helper";
import { historyFixture } from "@/domains/custody/bottle-history.test-helper";
import type { BottleHistoryEvent } from "@/domains/custody/bottle-history";
import { canonicalServicePayload, previewServiceCommand, type PhysicalBottle } from "@/domains/custody/physical-command";
import { canonicalPhysicalRequest, physicalRequestSchema, type PhysicalRequest } from "@/domains/custody/physical-request";
import { canonicalDisposalPayload, canonicalPourCompPayload, COMP_REASONS, previewDisposalCommand, WRITE_OFF_REASONS } from "@/domains/custody/write-off";
import { ServiceClient } from "../service-client";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, onLayoutAnimationComplete: _complete,
      animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});
const sealed: PhysicalBottle = { ...secondBottle, status: "sealed", remainingMl: secondBottle.capturedCapacityMl };
/** Requests so far, so a test can wait until the screen has stopped asking instead of for a fixed time. */
const calls = { count: 0 };
type Reply = "ok" | "lost" | "never-arrived" | { code: string };
/** The database's part: one stock, one record per operation key, one comp per pour. */
function server(replies: Reply[] = []) {
  const stock = new Map<string, PhysicalBottle>([[bottle.bottleId, bottle], [sealed.bottleId, sealed]]);
  const receipts = new Map<string, unknown>(), sent: PhysicalRequest[] = [], bodies: string[] = [], events: BottleHistoryEvent[] = [], comps: string[] = [];
  const live = { failStock: false };
  calls.count = 0;
  const identity = (row: PhysicalBottle) => ({ wineId: row.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine", vintageKind: "year", vintageYear: 2021, volumeMl: row.capturedCapacityMl });
  function commit(request: PhysicalRequest) {
    const base = { version: 1, ...scope, operationKey: request.operationKey }, eventId = id(300 + receipts.size);
    if (request.action === "comp") {
      comps.push(request.command.pourEventId);
      return { ...base, kind: "pour_comp", canonicalPayload: canonicalPourCompPayload(request.command), compId: eventId, pourEventId: request.command.pourEventId, stockEffect: "none", replayed: false };
    }
    if (request.action !== "service" && request.action !== "write_off") throw new Error("fixture");
    const before = stock.get(request.command.bottleId)!;
    const postState = request.action === "service" ? previewServiceCommand(request.command, before, scope) : previewDisposalCommand(request.command, before, scope);
    stock.set(before.bottleId, postState);
    const at = `2026-10-14T12:00:00.${String(receipts.size + 1).padStart(6, "0")}Z`, kind = request.command.kind === "sell_bottle" ? "pour" : request.command.kind;
    const undone = "reversalOfOperationKey" in request.command ? request.command.reversalOfOperationKey : null;
    events.push({ eventId, operationKey: request.operationKey, bottleId: before.bottleId, lotId: before.lotId, custodyLocationId: id(15), actorRef: scope.actorId, kind, occurredAt: at, recordedAt: at,
      before, after: postState, reversesEventId: events.find(event => event.operationKey === undone)?.eventId ?? null });
    return request.action === "service" ? { ...base, kind: "physical_service", canonicalPayload: canonicalServicePayload(request.command), eventId, replayed: false, postState }
      : { ...base, kind: "bottle_disposal", canonicalPayload: canonicalDisposalPayload(request.command), eventId, postState, replayed: false };
  }
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    calls.count++;
    if (init?.method === "POST") {
      const request = physicalRequestSchema.parse(JSON.parse(String(init.body))), reply = replies.shift() ?? "ok";
      sent.push(request); bodies.push(String(init.body));
      if (reply === "never-arrived") throw new Error("network");
      if (typeof reply === "object") return Response.json(reply, { status: 409 });
      if (!receipts.has(request.operationKey)) receipts.set(request.operationKey, commit(request));
      if (reply === "lost") throw new Error("lost ack");
      return Response.json({ actorUserId: request.actorUserId, scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request), receipt: receipts.get(request.operationKey) });
    }
    const observation = { startedAt: "2026-10-16T12:00:00.000Z", completedAt: "2026-10-16T12:00:01.000Z", consistency: "multiquery" };
    if (url.startsWith("/api/pilot/physical/history/bottles")) return Response.json({ version: 1, actorUserId: id(90), scope, after: null, nextAfter: null, observation,
      bottles: [...stock.values()].map(row => ({ bottleId: row.bottleId, lotId: row.lotId, custodyLocationId: id(15), status: row.status, retired: false, identity: identity(row) })).sort((a, b) => a.bottleId < b.bottleId ? -1 : 1) });
    if (url.startsWith("/api/pilot/physical/history")) {
      const chosen = new URL(url, "http://localhost").searchParams.get("bottleId")!;
      return Response.json(historyFixture({ bottle: stock.get(chosen)!, events: events.filter(event => event.bottleId === chosen) }));
    }
    if (live.failStock) return new Response("", { status: 503 });
    const named = new URL(url, "http://localhost").searchParams.getAll("bottleId");
    return Response.json({ actorUserId: id(90), scope, context: { businessName: "Business A", venueName: "Venue A" }, lots: [],
      bottles: [...stock.values()].filter(row => row.status !== "closed" || named.includes(row.bottleId)).map(row => ({ bottle: row, custodyLocationId: id(15), locationLabel: "Bin A5", identity: identity(row) })) });
  });
  vi.stubGlobal("fetch", fetch);
  return { sent, bodies, stock, comps, events, live };
}
const roots: Root[] = [];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear();
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
});
async function leave() { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; }
afterEach(async () => { await leave(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function mount() {
  const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<ServiceClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />));
  const buttons = () => [...container.querySelectorAll<HTMLButtonElement>("button")];
  const find = (text: string) => buttons().find(item => item.textContent?.trim() === text);
  const settle = async () => {
    for (let quiet = 0, seen = "", turns = 0; quiet < 5; turns++) {
      if (turns > 400) throw new Error(`The screen never settled: ${container.textContent}`);
      await act(async () => { await new Promise(done => setTimeout(done, 5)); });
      const now = `${calls.count}:${container.innerHTML}`, busy = /Sending…|Refreshing stock|Marking it as on the house…|Loading/.test(container.textContent ?? "") || !!container.querySelector('[aria-busy="true"]');
      quiet = now === seen && !busy ? quiet + 1 : 0; seen = now;
    }
  };
  const card = (bottleId: string) => container.querySelector<HTMLElement>(`li[data-bottle-id="${bottleId}"]`)!;
  return { container, find, card, settle, text: () => container.textContent!,
    press: async (text: string) => { const found = find(text); if (!found) throw new Error(`Missing ${text}`); await act(async () => found.click()); await settle(); },
    pressIn: async (bottleId: string, text: string) => { const found = [...card(bottleId).querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === text); if (!found) throw new Error(`Missing ${text} on card`); await act(async () => found.click()); await settle(); },
    quick: async (bottleId: string, kind: string) => { await act(async () => container.querySelector<HTMLButtonElement>(`[data-bottle-id="${bottleId}"] [data-bottle-action="${kind}"]`)!.click()); },
    type: async (label: string, value: string) => { const input = [...container.querySelectorAll("form label")].find(item => item.textContent?.startsWith(label))!.querySelector("input")!;
      await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); }); } };
}
type Screen = Awaited<ReturnType<typeof mount>>;
async function pourFor(screen: Screen, who: string, note = "") {
  await screen.quick(bottle.bottleId, "pour"); await screen.type("Amount poured", "125"); await screen.press(who);
  if (note) await screen.type(who === "Other" ? "What happened?" : "Note", note);
}
async function undoFirst(screen: Screen, name: string) {
  await screen.press(name); await act(async () => screen.container.querySelector<HTMLInputElement>('[aria-label="Check the undo"] input')!.click()); await screen.press(`Put ${name.includes("sale") ? sealed.capturedCapacityMl : bottle.remainingMl} ml back`);
}

describe("broken or bad", () => {
  it.each(WRITE_OFF_REASONS)("records %s from an open bottle with the reason first and one confirm", async reason => {
    const { sent } = server(), screen = await mount();
    await screen.quick(bottle.bottleId, "write_off"); expect(screen.find("Take this bottle out of stock")).toBeUndefined();
    await screen.press(reason[0].toUpperCase() + reason.slice(1));
    const confirm = screen.find("Take this bottle out of stock")!; expect(confirm.className).toContain("min-h-11");
    if (reason === "other") { expect(confirm.disabled).toBe(true); await screen.type("What happened?", "   "); expect(confirm.disabled).toBe(true); await screen.type("What happened?", " Label gone "); }
    expect(sent).toHaveLength(0); await screen.press("Take this bottle out of stock");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ action: "write_off", command: { kind: "write_off", reason, note: reason === "other" ? "Label gone" : null, bottleId: bottle.bottleId, expectedVersion: bottle.stateVersion, expectedRemainingMl: bottle.remainingMl } });
    expect(screen.text()).toContain("Wine written off. Recorded."); expect(screen.card(bottle.bottleId).textContent).toContain("Finished");
  });
  it("sends exactly the same request again after a lost answer, and says it may already be recorded", async () => {
    const { sent, bodies, events } = server(["lost"]), screen = await mount();
    await screen.quick(sealed.bottleId, "write_off"); await screen.press("Broken"); await screen.press("Take this bottle out of stock");
    expect(screen.text()).toContain("It may already be recorded"); expect(screen.text()).not.toContain("Not recorded yet");
    await screen.press("Check and send again"); expect(sent).toHaveLength(2); expect(bodies[1]).toBe(bodies[0]); expect(events).toHaveLength(1);
    expect(screen.text()).toContain("Wine written off. Recorded.");
  });
  it("keeps an unsent reason across a reload, and drops it when another action is chosen", async () => {
    const { sent } = server(); let screen = await mount();
    await screen.quick(bottle.bottleId, "write_off"); await screen.press("Corked"); await leave(); screen = await mount();
    expect(screen.find("Corked")!.getAttribute("aria-pressed")).toBe("true");
    await screen.pressIn(bottle.bottleId, "Waste"); await screen.pressIn(bottle.bottleId, "Broken or bad"); expect(screen.find("Corked")!.getAttribute("aria-pressed")).toBe("false"); expect(sent).toHaveLength(0);
  });
});

describe("sold the whole bottle", () => {
  it("is offered on a sealed bottle only, and takes one confirm", async () => {
    const { sent } = server(), screen = await mount();
    expect(screen.card(bottle.bottleId).querySelector('[data-bottle-action="sell_bottle"]')).toBeNull();
    await screen.quick(sealed.bottleId, "sell_bottle"); expect(sent).toHaveLength(0); await screen.press("Record bottle sold");
    expect(sent).toHaveLength(1); expect(sent[0]).toMatchObject({ action: "write_off", command: { kind: "sell_bottle", bottleId: sealed.bottleId } }); expect(screen.text()).toContain("Whole bottle of Wine sold. Recorded.");
  });
});

describe("undo from history", () => {
  it.each([["sale", sealed, "Undo whole-bottle sale", "sealed"], ["write-off", bottle, "Undo write-off", "open"]] as const)("puts a %s back from the bottle's own card", async (_name, start, undo, status) => {
    const { sent, stock } = server(), screen = await mount();
    if (status === "sealed") { await screen.quick(start.bottleId, "sell_bottle"); await screen.press("Record bottle sold"); }
    else { await screen.quick(start.bottleId, "write_off"); await screen.press("Spoiled"); await screen.press("Take this bottle out of stock"); }
    await screen.press("Done"); await screen.press("Bottle history"); await undoFirst(screen, undo);
    expect(sent[1]).toMatchObject({ action: "write_off", command: { kind: "undo", restoreStatus: status, reversalOfOperationKey: sent[0].operationKey, confirmsSameBottlePresent: true } });
    expect(stock.get(start.bottleId)).toMatchObject({ status, remainingMl: start.remainingMl });
  });
  it("finds a finished bottle again after another one was chosen", async () => {
    const { sent } = server(), screen = await mount();
    await screen.quick(sealed.bottleId, "sell_bottle"); await screen.press("Record bottle sold"); await screen.press("Done"); await screen.quick(bottle.bottleId, "history"); await screen.settle();
    expect(screen.card(sealed.bottleId)).toBeNull();
    await screen.press("Past bottles and their history"); await screen.press("Open in Service");
    expect(screen.card(sealed.bottleId).textContent).toContain("Finished"); await undoFirst(screen, "Undo whole-bottle sale");
    expect(sent.at(-1)).toMatchObject({ action: "write_off", command: { kind: "undo", bottleId: sealed.bottleId } });
  });
});

describe("on the house", () => {
  it.each(COMP_REASONS)("records the pour, then marks that pour for %s, from one confirm", async reason => {
    const { sent, comps, events } = server(), screen = await mount();
    await pourFor(screen, reason[0].toUpperCase() + reason.slice(1));
    if (reason === "other") { expect(screen.find("Record pour on the house")!.disabled).toBe(true); await screen.type("What happened?", "Birthday"); }
    await screen.press("Record pour on the house"); await screen.settle();
    expect(sent.map(request => request.action)).toEqual(["service", "comp"]); expect(comps).toEqual([events[0].eventId]);
    expect(sent[1].command).toMatchObject({ kind: "comp", reason, note: reason === "other" ? "Birthday" : null, pourEventId: events[0].eventId, amountMl: 125 });
    expect(screen.text()).toContain("The pour is recorded and marked as on the house."); expect(screen.text()).toContain("recorded and marked as on the house");
    await screen.press("Done"); expect(screen.find("Done")).toBeUndefined(); expect(sent).toHaveLength(2);
  });
  it("sends only the pour when nothing is on the house", async () => {
    const { sent } = server(), screen = await mount(); await pourFor(screen, "Guest"); await screen.press("No"); await screen.press("Record pour"); expect(sent.map(request => request.action)).toEqual(["service"]);
  });
  it.each(["lost", "never-arrived"] as const)("says the pour is recorded when marking it was %s, and retries that same mark", async reply => {
    const { sent, bodies, comps, stock } = server(["ok", reply]); let screen = await mount();
    await pourFor(screen, "Staff"); await screen.press("Record pour on the house"); await screen.settle();
    expect(screen.text()).toContain("The pour of 125 ml is recorded."); expect(screen.text()).toContain("it won’t be marked twice");
    // Nothing offers the pour again, also after a reload, and no other bottle can take its place.
    await leave(); screen = await mount(); expect(sent).toHaveLength(2); expect(screen.find("Record pour on the house")).toBeUndefined(); expect(screen.text()).toContain("The pour of 125 ml is recorded.");
    await screen.press("Check and send again"); expect(sent).toHaveLength(3); expect(bodies[2]).toBe(bodies[1]); expect(comps).toHaveLength(1);
    expect(stock.get(bottle.bottleId)!.remainingMl).toBe(bottle.remainingMl - 125); expect(screen.text()).toContain("marked as on the house");
  });
  it("asks for the mark after the pour itself had to be checked", async () => {
    const { sent, bodies, comps } = server(["lost"]), screen = await mount(); await pourFor(screen, "Tasting"); await screen.press("Record pour on the house");
    expect(sent).toHaveLength(1); expect(screen.text()).toContain("may already be recorded"); await screen.press("Check and send again"); await screen.settle();
    // Checked again rather than confirmed in one go, so the person presses for the mark.
    expect(sent.map(request => request.action)).toEqual(["service", "service"]); expect(screen.text()).toContain("isn’t marked as on the house yet"); await screen.press("Mark as on the house");
    expect(sent.map(request => request.action)).toEqual(["service", "service", "comp"]); expect(bodies[1]).toBe(bodies[0]); expect(comps).toHaveLength(1);
  });
  it("never marks a pour by itself on a page opened later: the card asks, and other bottles wait", async () => {
    const { sent, live } = server(); let screen = await mount(); await pourFor(screen, "Guest"); live.failStock = true; await screen.press("Record pour on the house");
    // Stock couldn’t refresh, so the mark is held back; the card says so instead of claiming it is on its way.
    expect(sent).toHaveLength(1); expect(screen.text()).toContain("It isn’t marked as on the house yet (Guest). Stock couldn’t refresh. Press “Refresh stock” above, then mark it."); expect(screen.find("Mark as on the house")!.disabled).toBe(true);
    await leave(); live.failStock = false; screen = await mount(); await screen.settle();
    expect(sent).toHaveLength(1); expect(screen.text()).toContain("It isn’t marked as on the house yet (Guest).");
    await screen.quick(sealed.bottleId, "write_off"); expect(screen.text()).toContain("it isn’t settled whether it’s on the house"); expect(screen.find("Mark as on the house")).toBeDefined();
    await screen.press("Mark as on the house"); expect(sent.map(request => request.action)).toEqual(["service", "comp"]);
  });
  it("can be left as an ordinary pour", async () => {
    const { sent, live } = server(); let screen = await mount(); await pourFor(screen, "Guest"); live.failStock = true; await screen.press("Record pour on the house"); await leave(); live.failStock = false; screen = await mount();
    await screen.press("Leave as an ordinary pour"); expect(screen.find("Mark as on the house")).toBeUndefined(); expect(sent).toHaveLength(1); expect(screen.text()).toContain("125 ml poured from Wine");
  });
  it.each(["POUR_COMP_EXISTS", "POUR_COMP_UNAVAILABLE"])("keeps the pour recorded when marking it is refused with %s, and never offers it again", async code => {
    const { sent } = server(["ok", { code }]), screen = await mount(); await pourFor(screen, "Guest"); await screen.press("Record pour on the house"); await screen.settle();
    expect(screen.text()).toContain("The pour is recorded, but this didn’t mark it as on the house"); expect(screen.text()).not.toContain("Not recorded");
    await screen.press("Discard and reload stock"); expect(screen.text()).toContain("The pour is still in this bottle’s history"); expect(screen.text()).not.toContain("enter it again once it shows");
    expect(screen.find("Record pour on the house")).toBeUndefined(); expect(sent).toHaveLength(2);
  });
  it("marks nothing when the pour is refused", async () => {
    const { sent } = server([{ code: "PHYSICAL_STALE_STATE" }]), screen = await mount(); await pourFor(screen, "Guest"); await screen.press("Record pour on the house"); await screen.settle();
    expect(sent).toHaveLength(1); expect(screen.text()).toContain("Not recorded: stock changed"); expect(screen.text()).not.toContain("pour of 125 ml is recorded");
  });
});
