import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalCollectionRequest, collectionRequestSchema, type CollectionRequest, type CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { requestPilotVisibilityCheck, requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { CollectionClient } from "./collection-client";

const id = (n: number) => `00000000-0000-0000-0000-${n.toString().padStart(12, "0")}`;
const identity = { package_id: id(30), wine_id: id(31), producer_name: "Grower", wine_name: "Red Hill", vintage_kind: "year" as const, vintage_year: 2021, volume_ml: 750 };
const data: CollectionWorkspace = { actorUserId: id(1), scope: { actorId: id(2), tenantId: id(3) }, tenantName: "House", identities: [identity], photos: [],
  locations: [{ id: id(6), name: "Cellar", parentId: null, kind: "personal_cellar" }],
  bottles: [{ id: id(5), lotId: id(7), locationId: id(6), stateVersion: 0, status: "sealed", remainingMl: 750, identity }] };
const recorded = (r: CollectionRequest) => Response.json({ actorUserId: r.actorUserId, scope: r.scope, operationKey: r.operationKey, canonicalRequest: canonicalCollectionRequest(r),
  receipt: { version: 1, kind: "collection", action: "photo", operationKey: r.operationKey, tenantId: r.scope.tenantId, venueId: null, actorId: r.scope.actorId, eventId: id(25), replayed: false, receiptId: id(26), photoId: id(27), bottleId: id(5), objectPath: r.command.kind === "photo" ? r.command.objectPath : "" } });
const roots: Root[] = [];
/** How the server answers when the collection is read. */
let read: () => Response | Promise<Response>;
/** How the server answers a photo it is asked to keep. */
let keep: (request: CollectionRequest) => Response;
let kept: CollectionRequest[];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); kept = []; keep = recorded; read = () => Response.json(data);
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return read();
    const request = collectionRequestSchema.parse(JSON.parse(init.body instanceof FormData ? String(init.body.get("operation")) : String(init.body)));
    if (new Headers(init.headers).get("X-Terroir-Photo-Mode") === "validate") return Response.json({ validated: true, canonicalRequest: canonicalCollectionRequest(request) });
    kept.push(request);
    return keep(request);
  }));
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; localStorage.clear(); vi.unstubAllGlobals(); });

const find = (container: ParentNode, words: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === words);
const press = (container: ParentNode, words: string) => act(async () => find(container, words)!.click());
const field = (container: ParentNode, words: string) => [...container.querySelectorAll("label")].find((item) => item.textContent?.startsWith(words))!.querySelector<HTMLInputElement>("input")!;
const consent = (container: ParentNode) => field(container, "I created this still image");
const settle = (done: () => boolean) => vi.waitFor(async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); expect(done()).toBe(true); });
const leave = () => { const event = new Event("terroir:workspace-navigation", { cancelable: true }); act(() => { window.dispatchEvent(event); }); return event.defaultPrevented ? "stayed" : "left"; };

