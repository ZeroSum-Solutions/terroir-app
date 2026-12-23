import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bottle as openBottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { physicalRecoveryKey } from "@/domains/custody/physical-recovery";
import { canonicalPhysicalRequest, physicalRequestSchema } from "@/domains/custody/physical-request";
import { readServiceForm, saveServiceForm, serviceFormKey } from "@/domains/custody/service-form";
import { canonicalDisposalPayload, previewDisposalCommand } from "@/domains/custody/write-off";
import { POST } from "@/app/api/pilot/service/route";
import { ServiceClient } from "./service-client";
import { VenueAccessProvider } from "./venue-access";

const ledgerCall = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: ledgerCall }) }));
vi.mock("@/lib/pilot/scope-context", () => ({ NO_STORE: { "Cache-Control": "no-store" }, pilotJson: (message: string, status: number) => Response.json({ message }, { status }),
  resolvePilotScope: async () => ({ kind: "resolved", actorUserId: id(90), actorId: scope.actorId, context: { businessId: scope.tenantId, venueId: scope.venueId, businessName: "A", venueName: "A" } }) }));
vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const { children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, animate: _animate, transition: _transition, whileTap: _tap, ...dom } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});

const sealed = { ...openBottle, status: "sealed" as const, remainingMl: 750, stateVersion: 1 };
const other = { ...sealed, bottleId: id(7) };
type Bottle = Omit<typeof sealed, "status"> & { status: "sealed" | "open" | "closed" };
/** The stock and the ledger behind the page. A used key gets its first answer back, as migration 0176 does. */
let stock: Bottle[], place: string, ledger: Map<string, string>, bodies: string[], answer: "arrives" | "lost" | "stale" | "route", stockAnswers: boolean;
let root: Root, container: HTMLDivElement;

