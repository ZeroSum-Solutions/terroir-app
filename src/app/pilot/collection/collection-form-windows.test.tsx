import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalCollectionRequest, collectionRequestSchema, type CollectionRequest, type CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { advanceCollectionOutcome, beginCollectionOperation, collectionStorageKey, readCollectionJournal } from "@/domains/pilot/collection/recovery";
import { CollectionClient } from "./collection-client";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement({ children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, animate: _animate, transition: _transition, whileTap: _tap, onLayoutAnimationComplete: _complete, ...dom }: Record<string, unknown>) { return createElement(tag, dom, children as ReactNode); };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});

const id = (n: number) => `00000000-0000-0000-0000-${n.toString().padStart(12, "0")}`;
const identity = { package_id: id(8), wine_id: id(9), producer_name: "Private Grower", wine_name: "Private Cuvée", vintage_kind: "year" as const, vintage_year: 2021, volume_ml: 750 };
const data: CollectionWorkspace = { actorUserId: id(1), scope: { actorId: id(2), tenantId: id(3) }, tenantName: "Private Cellar",
  locations: [{ id: id(6), name: "Cool room", parentId: null, kind: "personal_cellar" }, { id: id(16), name: "Warm room", parentId: null, kind: "personal_cellar" }],
  bottles: [{ id: id(5), lotId: id(7), locationId: id(6), stateVersion: 0, status: "sealed", remainingMl: 750, identity }], identities: [identity], photos: [] };
const base = collectionStorageKey(data.actorUserId, data.scope.tenantId, data.scope.actorId), formKey = `${base}:form`;
/** A form as the version before this one saved it. */
const oldForm = { producer: "", wine: "", vintage: "", volume: "750", source: "My label", consent: true, locationName: "", parent: "", locationKind: "personal_cellar", packageId: id(8), count: "2", addLocation: id(6), lastConfirmedKey: "" };

const roots: Root[] = [];
let sent: CollectionRequest[], recorded: Map<string, string>, hold: Promise<void> | null, offline: boolean;
function receipt(request: CollectionRequest) {
  const c = request.command;
  return { version: 1, kind: "collection", action: c.kind, operationKey: request.operationKey, tenantId: id(3), venueId: null, actorId: id(2), eventId: id(41), replayed: false,
    ...(c.kind === "add" ? { receiptId: id(42), lotId: id(7), locationId: c.locationId, bottleIds: Array.from({ length: c.packageCount }, (_, n) => id(100 + n)) }
      : c.kind === "location" ? { locationId: id(60) } : c.kind === "move" ? { bottleId: c.bottleId, locationId: c.locationId, postState: { stateVersion: c.expectedVersion + 1, bottleId: c.bottleId, tenantId: id(3), venueId: null } } : {}) };
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); sent = []; recorded = new Map(); hold = null; offline = false;
  // Answers as the database does: one record for one key, the same receipt when it is sent again, a refusal when its content differs.
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== "POST" && offline) return Response.json({ error: "unavailable" }, { status: 503 });
    if (init?.method !== "POST") return Response.json(url.includes("view=recovery-access") ? { actorUserId: data.actorUserId, scope: data.scope } : data);
    const request = collectionRequestSchema.parse(JSON.parse(String(init.body))), canonicalRequest = canonicalCollectionRequest(request); sent.push(request);
    if (hold) await hold;
    if ((recorded.get(request.operationKey) ?? canonicalRequest) !== canonicalRequest) return Response.json({ code: "operation_rejected" }, { status: 409 });
    recorded.set(request.operationKey, canonicalRequest);
    return Response.json({ actorUserId: request.actorUserId, scope: request.scope, operationKey: request.operationKey, canonicalRequest, receipt: receipt(request) });
  }));
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; vi.restoreAllMocks(); localStorage.clear(); vi.unstubAllGlobals(); });

