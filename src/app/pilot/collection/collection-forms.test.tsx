import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalCollectionRequest, collectionRequestSchema, type CollectionRequest, type CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { advanceCollectionOutcome, beginCollectionOperation, collectionStorageKey } from "@/domains/pilot/collection/recovery";
import { CollectionClient } from "./collection-client";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement({ children, initial: _initial, layout: _layout, layoutId: _id, layoutDependency: _dependency, animate: _animate, transition: _transition, whileTap: _tap, onLayoutAnimationComplete: _complete, ...dom }: Record<string, unknown>) { return createElement(tag, dom, children as ReactNode); };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});

const id = (n: number) => `00000000-0000-0000-0000-${n.toString().padStart(12, "0")}`;
const identity = { package_id: id(8), wine_id: id(9), producer_name: "Private Grower", wine_name: "Private Cuvée", vintage_kind: "year" as const, vintage_year: 2021, volume_ml: 750 };
const bottle = { id: id(5), lotId: id(7), locationId: id(6), stateVersion: 0, status: "sealed" as const, remainingMl: 750, identity };
const data: CollectionWorkspace = { actorUserId: id(1), scope: { actorId: id(2), tenantId: id(3) }, tenantName: "Private Cellar",
  locations: [{ id: id(6), name: "Cool room", parentId: null, kind: "personal_cellar" }, { id: id(16), name: "Warm room", parentId: null, kind: "personal_cellar" }],
  bottles: [bottle], identities: [identity], photos: [] };
const base = collectionStorageKey(data.actorUserId, data.scope.tenantId, data.scope.actorId);
const savedForm = { producer: "Saved grower", wine: "Saved wine", vintage: "", volume: "750", source: "My label", consent: true, locationName: "", parent: "", locationKind: "personal_cellar", packageId: "", count: "1", addLocation: "", lastConfirmedKey: "" };
const savedBottle = { selected: id(5), destination: id(16), expectedVersion: 0, photoKind: "exact_bottle", photoRights: false, photoTime: "" };

const roots: Root[] = [];
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; localStorage.clear(); vi.unstubAllGlobals(); });