async function server(url: string, init?: RequestInit): Promise<Response> {
  if (init?.method === "POST") {
    const body = String(init.body); bodies.push(body);
    const request = physicalRequestSchema.parse(JSON.parse(body));
    if (request.action !== "write_off") throw new Error("fixture");
    const command = request.command, before = { ...sealed, bottleId: command.bottleId }, replayed = ledger.has(request.operationKey);
    if (answer === "route") return POST(new Request(`http://localhost${url}`, { method: "POST", body }));
    if (answer === "stale") return Response.json({ code: "PHYSICAL_STALE_STATE" }, { status: 409 });
    const postState = previewDisposalCommand(command, before, scope);
    if (!replayed) { ledger.set(request.operationKey, body); stock = stock.map(row => row.bottleId === command.bottleId ? postState : row); }
    if (answer === "lost") throw new Error("lost answer");
    return Response.json({ actorUserId: id(90), scope, operationKey: request.operationKey, canonicalRequest: canonicalPhysicalRequest(request),
      receipt: { version: 1, kind: "bottle_disposal", ...scope, operationKey: request.operationKey, canonicalPayload: canonicalDisposalPayload(command), eventId: id(21), postState, replayed } });
  }
  if (url.startsWith("/api/pilot/workspaces")) return Response.json({ contexts: [] });
  if (!url.startsWith("/api/pilot/stock")) return new Response("{}", { status: 503 });
  if (!stockAnswers) return new Response("{}", { status: 503 });
  const named = new URL(url, "http://localhost").searchParams.getAll("bottleId");
  return Response.json({ actorUserId: id(90), scope, context: { businessName: "Business A", venueName: "Venue A" }, lots: [],
    bottles: stock.filter(row => row.status !== "closed" || named.includes(row.bottleId)).map(row => ({ bottle: row, custodyLocationId: place === "Bin A5" ? id(15) : id(25), locationLabel: place,
      identity: { wineId: row.wineId, packageId: id(16), producerName: "Producer", wineName: "Rosé", vintageKind: "year", vintageYear: 2021, volumeMl: 750 } })) });
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); stock = [sealed, other]; place = "Bin A5"; ledger = new Map(); bodies = []; answer = "arrives"; stockAnswers = true;
  vi.stubGlobal("fetch", vi.fn(server));
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true, media: "", onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const mount = () => act(async () => root.render(<ServiceClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} />));
const reload = async () => { await act(async () => root.unmount()); root = createRoot(container); await mount(); };
const card = (bottleId = sealed.bottleId) => container.querySelector<HTMLElement>(`li[data-bottle-id="${bottleId}"]`)!;
const find = (text: string, within: ParentNode = container) => [...within.querySelectorAll("button")].find(item => item.textContent?.trim() === text);
const button = (text: string, within?: ParentNode) => { const found = find(text, within); if (!found) throw new Error(`Missing button ${text}`); return found; };
const press = (text: string, within?: ParentNode) => act(async () => button(text, within).click());
const field = <T extends HTMLElement>(tag: string) => card().querySelector<T>(`form ${tag}`)!;
const set = (element: HTMLElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
  element.dispatchEvent(new Event(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
});
const reason = (value: string) => set(field("select"), value);
const note = (value: string) => set(field("input"), value);
const lastEntry = () => container.querySelector('[aria-label="Last entry"]')!.textContent!;
const tellWindows = () => act(async () => { for (const key of Object.keys(localStorage)) window.dispatchEvent(new StorageEvent("storage", { key })); });
const stored = () => Object.fromEntries(Object.keys(localStorage).map(key => [key, localStorage.getItem(key)]));
/** While an entry has no answer, nothing on the page may say it wasn’t recorded, and nothing can be entered on its bottle. */
function expectUnanswered() {
  expect(container.textContent).not.toMatch(/not recorded|unsent|never sent|wasn’t sent|enter it again only/i);
  expect(card().textContent).toContain("It may already be recorded, so don’t enter it again");
  for (const text of ["Open bottle", "Write off", "Sold whole", "Write off this bottle", "Record as sold whole"]) expect(find(text, card())).toBeUndefined();
  for (const item of container.querySelectorAll<HTMLButtonElement>("[data-disposal], [data-bottle-action]")) expect(item.disabled).toBe(true);
}

describe("choosing and confirming", () => {
  it("offers both beside Open on sealed bottles only, in a calmer tone and at 48 px", async () => {
    stock = [sealed, { ...other, status: "open", remainingMl: 400 }]; await mount();
    expect(card().querySelector('[data-bottle-action="open"]')!.getAttribute("data-tone")).toBe("primary");
    for (const kind of ["write_off", "sell_bottle"]) {
      const item = card().querySelector(`[data-disposal="${kind}"]`)!;
      expect(item.getAttribute("data-tone")).toBe("secondary"); expect(item.className).toContain("min-h-12");
      expect(item.getAttribute("aria-label")).toContain(`Rosé, Bin A5, bottle ${sealed.bottleId.slice(-6)}`);
    }
    expect(card(other.bottleId).querySelector("[data-disposal]")).toBeNull();
    await press("Pour", card(other.bottleId)); expect(card(other.bottleId).querySelector("form")).not.toBeNull(); expect(card(other.bottleId).querySelector("[data-disposal]")).toBeNull();
    await press("Write off", card()); await press("Cancel", card());
    expect(button("Open bottle", card()).getAttribute("data-tone")).toBe("primary"); expect(button("Write off", card()).getAttribute("data-tone")).toBe("secondary");
  });
  it("names the wine, vintage, place and bottle, says it can't be undone here, and takes the focus", async () => {
    await mount(); await press("Write off", card());
    const step = card().querySelector("form")!;
    expect([...step.querySelectorAll("dd")].map(item => item.textContent)).toEqual(["Rosé", "2021", "Bin A5", sealed.bottleId.slice(-6)]);
    expect(step.textContent).toContain("It can’t be undone here. If it turns out to be wrong, a stock count can correct how many bottles are on hand. The loss stays in the history.");
    expect(document.activeElement?.textContent).toBe("Write off this sealed bottle?");
    expect(find("Open bottle", card())).toBeUndefined(); expect(bodies).toEqual([]);
  });
  it("needs a reason, and words for Other; otherwise the note is optional and an empty one is sent as none", async () => {
    await mount(); await press("Write off", card());
    expect(button("Write off this bottle").disabled).toBe(true); expect(card().textContent).toContain("Choose a reason first.");
    await reason("other"); await note("   ");
    expect(button("Write off this bottle").disabled).toBe(true); expect(card().textContent).toContain("Say what happened first.");
    await act(async () => card().querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))); expect(bodies).toEqual([]);
    await note(" Label torn "); expect(button("Write off this bottle").disabled).toBe(false);
    await reason("broken"); await note("  "); await press("Write off this bottle");
    expect(JSON.parse(bodies[0])).toMatchObject({ action: "write_off", command: { kind: "write_off", reason: "broken", note: null, bottleId: sealed.bottleId, expectedVersion: 1 } });
  });
  it("sends the words given for Other", async () => {
    await mount(); await press("Write off", card()); await reason("other"); await note(" Label torn "); await press("Write off this bottle");
    expect(JSON.parse(bodies[0]).command).toMatchObject({ reason: "other", note: "Label torn" });
  });
  it.each([["a NUL", "drop\u0000x"], ["another control character", "drop\u0007x"], ["half an emoji", "drop\ud83dx"], ["only U+0085", "\u0085"]])("refuses a note with %s before anything is kept or sent", async (_what, words) => {
    await mount(); await press("Write off", card()); await reason("broken"); await note(words); const before = stored();
    await act(async () => card().querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(bodies).toEqual([]); expect(stored()).toEqual(before); expect(localStorage.getItem(physicalRecoveryKey(id(90), scope, "service"))).toBeNull();
    expect(card().textContent).toContain("The note has a character that can’t be saved. Clear the note and type it again."); expect(button("Write off this bottle").disabled).toBe(true);
  });
  it("refuses a note with nothing visible in it", async () => {
    await mount(); await press("Write off", card()); await reason("other"); await note("\u200b\u2060");
    expect(card().textContent).toContain("The note has nothing readable in it. Clear the note and type it again."); expect(button("Write off this bottle").disabled).toBe(true);
  });
  it.each(["Glissé, tombé à côté", "Dropped 🍷", "Shelf\ttwo"])("still sends the ordinary note %s", async words => {
    await mount(); await press("Write off", card()); await reason("broken"); await note(words); await press("Write off this bottle");
    await vi.waitFor(() => expect(lastEntry()).toContain("Recorded.")); expect(JSON.parse(bodies[0]).command.note).toBe(words);
  });
  it("leaves nothing behind on Cancel, keeps an entry that was already there, and gives the focus back", async () => {
    await mount(); await press("Open bottle", card()); const before = stored();
    await press("Write off", card()); await reason("corked"); await press("Cancel", card());
    expect(stored()).toEqual(before); expect(bodies).toEqual([]); expect(document.activeElement).toBe(button("Write off", card()));
    expect(button("Open bottle", card()).getAttribute("aria-pressed")).toBe("true");
    await press("Write off", card()); expect(field<HTMLSelectElement>("select").value).toBe("");
  });
  it("forgets the choice when another bottle is picked", async () => {
    await mount(); await press("Write off", card()); await reason("broken"); await press("History", card(other.bottleId)); await press("History", card());
    expect(find("Write off this bottle")).toBeUndefined(); expect(find("Write off", card())).toBeDefined();
  });
  it("keeps the choice off the device: a reload before sending forgets it and says nothing about it", async () => {
    await mount(); await press("Write off", card()); await reason("corked");
    expect(JSON.stringify(stored())).not.toMatch(/corked|write_off/); await reload();
    expect(find("Write off this bottle")).toBeUndefined(); expect(lastEntry()).toBe(""); expect(container.textContent).not.toContain("Not recorded");
  });
});