/** One browser window. Windows share what is saved on the device, and nothing tells one what the other did. */
async function openWindow() {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<CollectionClient selector={`?tenantId=${id(3)}`} />));
  await press(container, "Grow your collection");
  return container;
}
async function reload() { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; return openWindow(); }
const find = (container: ParentNode, text: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === text);
function button(container: ParentNode, text: string) { const found = find(container, text); if (!found) throw new Error(`Missing button ${text}`); return found; }
const press = (container: ParentNode, text: string) => act(async () => button(container, text).click());
function field(container: ParentNode, label: string) {
  const found = [...container.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input,select")].find(item => item.closest("label")?.textContent?.startsWith(label));
  if (!found) throw new Error(`Missing field ${label}`); return found;
}
const step3 = (container: ParentNode) => [...container.querySelectorAll("form")][2];
async function type(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const select = input instanceof HTMLSelectElement;
  await act(async () => { Object.getOwnPropertyDescriptor((select ? HTMLSelectElement : HTMLInputElement).prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event(select ? "change" : "input", { bubbles: true })); });
}
async function enterBottles(container: ParentNode, count = "2", source = "My label") {
  const consent = field(container, "I agree") as HTMLInputElement;
  if (!consent.checked) await act(async () => consent.click());
  await type(field(container, "Original source"), source);
  await type(field(step3(container), "Wine"), id(8)); await type(field(container, "Whole bottles"), count); await type(field(container, "Where the bottles are"), id(6));
}
const bottles = (container: ParentNode) => [field(step3(container), "Wine").value, field(container, "Whole bottles").value, field(container, "Where the bottles are").value];
const EMPTY = ["", "1", ""], TWO = [id(8), "2", id(6)];
const stored = () => JSON.parse(localStorage.getItem(formKey)!);
const adds = () => [...recorded.values()].filter(value => value.startsWith("{") && JSON.parse(value).command.kind === "add");
/** The device refuses to save the form, and only the form, until `recover`. */
function formCannotBeSaved() {
  const real = window.localStorage; let full = true;
  vi.spyOn(window, "localStorage", "get").mockReturnValue({ getItem: key => real.getItem(key), removeItem: key => real.removeItem(key), clear: () => real.clear(), key: index => real.key(index), get length() { return real.length; },
    setItem: (key, value) => { if (full && key === formKey) throw new DOMException("full", "QuotaExceededError"); real.setItem(key, value); } });
  return { recover: () => { full = false; } };
}
/** The device has room for a saved form of this many characters, and no more. */
function formFits(limit: () => number) {
  const real = window.localStorage;
  vi.spyOn(window, "localStorage", "get").mockReturnValue({ getItem: key => real.getItem(key), removeItem: key => real.removeItem(key), clear: () => real.clear(), key: index => real.key(index), get length() { return real.length; },
    setItem: (key, value) => { if (key === formKey && value.length > limit()) throw new DOMException("full", "QuotaExceededError"); real.setItem(key, value); } });
}
const leaving = async (name: "terroir:workspace-navigation" | "beforeunload" = "terroir:workspace-navigation") => { const event = new Event(name, { cancelable: true }); await act(async () => window.dispatchEvent(event)); return !event.defaultPrevented; };
/** What the screen does when a person comes back to the window. */
const comeBack = () => act(async () => window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })));
const closePanel = (container: ParentNode) => act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Close action panel"]')!.click());
const panelOpen = (container: ParentNode) => button(container, "Grow your collection").getAttribute("aria-expanded") === "true";
function answerLater() { let answer!: () => void; hold = new Promise(resolve => { answer = resolve; }); return () => act(async () => { hold = null; answer(); }); }
const KEEP_MINE = "Keep what’s in this window", USE_OTHER = "Use the other window’s version";
const question = (container: ParentNode) => container.querySelector('section[aria-label="Two versions of this form"]');

describe("bottles that are recorded", () => {
  it("are finished only once the cleared form is really saved, and can't be added again after a failed save", async () => {
    const a = await openWindow(); await enterBottles(a);
    const device = formCannotBeSaved();
    await press(a, "Add these bottles");
    expect(adds()).toHaveLength(1);
    expect(a.textContent).toContain("Your change is recorded, but this device can’t save the form.");
    expect(button(a, "Add these bottles").disabled).toBe(true);
    device.recover(); await press(a, "Try saving again");
    expect(a.textContent).not.toContain("this device can’t save the form"); expect(a.textContent).toContain("The form is saved on this device again.");
    expect(bottles(a)).toEqual(EMPTY); expect(stored()).toMatchObject({ packageId: "", count: "1", addLocation: "" });
    await press(a, "Add these bottles");
    expect(sent).toHaveLength(1);
  });

  it("are not offered again when the save failed and another change was recorded before the retry", async () => {
    const a = await openWindow(); await enterBottles(a);
    const device = formCannotBeSaved();
    await press(a, "Add these bottles");
    await press(a, "Select this bottle"); await press(a, "Bottle details · Private Cuvée");
    await type(field(a, "Move this sealed bottle to"), id(16)); await press(a, "Record the move");
    expect(sent.map(request => request.command.kind)).toEqual(["add", "move"]);
    device.recover(); await press(a, "Try saving again"); await press(a, "Add these bottles");
    expect(adds()).toHaveLength(1); expect(bottles(a)).toEqual(EMPTY);
  });

  it("are not offered again when the page is reloaded before the cleared form could be saved", async () => {
    const a = await openWindow(); await enterBottles(a);
    const device = formCannotBeSaved();
    await press(a, "Add these bottles"); expect(stored().count).toBe("2");
    device.recover();
    expect(bottles(await reload())).toEqual(EMPTY); expect(stored().count).toBe("1");
  });

  it("can be entered again on purpose, with the same values", async () => {
    const a = await openWindow();
    await enterBottles(a); await press(a, "Add these bottles"); expect(bottles(a)).toEqual(EMPTY);
    await enterBottles(a); await press(a, "Add these bottles");
    expect(adds()).toHaveLength(2); expect(new Set(sent.map(request => request.operationKey)).size).toBe(2);
    await enterBottles(a); await press(a, "Clear edited form"); await enterBottles(a); await press(a, "Add these bottles");
    expect(adds()).toHaveLength(3);
  });

  it("are recorded once when a second window that still shows them adds them too", async () => {
    const a = await openWindow(); await enterBottles(a);
    const b = await openWindow(); expect(bottles(b)).toEqual(TWO);
    await press(a, "Add these bottles"); await press(b, "Add these bottles");
    expect(adds()).toHaveLength(1); expect(bottles(b)).toEqual(EMPTY);
    expect(b.textContent).toContain("Nothing was sent.");
  });

  it("are recorded once when a second window sends them before the first has its answer", async () => {
    const a = await openWindow(); await enterBottles(a);
    const b = await openWindow(), answer = answerLater();
    await press(a, "Add these bottles"); await press(b, "Add these bottles");
    await answer();
    expect(adds()).toHaveLength(1); expect(bottles(a)).toEqual(EMPTY);
    expect(button(b, "Check and send again").disabled).toBe(false); await press(b, "Check and send again");
    expect(find(b, "Check and send again")).toBeUndefined(); expect(bottles(b)).toEqual(EMPTY);
    expect(sent).toHaveLength(1); expect(button(b, "Add these bottles").disabled).toBe(false);
    await enterBottles(b, "4"); await press(b, "Add these bottles");
    expect(adds().map(value => JSON.parse(value).command.packageCount)).toEqual([2, 4]); expect(bottles(b)).toEqual(EMPTY);
  });

  it("are cleared while a place name typed in the other window meanwhile is kept", async () => {
    const a = await openWindow(); await enterBottles(a);
    const b = await openWindow(), answer = answerLater();
    await press(a, "Add these bottles"); await type(field(b, "Place name"), "New rack"); await answer();
    expect(bottles(a)).toEqual(EMPTY); expect(field(a, "Place name").value).toBe("New rack");
    expect(stored()).toMatchObject({ locationName: "New rack", packageId: "" });
    await press(b, "Add these bottles");
    expect(adds()).toHaveLength(1);
  });

  it("don't take a number changed in the other window with them", async () => {
    const a = await openWindow(); await enterBottles(a);
    const b = await openWindow(), answer = answerLater();
    await press(a, "Add these bottles"); await type(field(b, "Whole bottles"), "3"); await answer();
    expect(bottles(a)).toEqual([id(8), "3", id(6)]);
    expect(a.textContent).toContain("Recorded. What was typed since is kept, so check it before you add it.");
    await press(a, "Add these bottles");
    expect(adds()).toHaveLength(2);
  });
});