async function mount() {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<CollectionClient selector={`?tenantId=${id(3)}`} />));
  await press(container, "Move or add a photo");
  return container;
}
async function choose(container: ParentNode, name: string) {
  const input = field(container, "Your image");
  Object.defineProperty(input, "files", { configurable: true, value: [new File([name], name, { type: "image/png" })] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}
async function takenAt(container: ParentNode, value: string) {
  const input = field(container, "When the photo was taken");
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
}
async function save(container: ParentNode, name: string) {
  await choose(container, name); await takenAt(container, "2026-10-10T12:00");
  await act(async () => consent(container).click());
  await press(container, "Save photo");
}

describe("a photo that was sent", () => {
  it("is put down once, and leaves the next photo of the same bottle alone", async () => {
    const container = await mount();
    await save(container, "first.png");
    await settle(() => container.textContent!.includes("Recorded in your collection.") && !container.textContent!.includes("first.png"));
    expect(consent(container).checked).toBe(false);
    await choose(container, "second.png"); await takenAt(container, "2026-10-11T12:00");
    await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain("Not saved yet: second.png");
    expect(field(container, "When the photo was taken").value).toBe("2026-10-11T12:00");
    await act(async () => consent(container).click());
    await press(container, "Save photo");
    await settle(() => kept.length === 2 && !container.textContent!.includes("second.png"));
  });

  it("can be taken off this screen when its answer was lost, so a person can still leave", async () => {
    keep = () => Response.json({}, { status: 503 });
    const container = await mount();
    await save(container, "first.png");
    await settle(() => container.textContent!.includes("Change not confirmed yet"));
    expect(leave()).toBe("stayed");
    expect(find(container, "Remove photo")!.disabled).toBe(false);
    await press(container, "Remove photo");
    expect(leave()).toBe("left");
    // The saved change is still there to be checked and sent again, exactly as it was.
    expect(container.textContent).toContain("Change not confirmed yet");
    keep = recorded;
    await press(container, "Check and send again");
    await settle(() => container.textContent!.includes("Recorded in your collection."));
    expect(kept[1]).toEqual(kept[0]);
  });

  it("lets a person leave or sign out while the page can't be used, and is still there when it can", async () => {
    const container = await mount();
    await choose(container, "first.png");
    act(() => { expect(requestWorkspaceNavigation("sign-out")).toBe(false); });
    read = () => Response.json({}, { status: 503 });
    await act(async () => requestPilotVisibilityCheck());
    await settle(() => container.textContent!.includes("Your collection didn’t load."));
    expect(find(container, "Remove photo")!.closest("[hidden]")).not.toBeNull();
    expect(requestWorkspaceNavigation("sign-out")).toBe(true);
    expect(leave()).toBe("left");
    read = () => Response.json(data);
    await press(container, "Try again");
    await settle(() => !find(container, "Remove photo")!.closest("[hidden]"));
    expect(container.textContent).toContain("Not saved yet: first.png");
    expect(leave()).toBe("stayed");
  });

  it("holds the page while the collection is read again after another change, when its links are still there", async () => {
    const container = await mount();
    await choose(container, "one.png");
    let answer = () => {};
    read = () => new Promise((done) => { answer = () => done(Response.json(data)); });
    keep = (r) => Response.json({ actorUserId: r.actorUserId, scope: r.scope, operationKey: r.operationKey, canonicalRequest: canonicalCollectionRequest(r),
      receipt: { version: 1, kind: "collection", action: "location", operationKey: r.operationKey, tenantId: r.scope.tenantId, venueId: null, actorId: r.scope.actorId, eventId: id(25), replayed: false, receiptId: id(26), locationId: id(28) } });
    await press(container, "Grow your collection");
    const name = field(container, "Place name");
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Hall"); name.dispatchEvent(new Event("input", { bubbles: true })); });
    await press(container, "Add this place");
    await settle(() => kept.length === 1);
    expect(leave()).toBe("stayed");
    await act(async () => answer());
    expect(leave()).toBe("stayed");
  });

  /** Saves a place while a photo is chosen, and leaves the read after it to `read`. */
  async function saveAPlace(container: ParentNode) {
    keep = (r) => Response.json({ actorUserId: r.actorUserId, scope: r.scope, operationKey: r.operationKey, canonicalRequest: canonicalCollectionRequest(r),
      receipt: { version: 1, kind: "collection", action: "location", operationKey: r.operationKey, tenantId: r.scope.tenantId, venueId: null, actorId: r.scope.actorId, eventId: id(25), replayed: false, receiptId: id(26), locationId: id(28) } });
    await press(container, "Grow your collection");
    const name = field(container, "Place name");
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Hall"); name.dispatchEvent(new Event("input", { bubbles: true })); });
    await press(container, "Add this place");
    await settle(() => kept.length === 1);
  }

  it.each(["failed", "slow"])("holds the page after another change, and can be removed there (the read after it: %s)", async (outcome) => {
    const container = await mount();
    await choose(container, "one.png");
    read = () => outcome === "slow" ? new Promise(() => {}) : Response.json({}, { status: 503 });
    await saveAPlace(container);
    if (outcome === "failed") await settle(() => container.textContent!.includes("Your collection didn’t load."));
    expect(find(container, "Remove photo")!.closest("[hidden]")).toBeNull();
    expect(leave()).toBe("stayed");
    await press(container, "Remove photo");
    expect(container.textContent).not.toContain("one.png");
    expect(leave()).toBe("left");
  });

  it.each(["failed", "slow"])("shows nothing after a return to the tab until a read says whose collection it is (the read after a change: %s)", async (outcome) => {
    const container = await mount();
    await act(async () => requestPilotVisibilityCheck());
    await settle(() => !find(container, "Grow your collection")!.closest("[hidden]"));
    await choose(container, "one.png");
    read = () => outcome === "slow" ? new Promise(() => {}) : Response.json({}, { status: 503 });
    await saveAPlace(container);
    if (outcome === "failed") await settle(() => container.textContent!.includes("Your collection didn’t load."));
    // Someone else can have signed in from another window. What can't be seen can't be removed, so it holds nobody.
    expect(find(container, "Remove photo")!.closest("[hidden]")).not.toBeNull();
    expect(leave()).toBe("left");
    if (outcome === "slow") return;
    read = () => Response.json(data);
    await press(container, "Try again");
    await settle(() => !find(container, "Remove photo")!.closest("[hidden]"));
    expect(container.textContent).toContain("one.png");
    expect(leave()).toBe("stayed");
  });

  it("holds nobody when its check ends after the page was hidden and can't be read", async () => {
    const container = await mount(), answer = vi.mocked(fetch).getMockImplementation()!;
    let checked = () => {};
    vi.mocked(fetch).mockImplementation((url, init) => init?.method === "POST" ? new Promise((done) => { checked = () => done(answer(url, init)); }) : answer(url, init));
    await save(container, "first.png");
    await settle(() => vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "POST"));
    // The reason is above the bottles, so it is brought to whoever pressed a link below it.
    const shown = vi.fn();
    for (const one of container.querySelectorAll<HTMLElement>('[role="status"]')) one.scrollIntoView = () => shown(one.textContent);
    expect([leave(), shown.mock.calls.length]).toEqual(["stayed", 1]);
    read = () => Response.json({}, { status: 503 });
    await act(async () => requestPilotVisibilityCheck());
    await settle(() => container.textContent!.includes("Your collection didn’t load."));
    expect(leave()).toBe("stayed");
    await act(async () => checked());
    await settle(() => leave() === "left");
    expect(kept).toEqual([]);
  });

  it("stops asking for a photo to be saved once there is none", async () => {
    const container = await mount();
    await choose(container, "first.png");
    expect(leave()).toBe("stayed");
    expect(container.textContent).toContain("Your photo isn’t saved yet.");
    await press(container, "Remove photo");
    expect(container.textContent).not.toContain("Your photo isn’t saved yet.");
  });
});