describe("sending", () => {
  it.each([["Write off", "Write off this bottle", "Rosé written off: broken. Recorded.", "This bottle is written off: broken. If that’s wrong, a stock count can correct how many bottles are on hand. The loss stays in the history."],
    ["Sold whole", "Record as sold whole", "Rosé sold whole. Recorded.", "This bottle is recorded as sold whole. If that’s wrong, a stock count can correct how many bottles are on hand. The sale stays in the history."]])("records %s once on a double tap, names the bottle after it is finished, and offers no undo", async (choice, send, said, onCard) => {
    await mount(); await press(choice, card()); if (choice === "Write off") await reason("broken");
    const step = card().querySelector("form")!;
    await act(async () => { for (let tap = 0; tap < 2; tap++) step.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await vi.waitFor(() => expect(lastEntry()).toBe(said));
    expect(bodies).toHaveLength(1); expect(ledger.size).toBe(1);
    expect(container.querySelector('[aria-label="Finished bottle"]')!.textContent).toContain(onCard);
    expect(document.activeElement?.closest('[aria-label="Last entry"]')).not.toBeNull();
    expect(container.textContent).not.toMatch(/Undo last/); expect(find("Write off", card())).toBeUndefined();
    await reload(); expect(lastEntry()).toContain("Rosé"); expect(card().textContent).toContain(onCard);
  });
  it.each(["before", "after"])("sends the identical body again after a lost answer and a reload, with stock read from %s it was recorded", async when => {
    await mount(); await press("Write off", card()); await reason("spilled"); await note("Dropped"); answer = "lost";
    await press("Write off this bottle"); expect(ledger.size).toBe(1); expectUnanswered();
    const recorded = stock; if (when === "before") stock = [sealed, other];
    await reload(); expectUnanswered(); expect(lastEntry()).toContain("Waiting for confirmation"); expect(card().textContent).toContain("Rosé");
    stock = recorded; answer = "arrives"; await press("Check and send again");
    await vi.waitFor(() => expect(lastEntry()).toContain("Rosé written off: spilled"));
    expect(bodies).toHaveLength(2); expect(bodies[1]).toBe(bodies[0]); expect(ledger.size).toBe(1);
    expect(container.textContent).not.toMatch(/not recorded/i);
  });
  it("says nothing false about an Open entry left on the bottle, sent or answered, and clears it with Done", async () => {
    await mount(); await press("Open bottle", card()); await press("Sold whole", card()); answer = "lost"; await press("Record as sold whole");
    expectUnanswered(); await reload(); expectUnanswered();
    answer = "arrives"; await press("Check and send again"); await vi.waitFor(() => expect(lastEntry()).toContain("sold whole"));
    expect(card().textContent).not.toContain("This bottle changed since"); await press("Done", card());
    expect(readServiceForm(localStorage, id(90), scope)!.forms).toEqual({}); expect(card().textContent).toContain("recorded as sold whole");
  });
  it("calls that Open entry never sent, not unrecorded, where only the kept entries show it", async () => {
    await mount(); await press("Open bottle", card()); await press("Sold whole", card()); answer = "lost"; await press("Record as sold whole");
    const form = readServiceForm(localStorage, id(90), scope)!;
    saveServiceForm(localStorage, { ...form, selectedId: other.bottleId }); await reload();
    const kept = container.querySelector('[aria-label="Entries kept on this device"]')!.textContent!;
    expect(kept).toContain("Open bottle · never sent"); expect(kept).not.toMatch(/not recorded/i);
  });
  it("says a refused entry was not recorded, and offers the bottle again once it is discarded", async () => {
    await mount(); await press("Write off", card()); await reason("broken"); answer = "stale"; await press("Write off this bottle");
    expect(lastEntry()).toContain("Not recorded: stock changed"); expect(ledger.size).toBe(0);
    expect(card().textContent).not.toMatch(/written off|may already be recorded/);
    await press("Discard and reload stock"); expect(button("Write off", card()).disabled).toBe(false);
  });
  it("can be discarded, and Service used again, when the ledger says the bottle can't be written off", async () => {
    await mount(); await press("Write off", card()); await reason("broken"); answer = "route"; ledgerCall.mockResolvedValue({ data: null, error: { message: "WRITE_OFF_UNAVAILABLE" } });
    await press("Write off this bottle"); await vi.waitFor(() => expect(find("Discard and reload stock")).toBeDefined()); expect(ledgerCall).toHaveBeenCalledOnce();
    await press("Discard and reload stock"); expect(localStorage.getItem(physicalRecoveryKey(id(90), scope, "service"))).toBeNull();
    for (const text of ["Open bottle", "Write off", "Sold whole"]) expect(button(text, card()).disabled).toBe(false);
  });
  it("leaves another bottle its own actions after a write-off", async () => {
    await mount(); await press("Write off", card()); await reason("broken"); await press("Write off this bottle"); await vi.waitFor(() => expect(lastEntry()).toContain("Recorded."));
    await press("History", card(other.bottleId)); expect(card(other.bottleId).textContent).not.toContain("written off");
    for (const text of ["Open bottle", "Write off", "Sold whole"]) expect(button(text, card(other.bottleId)).disabled).toBe(false);
  });
  it("says to refresh stock when it was recorded but stock couldn't be read again", async () => {
    await mount(); await press("Write off", card()); await reason("broken"); const answers = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => { const reply = await answers(url, init); if (init?.method === "POST") stockAnswers = false; return reply; });
    await press("Write off this bottle"); await vi.waitFor(() => expect(lastEntry()).toContain("Recorded."));
    expect(card().textContent).toContain("This bottle is written off: broken. Refresh stock to see it leave the sealed bottles.");
  });
  it("still names the finished bottle in the last entry once another bottle is chosen", async () => {
    await mount(); await press("Sold whole", card()); await press("Record as sold whole"); await vi.waitFor(() => expect(lastEntry()).toContain("sold whole"));
    saveServiceForm(localStorage, { ...readServiceForm(localStorage, id(90), scope)!, selectedId: other.bottleId }); await reload();
    expect(lastEntry()).toContain("Rosé sold whole");
  });
  it("marks losses that were loaded before it as behind", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.startsWith("/api/pilot/service/losses")) return server(url, init);
      const query = new URL(url, "http://localhost").searchParams;
      return Response.json({ version: 1, actorUserId: id(90), scope, from: query.get("from"), to: query.get("to"), entryCount: 0, totals: [], entries: [], truncated: false });
    }));
    const losses = () => [...container.querySelectorAll("details")].find(item => item.querySelector("summary")?.textContent?.startsWith("Losses and comps"))!.textContent;
    await mount(); await press("Today"); expect(losses()).not.toContain("out of date");
    await press("Write off", card()); await reason("broken"); await press("Write off this bottle");
    await vi.waitFor(() => expect(losses()).toContain("may be out of date"));
  });
});