describe("another entry in a second window", () => {
  it("is never cleared by the first window's confirmation, even with the same wine, number and place", async () => {
    const a = await openWindow(); await enterBottles(a);
    const b = await openWindow(), answer = answerLater();
    await press(a, "Add these bottles");
    await press(b, "Clear edited form"); await enterBottles(b, "2", "Second delivery");
    await answer();
    expect(stored()).toMatchObject({ packageId: id(8), count: "2", addLocation: id(6), source: "Second delivery" });
    const later = await reload();
    expect(bottles(later)).toEqual(TWO); expect(later.textContent).not.toContain("ready for the next one");
    await press(later, "Add these bottles");
    expect(adds()).toHaveLength(2);
  });

  it("is shown, not sent, when the first window adds bottles it no longer holds", async () => {
    const a = await openWindow(); await enterBottles(a);
    const b = await openWindow();
    await press(b, "Clear edited form"); await enterBottles(b, "2", "Second delivery");
    await press(a, "Add these bottles");
    expect(sent).toHaveLength(0); expect(a.textContent).toContain("Nothing was sent.");
    expect(field(a, "Original source").value).toBe("Second delivery");
    await press(a, "Add these bottles"); expect(adds()).toHaveLength(1);
    await press(b, "Add these bottles"); expect(adds()).toHaveLength(1); expect(bottles(b)).toEqual(EMPTY);
  });
});

describe("a window that is behind", () => {
  it("asks at the first change when it was opened before the other window typed and added", async () => {
    const a = await openWindow(), b = await openWindow();
    await enterBottles(a); await press(a, "Add these bottles");
    await act(async () => (field(b, "I agree") as HTMLInputElement).click());
    expect(question(b)).not.toBeNull(); await press(b, USE_OTHER);
    expect(bottles(b)).toEqual(EMPTY); expect(field(b, "Original source").value).toBe("My label"); expect(adds()).toHaveLength(1);
  });

  // The device kept neither the cleared form nor the add's receipt, so the form can't know. The entry's id still stops a second record.
  it("records bottles once when they come back after a failed save, a move and a reload", async () => {
    const a = await openWindow(); await enterBottles(a); const device = formCannotBeSaved();
    await press(a, "Add these bottles"); await press(a, "Select this bottle"); await press(a, "Bottle details · Private Cuvée");
    await type(field(a, "Move this sealed bottle to"), id(16)); await press(a, "Record the move"); device.recover();
    const again = await reload(); expect(bottles(again)).toEqual(TWO);
    await press(again, "Add these bottles");
    expect(sent.map(request => request.command.kind)).toEqual(["add", "move", "add"]); expect(sent[2].operationKey).toBe(sent[0].operationKey);
    expect(adds()).toHaveLength(1); expect(bottles(again)).toEqual(EMPTY);
  });

  it("catches up without locking when another window recorded something first, then sends its own entry", async () => {
    const first = await openWindow(); await enterBottles(first); await press(first, "Clear edited form"); await act(async () => (field(first, "I agree") as HTMLInputElement).click()); await type(field(first, "Original source"), "My label"); recorded.clear();
    const a = await openWindow(), b = await openWindow();
    await enterBottles(a); await press(a, "Add these bottles");
    await enterBottles(b, "3", "Second delivery"); await press(b, "Add these bottles");
    expect(adds()).toHaveLength(1); expect(b.textContent).toContain("Another window made a change first. Nothing was sent from here.");
    expect(bottles(b)).toEqual([id(8), "3", id(6)]);
    await press(b, "Add these bottles");
    expect(adds()).toHaveLength(2); expect(bottles(b)).toEqual(EMPTY);
  });

  it("sends nothing while another window's change still waits for its answer", async () => {
    const a = await openWindow(); await type(field(a, "Place name"), "Rack"); const b = await openWindow(), answer = answerLater();
    await press(a, "Add this place"); await enterBottles(b); await press(b, "Add these bottles");
    expect(sent).toHaveLength(1); expect(b.textContent).toContain("A change from another window is still waiting. Nothing was sent from here.");
    await answer();
    expect(stored()).toMatchObject({ locationName: "", packageId: id(8), count: "2" }); expect(bottles(a)).toEqual(TWO);
  });
});