/** Serves `current()` for reads and records every write; `answer` decides the reply to a write. */
async function open(current: () => CollectionWorkspace = () => data, answer: (request: CollectionRequest) => Response = () => Response.json({ error: "stop" }, { status: 503 })) {
  const sent: CollectionRequest[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json(current());
    const request = collectionRequestSchema.parse(JSON.parse(String(init.body))); sent.push(request); return answer(request);
  }));
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<CollectionClient selector={`?tenantId=${id(3)}`} />));
  return { container, sent };
}
async function openForms(saved: Partial<typeof savedForm> = {}, current?: () => CollectionWorkspace) {
  localStorage.setItem(`${base}:form`, JSON.stringify({ ...savedForm, ...saved }));
  const view = await open(current); await press(view.container, "Grow your collection"); return view;
}
function button(container: ParentNode, text: string) {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.trim() === text);
  if (!found) throw new Error(`Missing button ${text}`); return found;
}
const press = (container: ParentNode, text: string) => act(async () => button(container, text).click());
function field(container: ParentNode, label: string) {
  const found = [...container.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input,select")].find(item => item.closest("label")?.textContent?.startsWith(label));
  if (!found) throw new Error(`Missing field ${label}`); return found;
}
async function type(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const select = input instanceof HTMLSelectElement;
  await act(async () => { Object.getOwnPropertyDescriptor((select ? HTMLSelectElement : HTMLInputElement).prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event(select ? "change" : "input", { bubbles: true })); });
}
const flagged = (container: ParentNode) => [...container.querySelectorAll('[aria-invalid="true"]')].map(item => item.closest("label")!.textContent);
const problemOf = (input: Element) => document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent;

describe("collection forms", () => {
  it("restores a form saved before this change and saves nv as non-vintage", async () => {
    const { container, sent } = await openForms({ vintage: "nv" });
    expect((field(container, "Producer") as HTMLInputElement).value).toBe("Saved grower");
    await press(container, "Save this wine");
    expect(sent.map(request => request.command)).toMatchObject([{ kind: "identity", producerName: "Saved grower", vintageKind: "non_vintage", vintageYear: null }]);
  });

  it("flags an empty producer at Producer only, moves there, and clears it once edited", async () => {
    const { container, sent } = await openForms({ producer: "" });
    await press(container, "Save this wine");
    const producer = field(container, "Producer");
    expect(flagged(container)).toEqual(["Producer"]);
    expect(problemOf(producer)).toBe("Enter the producer.");
    expect(document.activeElement).toBe(producer);
    expect(sent).toHaveLength(0);
    expect(Object.keys(JSON.parse(localStorage.getItem(`${base}:form`)!)).sort()).toEqual(Object.keys(savedForm).sort());
    await type(producer, "Grower");
    expect(flagged(container)).toEqual([]);
    expect(producer.getAttribute("aria-describedby")).toBeNull();
  });

  it("says the problem in the status line when Enter is pressed in the field that has it", async () => {
    const { container } = await openForms({ producer: "" });
    const producer = field(container, "Producer"), status = producer.closest("form")!.parentElement!.querySelector('[role="status"]')!;
    producer.focus();
    await act(async () => producer.closest("form")!.requestSubmit());
    expect(document.activeElement).toBe(producer);
    expect(status.textContent).toBe("Nothing was sent. Enter the producer.");
    await type(producer, "Grower");
    expect(status.textContent).toBe("");
  });

  it("moves to the first problem on screen when there are several", async () => {
    const { container } = await openForms({ consent: false, wine: "", volume: "a lot" });
    await press(container, "Save this wine");
    expect(flagged(container)).toHaveLength(3);
    expect(document.activeElement).toBe(field(container, "I agree to store"));
  });

  it("puts choice problems at their menus and drops the parent problem when a cellar is chosen", async () => {
    const { container, sent } = await openForms({ locationKind: "bin", locationName: "Rack" });
    await press(container, "Add these bottles");
    expect([...container.querySelectorAll('select[aria-invalid="true"]')].map(problemOf)).toEqual(["Choose a saved wine.", "Choose where the bottles are."]);
    await press(container, "Add this place");
    expect(problemOf(field(container, "Inside"))).toBe("Choose the place this is in.");
    await type(field(container, "Place type"), "personal_cellar");
    expect(flagged(container)).toEqual([]);
    expect(sent).toHaveLength(0);
  });

  it("makes each step a real form that Enter can send, with number keyboards", async () => {
    const { container, sent } = await openForms();
    const forms = [...container.querySelectorAll("form")];
    expect(forms.map(form => form.querySelector('button[type="submit"]')?.textContent)).toEqual(["Save this wine", "Add this place", "Add these bottles"]);
    expect([...container.querySelectorAll("input[inputmode=numeric]")].map(input => input.closest("label")?.textContent)).toEqual(["Bottle size in ml", "Whole bottles (1–100)"]);
    await act(async () => forms[0].requestSubmit());
    expect(sent).toHaveLength(1);
  });

  it("shows ID endings only when two places have the same name", async () => {
    const options = (container: ParentNode) => [...field(container, "Where the bottles are").querySelectorAll("option")].map(option => option.textContent);
    const { container } = await openForms();
    expect(options(container)).toEqual(["Choose a place", "Cool room", "Warm room"]);
    const twins = await openForms({}, () => ({ ...data, locations: data.locations.map(place => ({ ...place, name: "Room" })) }));
    expect(options(twins.container)).toEqual(["Choose a place", "Room · …00000006", "Room · …00000016"]);
  });
});

describe("a wine recorded after a late answer", () => {
  const wine = collectionRequestSchema.parse({ version: 1, actorUserId: data.actorUserId, scope: data.scope, operationKey: id(60),
    command: { version: 1, kind: "identity", producerName: "Saved grower", wineName: "Saved wine", vintageKind: "unknown", vintageYear: null, volumeMl: 750, rights: "owner-created", sourceRef: "My label", consent: true, consentVersion: "collection-v1" } });
  const receipt = { version: 1, kind: "collection", action: "identity", operationKey: id(60), tenantId: id(3), venueId: null, actorId: id(2), eventId: id(41), replayed: false, packageId: id(18), wineId: id(19),
    identitySnapshot: { package_id: id(18), wine_id: id(19), producer_name: "Saved grower", wine_name: "Saved wine", vintage_kind: "unknown", vintage_year: null, volume_ml: 750 } };
  const reply = () => Response.json({ actorUserId: wine.actorUserId, scope: wine.scope, operationKey: wine.operationKey, canonicalRequest: canonicalCollectionRequest(wine), receipt });
  const stored = () => localStorage.getItem(`${base}:form`);
  const shown = (container: ParentNode) => ["Producer", "Wine", "Original source"].map(label => (field(container, label) as HTMLInputElement).value);
  /** The form as it was sent, with the answer still unknown. */
  async function openUncertain(answer?: () => Response) {
    localStorage.setItem(`${base}:form`, JSON.stringify(savedForm));
    beginCollectionOperation(localStorage, wine, null);
    advanceCollectionOutcome(localStorage, wine, { status: "uncertain" });
    const view = await open(() => data, answer); await press(view.container, "Grow your collection"); return view;
  }

  it("clears the recorded wine and keeps the rest when this window still has the saved form", async () => {
    const { container } = await openUncertain(reply);
    await press(container, "Check and send again");
    expect(shown(container)).toEqual(["", "", "My label"]);
    expect(JSON.parse(stored()!)).toEqual({ ...savedForm, producer: "", wine: "", lastConfirmedKey: id(60) });
  });

  it.each([
    ["the answer comes from the server", reply, false],
    ["the other window already had the answer", undefined, true],
  ])("leaves the form another window has moved on with, when %s", async (_what, answer, settled) => {
    const { container } = await openUncertain(answer);
    if (settled) advanceCollectionOutcome(localStorage, wine, { status: "confirmed", receipt });
    const next = JSON.stringify({ ...savedForm, producer: "Next grower", wine: "Next wine", source: "Next label" });
    localStorage.setItem(`${base}:form`, next);
    await press(container, "Check and send again");
    expect(container.textContent).toContain("Recorded in your collection.");
    // Kept as it was; only the note that this change has been dealt with is added.
    const kept = JSON.stringify({ ...JSON.parse(next), lastConfirmedKey: id(60) });
    expect(stored()).toBe(kept);
    expect(shown(container)).toEqual(["Next grower", "Next wine", "Next label"]);
    expect(container.textContent).toContain("This form was changed in another window, so that version is kept.");
    const again = await open(); await press(again.container, "Grow your collection");
    expect(stored()).toBe(kept);
    expect(shown(again.container)).toEqual(["Next grower", "Next wine", "Next label"]);
  });

  it("does not write over a saved form it can't read", async () => {
    const { container } = await openUncertain(reply);
    localStorage.setItem(`${base}:form`, "{not a form");
    await press(container, "Check and send again");
    expect(stored()).toBe("{not a form");
    expect(button(container, "Keep a copy and start fresh")).toBeTruthy();
  });
});

describe("two bottles added while another window has the same form", () => {
  const batch = { ...savedForm, producer: "", wine: "", packageId: id(8), count: "2", addLocation: id(6) };
  const confirm = (request: CollectionRequest) => {
    const add = request.command as Extract<CollectionRequest["command"], { kind: "add" }>;
    return { version: 1, kind: "collection", action: "add", operationKey: request.operationKey, tenantId: id(3), venueId: null, actorId: id(2), eventId: id(41), replayed: false, receiptId: id(42), lotId: id(7), locationId: add.locationId, bottleIds: [id(21), id(22)] };
  };
  const stored = () => JSON.parse(localStorage.getItem(`${base}:form`)!);
  const store = (form: object) => localStorage.setItem(`${base}:form`, JSON.stringify(form));
  const values = (container: ParentNode) => ["Wine", "Whole bottles", "Where the bottles are"].map((label, i) => i === 0 ? stored().packageId : (field(container, label) as HTMLInputElement).value);
  /** Sends the batch; `meanwhile` is what another window saves before the answer comes. */
  async function add(meanwhile?: object) {
    store(batch);
    const view = await open(() => data, request => {
      if (meanwhile) store(meanwhile);
      return Response.json({ actorUserId: request.actorUserId, scope: request.scope, operationKey: request.operationKey, canonicalRequest: canonicalCollectionRequest(request), receipt: confirm(request) });
    });
    await press(view.container, "Grow your collection"); await press(view.container, "Add these bottles");
    expect(view.container.textContent).toContain("Recorded in your collection.");
    return view;
  }
  const reload = async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; const view = await open(); await press(view.container, "Grow your collection"); return view; };

  it("clears the recorded bottles and keeps a place name typed in the other window", async () => {
    const { container, sent } = await add({ ...batch, locationName: "New rack" });
    expect(values(container)).toEqual(["", "1", ""]);
    expect(stored()).toMatchObject({ locationName: "New rack", lastConfirmedKey: sent[0].operationKey });
    await press(container, "Add these bottles");
    expect(sent).toHaveLength(1);
  });

  it("clears the recorded bottles, and says so, when the other window changed only the source", async () => {
    const { container, sent } = await add({ ...batch, source: "Other label" });
    expect(values(container)).toEqual(["", "1", ""]);
    expect(stored().source).toBe("Other label");
    expect(container.textContent).toContain("Recorded. The source or agreement was changed in another window, so check it before the next one.");
    await press(container, "Add these bottles");
    expect(sent).toHaveLength(1);
  });

  it("keeps the same wine entered again from another source over a reload, and never calls it recorded", async () => {
    const { container, sent } = await add();
    await press(container, "Clear edited form");
    expect(stored().lastConfirmedKey).toBe(sent[0].operationKey);
    const next = { ...batch, source: "Other label" };
    store({ ...next, lastConfirmedKey: sent[0].operationKey });
    expect(values((await reload()).container)).toEqual([id(8), "2", id(6)]);
    // A form saved before the key was kept over a clear.
    store(next);
    const again = await reload();
    expect(values(again.container)).toEqual([id(8), "2", id(6)]);
    expect(again.container.textContent).not.toContain("ready for the next one");
    // It is remembered, so making the entry equal to the recorded one doesn't lose it either.
    await type(field(again.container, "Original source"), "My label");
    expect(values((await reload()).container)).toEqual([id(8), "2", id(6)]);
  });
});