describe("when it may not be sent", () => {
  it.each(["the bottle was opened", "the bottle was moved", "the bottle was moved away and back"])("stops a choice once %s elsewhere", async what => {
    await mount(); await press("Write off", card()); await reason("broken");
    if (what === "the bottle was moved") place = "Bin B1"; else if (what.endsWith("back")) stock = [{ ...sealed, stateVersion: 3 }, other]; else stock = [{ ...sealed, status: "open", stateVersion: 2 }, other];
    await press("Refresh stock"); await vi.waitFor(() => expect(card().textContent).toContain("This bottle changed since you chose this"));
    expect(button("Write off this bottle").disabled).toBe(true); expect(card().querySelector("dl")!.textContent).toContain("Bin A5");
    await act(async () => card().querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))); expect(bodies).toEqual([]);
    await press("Cancel", card()); expect(find("Write off this bottle")).toBeUndefined(); expect(card().contains(document.activeElement)).toBe(true);
  });
  it("shows another window's unanswered entry for the bottle in place of the choice", async () => {
    await mount(); await press("Write off", card()); await reason("broken"); await press("Cancel", card());
    await press("Sold whole", card()); answer = "lost"; await press("Record as sold whole");
    const journal = localStorage.getItem(physicalRecoveryKey(id(90), scope, "service"))!;
    localStorage.removeItem(physicalRecoveryKey(id(90), scope, "service")); stock = [sealed, other]; await reload();
    await press("Write off", card()); await reason("broken");
    localStorage.setItem(physicalRecoveryKey(id(90), scope, "service"), journal); await tellWindows();
    expectUnanswered(); expect(bodies).toHaveLength(1);
  });
  it("clears the choice, and says so, when another window changes the saved entries", async () => {
    await mount(); await press("Write off", card()); await reason("broken");
    saveServiceForm(localStorage, { version: 1, actorUserId: id(90), scope, selectedId: other.bottleId, forms: {} }); await tellWindows();
    expect(find("Write off this bottle")).toBeUndefined(); expect(container.textContent).toContain("so the choice here was cleared. It wasn’t sent.");
    saveServiceForm(localStorage, { version: 1, actorUserId: id(90), scope, selectedId: sealed.bottleId, forms: {} }); await tellWindows();
    expect(find("Write off this bottle")).toBeUndefined(); expect(button("Write off", card())).toBeDefined();
  });
  it("refuses to send over a record another window has just changed", async () => {
    await mount(); await press("Write off", card()); await reason("broken");
    localStorage.setItem(serviceFormKey(id(90), scope), JSON.stringify({ version: 1, actorUserId: id(90), scope, selectedId: null, forms: {} }));
    await press("Write off this bottle"); expect(bodies).toEqual([]); expect(card().textContent).toContain("Something changed in another tab");
    await note("Dropped"); expect(container.textContent).not.toContain("Something changed in another tab");
  });
  it("can't be sent while stock is refreshing or out of date, but can be cancelled", async () => {
    await mount(); await press("Write off", card()); await reason("broken"); stockAnswers = false; await press("Refresh stock");
    expect(button("Write off this bottle").disabled).toBe(true);
    await act(async () => card().querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))); expect(bodies).toEqual([]);
    await press("Cancel", card()); expect(find("Write off this bottle")).toBeUndefined(); expect(button("Write off", card()).disabled).toBe(true);
  });
  it("is not offered without Service access", async () => {
    await act(async () => root.render(<VenueAccessProvider><ServiceClient initialScope={{ businessId: scope.tenantId, venueId: scope.venueId }} /></VenueAccessProvider>));
    await vi.waitFor(() => expect(container.textContent).toContain("record pours, waste, or open and close bottles here"));
    expect(container.querySelector("[data-disposal]")).toBeNull();
  });
});