describe("clearing the form", () => {
  it("starts a new entry even when it can only be saved after the other window recorded a place", async () => {
    const a = await openWindow(); await enterBottles(a); const b = await openWindow(), before = stored().entries.add;
    await type(field(b, "Place name"), "Rack");
    await type(field(b, "Place name"), ""); const device = formCannotBeSaved(); await press(a, "Clear edited form"); device.recover();
    await type(field(b, "Place name"), "Rack"); await press(b, "Add this place");
    expect(stored()).toMatchObject({ packageId: id(8), locationName: "", entries: { add: before } });
    await press(a, "Try saving again");
    expect(bottles(a)).toEqual(EMPTY); expect(stored().entries.add).not.toBe(before);
  });
});

describe("typing in two windows", () => {
  const producer = (container: ParentNode) => field(container, "Producer").value;
  const source = (container: ParentNode) => field(container, "Original source").value;
  async function two() {
    const a = await openWindow(); await type(field(a, "Producer"), "Old");
    const b = await openWindow(); await type(field(b, "Producer"), "First");
    return { a, b };
  }

  it("asks which version to keep and changes nothing until then", async () => {
    const { a } = await two(), before = localStorage.getItem(formKey);
    await type(field(a, "Original source"), "Mine");
    expect(localStorage.getItem(formKey)).toBe(before);
    expect(a.textContent).toContain("This form was changed in another window.");
    for (const value of ["Old", "First", "Mine"]) expect(question(a)!.textContent).toContain(value);
    expect(button(a, "Save this wine").disabled).toBe(true); expect(button(a, "Clear edited form").disabled).toBe(true); expect(field(a, "Producer").disabled).toBe(true);
    const leave = new Event("terroir:workspace-navigation", { cancelable: true }); await act(async () => window.dispatchEvent(leave));
    expect(leave.defaultPrevented).toBe(true);
  });

  it("keeps the version that is chosen", async () => {
    const { a, b } = await two();
    await type(field(a, "Original source"), "Mine"); await press(a, KEEP_MINE);
    expect(stored()).toMatchObject({ producer: "Old", source: "Mine" }); expect(question(a)).toBeNull();
    await type(field(b, "Place name"), "Late"); await press(b, USE_OTHER);
    expect(stored()).toMatchObject({ producer: "Old", source: "Mine", locationName: "" }); expect([producer(b), source(b)]).toEqual(["Old", "Mine"]);
    await type(field(b, "Place name"), "Later"); expect(stored()).toMatchObject({ producer: "Old", source: "Mine", locationName: "Later" });
  });

  it("never writes over the other window's later typing when a failed save is tried again", async () => {
    const { a, b } = await two();
    await type(field(a, "Original source"), "Mine"); await press(a, USE_OTHER); expect(producer(a)).toBe("First");
    const device = formCannotBeSaved();
    await type(field(a, "Original source"), "Mine"); expect(a.textContent).toContain("This device can’t save your changes");
    device.recover(); await type(field(b, "Producer"), "Second");
    await press(a, "Try saving again");
    expect(stored()).toMatchObject({ producer: "Second", source: "" });
    expect(question(a)!.textContent).toContain("Second"); expect(source(a)).toBe("Mine");
  });

  it("asks again when the other window goes on typing during the question", async () => {
    const { a, b } = await two();
    await type(field(a, "Original source"), "Mine"); await type(field(b, "Producer"), "Second"); await press(a, KEEP_MINE);
    expect(stored()).toMatchObject({ producer: "Second", source: "" });
    expect(question(a)!.textContent).toContain("Second");
    await press(a, KEEP_MINE); expect(stored()).toMatchObject({ producer: "Old", source: "Mine" });
  });

  it("keeps both versions safe when the choice itself can't be saved", async () => {
    const { a, b } = await two();
    await type(field(a, "Original source"), "Mine"); const device = formCannotBeSaved(); await press(a, KEEP_MINE);
    expect(stored()).toMatchObject({ producer: "First", source: "" }); expect(source(a)).toBe("Mine");
    device.recover(); await type(field(b, "Producer"), "Second"); await press(a, "Try saving again");
    expect(stored().producer).toBe("Second"); expect(question(a)!.textContent).toContain("Second");
  });

  it.each([KEEP_MINE, USE_OTHER])("takes out bottles that are recorded while the question is open: %s", async choice => {
    const a = await openWindow(); await enterBottles(a); const b = await openWindow(), answer = answerLater();
    await type(field(a, "Place name"), "Ours"); await press(a, "Add these bottles");
    await type(field(b, "Original source"), "Back label"); expect(question(b)).not.toBeNull(); expect(bottles(b)).toEqual(TWO);
    await answer(); expect(stored()).toMatchObject({ locationName: "Ours", packageId: "" }); expect(question(b)).not.toBeNull();
    await press(b, choice); // Storage changed since, so it is asked again, now without the bottles.
    expect(question(b)).not.toBeNull(); expect(bottles(b)).toEqual(EMPTY); expect(question(b)!.textContent).not.toContain("Whole bottles");
    await press(b, choice); expect(question(b)).toBeNull(); expect(bottles(b)).toEqual(EMPTY);
    expect(stored()).toMatchObject({ packageId: "", ...(choice === KEEP_MINE ? { locationName: "", source: "Back label" } : { locationName: "Ours", source: "My label" }) });
    await press(b, "Add these bottles"); await press(b, "Add these bottles"); expect(adds()).toHaveLength(1);
  });

  it.each([KEEP_MINE, USE_OTHER])("takes out bottles that this window recorded while its own question is open: %s", async choice => {
    const a = await openWindow(); await enterBottles(a); const b = await openWindow(), device = formCannotBeSaved();
    await press(a, "Add these bottles"); device.recover();
    await type(field(b, "Place name"), "Theirs"); await press(a, "Clear edited form"); expect(question(a)).not.toBeNull();
    await press(a, choice); expect(bottles(a)).toEqual(EMPTY); expect(stored()).toMatchObject({ packageId: "", locationName: choice === KEEP_MINE ? "" : "Theirs" });
    await press(b, "Add these bottles"); await press(b, "Add these bottles"); expect(adds()).toHaveLength(1);
  });

  it("asks nothing when the other window only recorded what was here", async () => {
    const a = await openWindow(); await enterBottles(a);
    const b = await openWindow(); await press(a, "Add these bottles");
    await type(field(b, "Place name"), "New rack");
    expect(question(b)).toBeNull(); expect(bottles(b)).toEqual(EMPTY);
    expect(stored()).toMatchObject({ locationName: "New rack", packageId: "" });
  });

  it("shows the newer form when a person comes back to a window with nothing unsaved", async () => {
    const { a } = await two();
    await act(async () => window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })));
    expect(producer(a)).toBe("First");
  });

  it("keeps typing that isn't saved when the other window left something unreadable", async () => {
    const a = await openWindow(); localStorage.setItem(formKey, "{not a form");
    await type(field(a, "Producer"), "Mine");
    expect(localStorage.getItem(formKey)).toBe("{not a form"); expect(producer(a)).toBe("Mine");
    await press(a, "Keep a copy and start fresh");
    expect(stored().producer).toBe("Mine");
    expect(Array.from({ length: localStorage.length }, (_, n) => localStorage.key(n)!).filter(key => key.startsWith(`${formKey}:preserved:v1:`)).map(key => localStorage.getItem(key))).toEqual(["{not a form"]);
  });
});