describe("a form another window has saved since", () => {
  const stored = () => JSON.parse(localStorage.getItem(`${base}:form`)!);
  const newer = { ...savedForm, producer: "Next grower", wine: "Next wine", locationName: "New rack" };

  it("keeps the other window's fields when this one edits", async () => {
    const { container } = await openForms();
    localStorage.setItem(`${base}:form`, JSON.stringify(newer));
    await type(field(container, "Original source"), "Back label");
    expect(stored()).toEqual({ ...newer, source: "Back label" });
    expect((field(container, "Producer") as HTMLInputElement).value).toBe("Next grower");
    expect(container.textContent).toContain("This form was changed in another window. That version is shown here, with your change.");
  });

  it("shows it instead of clearing it", async () => {
    const { container } = await openForms();
    localStorage.setItem(`${base}:form`, JSON.stringify(newer));
    await press(container, "Clear edited form");
    expect(stored()).toEqual(newer);
    expect((field(container, "Producer") as HTMLInputElement).value).toBe("Next grower");
    expect(container.textContent).toContain("Nothing was cleared.");
    await press(container, "Clear edited form");
    expect(stored()).toEqual({ ...savedForm, producer: "", wine: "", source: "", consent: false });
  });

  it("writes nothing over one it can't read", async () => {
    const { container } = await openForms();
    localStorage.setItem(`${base}:form`, "{not a form");
    await type(field(container, "Original source"), "Back label");
    expect(localStorage.getItem(`${base}:form`)).toBe("{not a form");
    expect(button(container, "Keep a copy and start fresh")).toBeTruthy();
  });
});