describe("a form saved by the version before this one", () => {
  const request = collectionRequestSchema.parse({ version: 1, actorUserId: data.actorUserId, scope: data.scope, operationKey: id(70), command: { version: 1, kind: "add", packageId: id(8), packageCount: 2, locationId: id(6), sourceRef: "My label", consent: true, consentVersion: "collection-v1" } });
  const save = (form: object) => localStorage.setItem(formKey, JSON.stringify({ ...oldForm, ...form }));
  const settle = (status: "uncertain" | "confirmed") => { beginCollectionOperation(localStorage, request, null); advanceCollectionOutcome(localStorage, request, { status, ...(status === "confirmed" ? { receipt: receipt(request) } : {}) }); };

  it("still opens, and is recorded once from two windows", async () => {
    save({}); const a = await openWindow(), b = await openWindow(); expect(bottles(a)).toEqual(TWO);
    await press(a, "Add these bottles"); await press(b, "Add these bottles");
    expect(adds()).toHaveLength(1);
  });

  it("is written back with its ids when it is read, so two windows that both change it still record the bottles once", async () => {
    save({}); const a = await openWindow(), kept = stored().entries; expect(kept.add).toMatch(/^[0-9a-f-]{36}$/); const b = await openWindow(); expect(stored().entries).toEqual(kept);
    await type(field(a, "Place name"), "Rack"); await type(field(b, "Producer"), "Grower"); expect(question(b)).not.toBeNull();
    const answer = answerLater(); await press(a, "Add these bottles"); await press(b, KEEP_MINE); await answer();
    expect(sent[0].operationKey).toBe(kept.add); expect(bottles(a)).toEqual(EMPTY);
    await press(b, "Add these bottles"); await press(b, "Add these bottles"); expect(adds()).toHaveLength(1); expect(bottles(b)).toEqual(EMPTY);
  });

  it("sends nothing until it could be written back with its ids", async () => {
    save({}); const before = localStorage.getItem(formKey), device = formCannotBeSaved(), a = await openWindow();
    expect(bottles(a)).toEqual(TWO); expect(a.textContent).toContain("This device can’t save your changes, so nothing can be sent."); expect(button(a, "Add these bottles").disabled).toBe(true);
    await act(async () => step3(a).requestSubmit()); expect(sent).toHaveLength(0); expect(localStorage.getItem(formKey)).toBe(before);
    device.recover(); const b = await openWindow(), kept = stored().entries; await press(a, "Try saving again");
    expect(stored().entries).toEqual(kept); await press(a, "Add these bottles"); await press(b, "Add these bottles"); expect(adds()).toHaveLength(1);
  });

  it("clears bottles that were recorded just before the update", async () => {
    save({}); settle("confirmed");
    expect(bottles(await openWindow())).toEqual(EMPTY);
  });

  it("keeps an unsent entry from another source, and never calls it recorded", async () => {
    save({ source: "Other label" }); settle("confirmed");
    expect(bottles(await openWindow())).toEqual(TWO);
    const again = await reload(); expect(bottles(again)).toEqual(TWO); expect(again.textContent).not.toContain("ready for the next one");
    await type(field(again, "Original source"), "My label"); expect(bottles(await reload())).toEqual(TWO);
  });

  it("clears bottles whose answer comes only after the update", async () => {
    save({}); settle("uncertain"); recorded.set(id(70), canonicalCollectionRequest(request));
    const a = await openWindow(); await press(a, "Check and send again");
    expect(readCollectionJournal(localStorage, data)?.status).toBe("confirmed"); expect(bottles(a)).toEqual(EMPTY); expect(adds()).toHaveLength(1);
  });
});