describe("moving a bottle", () => {
  const moveReply = (request: CollectionRequest) => ({ actorUserId: request.actorUserId, scope: request.scope, operationKey: request.operationKey, canonicalRequest: canonicalCollectionRequest(request),
    receipt: { version: 1, kind: "collection", action: "move", operationKey: request.operationKey, tenantId: id(3), venueId: null, actorId: id(2), eventId: id(40), replayed: false,
      bottleId: id(5), locationId: id(16), postState: { stateVersion: 1, bottleId: id(5), tenantId: id(3), venueId: null } } });
  const move = collectionRequestSchema.parse({ version: 1, actorUserId: data.actorUserId, scope: data.scope, operationKey: id(50), command: { version: 1, kind: "move", bottleId: id(5), locationId: id(16), expectedVersion: 0 } });
  const movedData: CollectionWorkspace = { ...data, bottles: [{ ...bottle, locationId: id(16), stateVersion: 1 }, { ...bottle, id: id(15) }] };
  const otherTabDraft = JSON.stringify({ selected: id(15), destination: "", expectedVersion: 0, photoKind: "label", photoRights: true, photoTime: "2026-10-10T12:00" });
  const openBottle = async (current: () => CollectionWorkspace, answer?: (request: CollectionRequest) => Response, saved = JSON.stringify(savedBottle)) => {
    localStorage.setItem(`${base}:bottle-form`, saved);
    const view = await open(current, answer); await press(view.container, "Bottle details · Private Cuvée"); return view;
  };
  const changedText = "This bottle changed. Check where it is now, then try again.";

  it("says nothing about versions and sends the version that was selected", async () => {
    const { container, sent } = await openBottle(() => data);
    expect(container.textContent).not.toMatch(/version/i);
    expect(container.textContent).not.toContain(changedText);
    expect(field(container, "What the photo shows")).toBeTruthy();
    await press(container, "Record the move");
    expect(sent.map(request => request.command)).toEqual([{ version: 1, kind: "move", bottleId: id(5), locationId: id(16), expectedVersion: 0 }]);
  });

  it("explains a bottle that changed, and moves it only after a person has looked", async () => {
    const { container, sent } = await openBottle(() => ({ ...data, bottles: [{ ...bottle, stateVersion: 2 }] }));
    expect(container.textContent).toContain(changedText);
    expect(container.textContent).not.toMatch(/version/i);
    expect(button(container, "Record the move").disabled).toBe(true);
    await press(container, "I’ve checked where it is");
    expect(container.textContent).not.toContain(changedText);
    await type(field(container, "Move this sealed bottle to"), id(16));
    await press(container, "Record the move");
    expect(sent.map(request => request.command)).toMatchObject([{ kind: "move", expectedVersion: 2 }]);
  });

  it("does not call a bottle changed because of this person's own move", async () => {
    let moved = false;
    const { container } = await openBottle(() => moved ? { ...data, bottles: [{ ...bottle, locationId: id(16), stateVersion: 1 }] } : data, request => {
      moved = true;
      return Response.json(moveReply(request));
    });
    await press(container, "Record the move");
    expect(container.textContent).toContain("Now in Warm room");
    expect(container.textContent).not.toContain(changedText);
    expect(JSON.parse(localStorage.getItem(`${base}:bottle-form`)!)).toEqual({ ...savedBottle, destination: "", expectedVersion: 1 });
  });

  it("leaves another tab's saved details alone when that tab made the move", async () => {
    let moved = false;
    const { container } = await openBottle(() => moved ? movedData : data);
    moved = true;
    beginCollectionOperation(localStorage, move, null);
    advanceCollectionOutcome(localStorage, move, { status: "confirmed", receipt: moveReply(move).receipt });
    localStorage.setItem(`${base}:bottle-form`, otherTabDraft);
    await act(async () => window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })));
    expect(container.textContent).toContain("Now in Warm room");
    expect(localStorage.getItem(`${base}:bottle-form`)).toBe(otherTabDraft);
    expect(container.textContent).toContain(changedText);
  });

  it("follows its own move without replacing details another tab saved meanwhile", async () => {
    let moved = false;
    const { container } = await openBottle(() => moved ? movedData : data, request => {
      moved = true; localStorage.setItem(`${base}:bottle-form`, otherTabDraft); return Response.json(moveReply(request));
    });
    await press(container, "Record the move");
    expect(container.textContent).toContain("Now in Warm room");
    expect(container.textContent).not.toContain(changedText);
    expect(localStorage.getItem(`${base}:bottle-form`)).toBe(otherTabDraft);
  });

  it("follows a move that is sent again after the page was reloaded", async () => {
    let moved = false;
    beginCollectionOperation(localStorage, move, null);
    advanceCollectionOutcome(localStorage, move, { status: "uncertain" });
    const { container } = await openBottle(() => moved ? movedData : data, request => { moved = true; return Response.json(moveReply(request)); });
    await press(container, "Check and send again");
    expect(container.textContent).toContain("Now in Warm room");
    expect(container.textContent).not.toContain(changedText);
    expect(JSON.parse(localStorage.getItem(`${base}:bottle-form`)!)).toMatchObject({ destination: "", expectedVersion: 1 });
  });

  it("keeps another tab's new destination for the same bottle when an earlier move is sent again after a reload", async () => {
    let moved = false;
    const threeRooms = (from: CollectionWorkspace): CollectionWorkspace => ({ ...from, locations: [...data.locations, { id: id(26), name: "Far room", parentId: null, kind: "personal_cellar" }] });
    beginCollectionOperation(localStorage, move, null);
    advanceCollectionOutcome(localStorage, move, { status: "uncertain" });
    const otherDestination = JSON.stringify({ ...savedBottle, destination: id(26) });
    const { container, sent } = await openBottle(() => threeRooms(moved ? movedData : data), request => { moved = true; return Response.json(moveReply(request)); }, otherDestination);
    await press(container, "Check and send again");
    expect(sent).toEqual([move]);
    expect(container.textContent).toContain("Now in Warm room");
    expect(localStorage.getItem(`${base}:bottle-form`)).toBe(otherDestination);
    expect((field(container, "Move this sealed bottle to") as HTMLSelectElement).value).toBe(id(26));
    expect(container.textContent).toContain(changedText);
  });

  it("still says the bottle changed when a retry sends nothing because another tab already confirmed it", async () => {
    let moved = false;
    beginCollectionOperation(localStorage, move, null);
    advanceCollectionOutcome(localStorage, move, { status: "uncertain" });
    const { container, sent } = await openBottle(() => moved ? movedData : data);
    moved = true;
    advanceCollectionOutcome(localStorage, move, { status: "confirmed", receipt: moveReply(move).receipt });
    await press(container, "Check and send again");
    expect(sent).toEqual([]);
    await act(async () => window.dispatchEvent(new CustomEvent("terroir:session-changed", { detail: { reason: "visibility" } })));
    expect(container.textContent).toContain("Now in Warm room");
    expect(localStorage.getItem(`${base}:bottle-form`)).toBe(JSON.stringify(savedBottle));
    expect(container.textContent).toContain(changedText);
  });

  it("tells two places with the same name apart where the bottle is shown", async () => {
    const { container } = await openBottle(() => ({ ...data, locations: data.locations.map(place => ({ ...place, name: "Room" })) }));
    expect(container.textContent).toContain("Now in Room · …00000006");
    expect(container.querySelector("article")?.textContent).toContain("Room · …00000006");
  });
});