describe("the id after a recorded entry", () => {
  const add = "Add these bottles", next = (value: string) => value.slice(0, 24) + (parseInt(value.slice(24), 16) + 1).toString(16).padStart(12, "0");

  it("is the same in every window, so a changed number that both show is recorded once", async () => {
    const a = await openWindow(); await enterBottles(a); const b = await openWindow(), first = stored().entries.add;
    const answer = answerLater(); await press(a, add); await type(field(b, "Whole bottles"), "3"); await answer();
    const second = answerLater(); await press(a, add);
    await type(field(b, "Place name"), "New rack"); expect(stored().entries.add).toBe(next(first));
    await second();
    await press(b, add); await press(b, add);
    expect(adds().map(value => JSON.parse(value).command.packageCount)).toEqual([2, 3]);
    expect(bottles(b)).toEqual(EMPTY); expect(field(b, "Place name").value).toBe("New rack");
  });

  it("lets two windows with different numbers under it record both, each once", async () => {
    const a = await openWindow(); await enterBottles(a); const b = await openWindow();
    await press(a, add); await enterBottles(a, "5"); const answer = answerLater(); await press(a, add);
    await type(field(b, "Whole bottles"), "4"); await press(b, KEEP_MINE); expect(stored()).toMatchObject({ count: "4", entries: { add: sent[1].operationKey } });
    await answer(); expect(bottles(a)).toEqual([id(8), "4", id(6)]);
    await press(b, add); expect(sent).toHaveLength(2); expect(b.textContent).toContain("Nothing was sent from here. Check your entry, then try again.");
    await press(b, add);
    expect(adds().map(value => JSON.parse(value).command.packageCount)).toEqual([2, 5, 4]); expect(bottles(b)).toEqual(EMPTY);
    await press(a, add); expect(adds()).toHaveLength(3);
  });

  it("never takes a new entry with the same values in a window that is behind for the one before", async () => {
    const a = await openWindow(); await enterBottles(a); await press(a, add); const b = await openWindow();
    await enterBottles(a); await press(a, add); await enterBottles(b); await press(b, add); await press(b, add);
    expect(adds()).toHaveLength(3); expect(new Set(sent.map(request => request.operationKey)).size).toBe(3); expect(bottles(b)).toEqual(EMPTY);
  });

  it("says so when one single change in a window that is behind equals what was just recorded", async () => {
    const a = await openWindow(); await type(field(a, "Producer"), "Old"); const b = await openWindow();
    await type(field(a, "Place name"), "Rack"); await press(a, "Add this place"); await type(field(b, "Place name"), "Rack");
    expect(field(b, "Place name").value).toBe(""); expect(b.textContent).toContain("What was entered here is recorded already, so it was cleared.");
    await type(field(b, "Place name"), "Rack"); await press(b, "Add this place"); await press(b, "Add this place"); expect(recorded.size).toBe(2);
  });

  it("is given to an entry whose id was refused, and what was typed stays", async () => {
    const a = await openWindow(); await enterBottles(a, "3"); const b = await openWindow(), refused = stored().entries.add;
    recorded.set(refused, "something else");
    await press(a, add);
    expect(a.textContent).toContain("This entry was refused, so it wasn’t recorded. What you typed is kept.");
    expect(bottles(a)).toEqual([id(8), "3", id(6)]); expect(stored()).toMatchObject({ count: "3", entries: { add: next(refused) } });
    await press(a, "Got it, reload my collection"); expect(button(a, add).disabled).toBe(false);
    await press(a, add); expect(adds()).toHaveLength(1); expect(bottles(a)).toEqual(EMPTY);
    await press(b, add); await press(b, add); expect(adds()).toHaveLength(1); expect(bottles(b)).toEqual(EMPTY);
  });
});

describe("a device with little room", () => {
  const add = "Add these bottles", bare = () => JSON.stringify({ ...stored(), recorded: [] }).length;

  it("keeps fewer recorded entries, the newest one last", async () => {
    const a = await openWindow();
    for (const count of ["2", "3", "4"]) { await enterBottles(a, count); await press(a, add); }
    const one = JSON.stringify(stored().recorded[0]).length; expect(stored().recorded).toHaveLength(3);
    await enterBottles(a, "5"); const room = bare() + one + 5; formFits(() => room);
    await press(a, add);
    expect(bottles(a)).toEqual(EMPTY); expect(stored().recorded.map((entry: { id: string }) => entry.id)).toEqual([sent[3].operationKey]); expect(button(a, add).disabled).toBe(false);
  });

  it("keeps none when not even one fits, and a reload still doesn't offer what was recorded", async () => {
    const a = await openWindow(); await type(field(a, "Place name"), "Rack"); const room = bare(); formFits(() => room);
    await press(a, "Add this place");
    expect(field(a, "Place name").value).toBe(""); expect(stored()).toMatchObject({ locationName: "", recorded: [] }); expect(button(a, "Add this place").disabled).toBe(false);
    const again = await reload(); expect(field(again, "Place name").value).toBe(""); expect(sent).toHaveLength(1);
    await type(field(again, "Place name"), "Bin"); expect(stored().locationName).toBe("Bin"); await press(again, "Add this place"); expect(recorded.size).toBe(2);
  });

  it("lets a person close the panel and leave when only the recorded entry couldn't be taken out", async () => {
    const a = await openWindow(); await enterBottles(a); const device = formCannotBeSaved();
    await press(a, add); expect(button(a, add).disabled).toBe(true);
    expect(await leaving()).toBe(true); await closePanel(a); expect(panelOpen(a)).toBe(false);
    device.recover(); expect(bottles(await reload())).toEqual(EMPTY);
  });

  it("lets a person leave after clearing a form that can't be saved, but not with typing in it", async () => {
    const a = await openWindow(); await enterBottles(a); formCannotBeSaved();
    await type(field(a, "Producer"), "Mine"); expect(await leaving()).toBe(false); await closePanel(a); expect(panelOpen(a)).toBe(true);
    await press(a, "Clear edited form"); expect(await leaving()).toBe(true); await closePanel(a); expect(panelOpen(a)).toBe(false);
  });

  it("never offers recorded bottles in a window that is behind when their record had to go", async () => {
    const a = await openWindow(); await enterBottles(a); const b = await openWindow();
    let room = bare(); formFits(() => room);
    await press(a, add); await type(field(a, "Place name"), "Theirs");
    expect(stored()).toMatchObject({ locationName: "Theirs", recorded: [] }); room = Infinity;
    await type(field(b, "Producer"), "Mine"); await press(b, KEEP_MINE);
    expect(bottles(b)).toEqual(EMPTY); expect(stored()).toMatchObject({ producer: "Mine", packageId: "" });
    await press(b, add); expect(adds()).toHaveLength(1);
  });

  it("gives a changed number in a window that is behind an id that was never used", async () => {
    const a = await openWindow(); await enterBottles(a); const b = await openWindow(); let room = bare(); formFits(() => room);
    await press(a, add); await enterBottles(a, "3"); await press(a, add); await type(field(a, "Place name"), "Bin"); await press(a, "Add this place"); await type(field(a, "Place name"), "Shelf");
    expect(stored()).toMatchObject({ locationName: "Shelf", recorded: [] }); room = Infinity;
    await type(field(b, "Whole bottles"), "5"); await press(b, KEEP_MINE); await press(b, add);
    expect(sent).toHaveLength(3); expect(b.textContent).toContain("Another window made a change first."); await press(b, add); expect(sent).toHaveLength(4);
    expect(adds().map(value => JSON.parse(value).command.packageCount)).toEqual([2, 3, 5]); expect(bottles(b)).toEqual(EMPTY);
  });
});

describe("choosing a version", () => {
  /** A holds "Old" and an unsaved source; B saved "First"; the question is open in A. */
  async function asked() {
    const a = await openWindow(); await type(field(a, "Producer"), "Old");
    const b = await openWindow(); await type(field(b, "Producer"), "First");
    await type(field(a, "Original source"), "Mine"); expect(question(a)!.textContent).toContain("First");
    return { a, b };
  }
  const both = (container: ParentNode) => [field(container, "Producer").value, field(container, "Original source").value];

  it.each([KEEP_MINE, USE_OTHER])("asks again when the other window changed it back: %s", async choice => {
    const { a, b } = await asked(); await type(field(b, "Producer"), "Old"); const before = localStorage.getItem(formKey);
    await press(a, choice);
    expect(localStorage.getItem(formKey)).toBe(before); expect(question(a)).not.toBeNull(); expect(question(a)!.textContent).not.toContain("First"); expect(both(a)).toEqual(["Old", "Mine"]);
    await press(a, choice); expect(question(a)).toBeNull(); const chosen = ["Old", choice === KEEP_MINE ? "Mine" : ""];
    expect(both(a)).toEqual(chosen); expect([stored().producer, stored().source]).toEqual(chosen);
  });

  it.each([KEEP_MINE, USE_OTHER])("asks again when the other window went on: %s", async choice => {
    const { a, b } = await asked(); await type(field(b, "Producer"), "Second");
    await press(a, choice);
    expect(stored()).toMatchObject({ producer: "Second", source: "" }); expect(question(a)!.textContent).toContain("Second"); expect(both(a)).toEqual(["Old", "Mine"]);
    await press(a, choice); expect(question(a)).toBeNull();
    expect(both(a)).toEqual(choice === KEEP_MINE ? ["Old", "Mine"] : ["Second", ""]); expect([stored().producer, stored().source]).toEqual(both(a));
  });

  it.each([KEEP_MINE, USE_OTHER])("keeps what is typed here when the other version can't be read any more: %s", async choice => {
    const { a } = await asked(); localStorage.setItem(formKey, "{not a form");
    await press(a, choice);
    expect(localStorage.getItem(formKey)).toBe("{not a form"); expect(both(a)).toEqual(["Old", "Mine"]); expect(await leaving()).toBe(false);
    await press(a, "Keep a copy and start fresh"); expect(stored()).toMatchObject({ producer: "Old", source: "Mine" });
  });

  it("keeps what is typed here, and says so, when the other version is gone", async () => {
    const { a } = await asked(); localStorage.removeItem(formKey);
    await press(a, USE_OTHER);
    expect(a.textContent).toContain("The other window’s version is gone, so what’s in this window was kept. Nothing was sent."); expect(stored()).toMatchObject({ producer: "Old", source: "Mine" });
  });
});

describe("closing or reloading the tab", () => {
  it("asks first while typing isn't saved, and not once it is", async () => {
    const a = await openWindow(); await type(field(a, "Producer"), "Old"); expect(await leaving("beforeunload")).toBe(true);
    const device = formCannotBeSaved(); await type(field(a, "Producer"), "Mine"); expect(await leaving("beforeunload")).toBe(false);
    device.recover(); await press(a, "Try saving again"); expect(await leaving("beforeunload")).toBe(true);
  });

  it("asks first during the question about two versions", async () => {
    const a = await openWindow(); await type(field(a, "Producer"), "Old"); const b = await openWindow(); await type(field(b, "Producer"), "First");
    await type(field(a, "Original source"), "Mine"); expect(question(a)).not.toBeNull(); expect(await leaving("beforeunload")).toBe(false);
    await press(a, KEEP_MINE); expect(await leaving("beforeunload")).toBe(true);
  });

  it("asks nothing when only a recorded entry couldn't be taken out", async () => {
    const a = await openWindow(); await enterBottles(a); formCannotBeSaved(); await press(a, "Add these bottles");
    expect(adds()).toHaveLength(1); expect(await leaving("beforeunload")).toBe(true);
  });
});

describe("what the form says and shows", () => {
  const add = "Add these bottles", WAITING = "A change from another window is still waiting.";

  it("reads nothing while access is being checked", async () => {
    const a = await openWindow(); await type(field(a, "Producer"), "Old"); const b = await openWindow(); await type(field(b, "Producer"), "First");
    offline = true; await comeBack(); expect(field(a, "Producer").value).toBe("Old");
    offline = false; await comeBack(); expect(field(a, "Producer").value).toBe("First");
  });

  it("says that the other window's version is shown when an entry is recorded meanwhile", async () => {
    const a = await openWindow(); await enterBottles(a); const b = await openWindow(), answer = answerLater();
    await press(a, add); await type(field(b, "Place name"), "New rack"); await answer();
    expect(field(a, "Place name").value).toBe("New rack"); expect(a.textContent).toContain("Recorded. This form was changed in another window, and that version is shown.");
  });

  it("keeps the recorded entry's failed save on screen instead of showing the bottles as ready again", async () => {
    const a = await openWindow(); await enterBottles(a); formCannotBeSaved(); await press(a, add);
    expect(bottles(a)).toEqual(EMPTY); await comeBack(); expect(bottles(a)).toEqual(EMPTY); expect(button(a, add).disabled).toBe(true);
  });

  it("drops the unreadable message once the form can be read, for the question and for a full device", async () => {
    const a = await openWindow(); await type(field(a, "Producer"), "Old"); const readable = localStorage.getItem(formKey)!;
    localStorage.setItem(formKey, "{not a form"); await type(field(a, "Original source"), "Mine"); expect(find(a, "Keep a copy and start fresh")).toBeDefined();
    localStorage.setItem(formKey, readable); const device = formCannotBeSaved(); await press(a, "Check again");
    expect(find(a, "Keep a copy and start fresh")).toBeUndefined(); expect(button(a, "Try saving again").disabled).toBe(false);
    device.recover(); localStorage.setItem(formKey, "{not a form"); await press(a, "Try saving again"); expect(find(a, "Keep a copy and start fresh")).toBeDefined();
    localStorage.setItem(formKey, readable.replace("Old", "Fixed")); await press(a, "Check again");
    expect(question(a)!.textContent).toContain("Fixed"); expect(find(a, "Keep a copy and start fresh")).toBeUndefined();
  });

  it("keeps the panel open while typing on an unreadable form isn't saved", async () => {
    const a = await openWindow(); localStorage.setItem(formKey, "{not a form"); await type(field(a, "Producer"), "Mine");
    await closePanel(a); expect(panelOpen(a)).toBe(true); expect(a.textContent).toContain("What you typed isn’t saved.");
    await press(a, "Keep a copy and start fresh"); await closePanel(a); expect(panelOpen(a)).toBe(false);
  });

  it("never shows recorded bottles as the other window's", async () => {
    const a = await openWindow(); await enterBottles(a); const b = await openWindow(), device = formCannotBeSaved(); await press(a, add); device.recover();
    await type(field(b, "Producer"), "Theirs"); await press(a, "Clear edited form");
    expect(question(a)!.textContent).toContain("Theirs"); expect(question(a)!.textContent).not.toContain("Whole bottles"); expect(question(a)!.textContent).not.toContain("Wine to add");
    await press(a, USE_OTHER); expect(bottles(a)).toEqual(EMPTY); expect(field(a, "Producer").value).toBe("Theirs");
  });

  it("drops the waiting message when the other window's change has settled", async () => {
    const a = await openWindow(); await type(field(a, "Place name"), "Rack"); const b = await openWindow(), answer = answerLater();
    await press(a, "Add this place"); await enterBottles(b); await press(b, add); expect(b.textContent).toContain(WAITING);
    await answer(); await comeBack();
    expect(b.textContent).not.toContain(WAITING); expect(button(b, add).disabled).toBe(false);
  });

  it("says that the other window's change was refused, not that it is waiting", async () => {
    const a = await openWindow(); await enterBottles(a); const b = await openWindow(); recorded.set(stored().entries.add, "something else");
    await press(a, add); await press(b, add);
    expect(b.textContent).toContain("This change was refused."); expect(b.textContent).not.toContain(WAITING);
    await press(b, "Got it, reload my collection"); expect(bottles(b)).toEqual(TWO); await press(b, add); expect(adds()).toHaveLength(1);
  });
});
