import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { CollectionClient } from "./collection-client";

const id = (n: number) => `00000000-0000-0000-0000-${n.toString().padStart(12, "0")}`;
const identity = (n: number, wine: string) => ({ package_id: id(n), wine_id: id(n + 1), producer_name: "Grower", wine_name: wine, vintage_kind: "year" as const, vintage_year: 2021, volume_ml: 750 });
const red = identity(30, "Red Hill"), blue = identity(40, "Blue Hill");
const bottle = { id: id(5), lotId: id(7), locationId: id(6), stateVersion: 0, status: "sealed" as const, remainingMl: 750, identity: red };
const data: CollectionWorkspace = { actorUserId: id(1), scope: { actorId: id(2), tenantId: id(3) }, tenantName: "House", identities: [red, blue], photos: [],
  locations: [{ id: id(6), name: "Cellar", parentId: null, kind: "personal_cellar" }, { id: id(16), name: "Rack", parentId: id(6), kind: "bin" }],
  bottles: [bottle, { ...bottle, id: id(15), locationId: id(16), status: "open", identity: blue }] };
const roots: Root[] = [];

beforeEach(() => { (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); vi.stubGlobal("fetch", vi.fn(async () => Response.json(data))); });
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.innerHTML = ""; localStorage.clear(); vi.unstubAllGlobals(); });

async function mount() {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<CollectionClient selector={`?tenantId=${id(3)}`} />));
  return container;
}
const find = (container: ParentNode, words: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === words);
const press = (container: ParentNode, words: string) => act(async () => find(container, words)!.click());
const field = (container: ParentNode, words: string) => [...container.querySelectorAll("label")].find((item) => item.textContent?.startsWith(words))!.querySelector<HTMLInputElement | HTMLSelectElement>("input,select")!;
async function fill(control: HTMLInputElement | HTMLSelectElement, value: string) {
  const select = control instanceof HTMLSelectElement;
  await act(async () => { Object.getOwnPropertyDescriptor(select ? HTMLSelectElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(control, value); control.dispatchEvent(new Event(select ? "change" : "input", { bubbles: true })); });
}
async function pick(control: Element, name: string) {
  Object.defineProperty(control, "files", { configurable: true, value: [new File(["x"], name, { type: "image/png" })] });
  await act(async () => control.dispatchEvent(new Event("change", { bubbles: true })));
}
const search = (container: ParentNode) => container.querySelector<HTMLInputElement>('input[type="search"]')!;
const row = (container: ParentNode, wine: string) => [...container.querySelectorAll("article")].find((item) => item.querySelector("h3")?.textContent === wine)!;

describe("the open bottle form", () => {
  it("keeps the same form, file, focus and bottle name when a filter would hide the bottle", async () => {
    const container = await mount();
    await press(row(container, "Red Hill"), "Move or add a photo");
    const file = field(container, "Your image"); await pick(file, "red.png");
    search(container).focus(); await fill(search(container), "blue");
    expect(field(container, "Your image")).toBe(file);
    expect(document.activeElement).toBe(search(container));
    expect(row(container, "Red Hill").textContent).toContain(id(5));
    expect(row(container, "Red Hill").textContent).toContain("Outside your filter");
    expect(container.textContent).toContain("Showing 1 of 2 bottles");
  });

  it("stays closed through filtering once a person closed it", async () => {
    const container = await mount();
    await press(row(container, "Red Hill"), "Move or add a photo");
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Close action panel"]')!.click());
    await fill(search(container), "blue"); await fill(search(container), "");
    expect(find(container, "Bottle details · Red Hill")!.getAttribute("aria-expanded")).toBe("false");
  });

  it("asks before another bottle replaces unsent work, and starts the next one clean", async () => {
    const container = await mount();
    await press(row(container, "Red Hill"), "Move or add a photo");
    await fill(field(container, "Move this sealed bottle to"), id(16)); await fill(field(container, "What the photo shows"), "representative");
    await press(row(container, "Blue Hill"), "Add a photo");
    expect((field(container, "Move this sealed bottle to") as HTMLSelectElement).value).toBe(id(16));
    await press(container, "Keep my work");
    expect((field(container, "Move this sealed bottle to") as HTMLSelectElement).value).toBe(id(16));
    // It names the bottle it would discard, and gives the keyboard its place back.
    expect(document.activeElement).toBe(find(row(container, "Blue Hill"), "Add a photo"));
    await press(row(container, "Blue Hill"), "Add a photo");
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("You have unsent work for Grower, Red Hill, 2021, Cellar");
    await press(container, "Discard and open this");
    expect(find(container, "Bottle details · Blue Hill")).toBeTruthy();
    expect(container.textContent).not.toContain("Move this sealed bottle to");
    expect((field(container, "What the photo shows") as HTMLSelectElement).value).toBe("exact_bottle");
  });

  it("asks before a changed photo kind alone is lost", async () => {
    const container = await mount();
    await press(row(container, "Red Hill"), "Move or add a photo");
    await fill(field(container, "What the photo shows"), "label");
    await press(row(container, "Blue Hill"), "Add a photo");
    expect(find(container, "Discard and open this")).toBeTruthy();
  });

  it("lets a filter take the bottle once its form is closed and empty, and not while it holds work", async () => {
    const container = await mount();
    const close = () => act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Close action panel"]')!.click());
    await press(row(container, "Red Hill"), "Move or add a photo");
    await fill(search(container), "blue");
    await fill(field(container, "Move this sealed bottle to"), id(16));
    await close();
    expect(row(container, "Red Hill").textContent).toContain("until its change is finished");
    await press(container, "Bottle details · Red Hill");
    await fill(field(container, "Move this sealed bottle to"), "");
    await close();
    expect(row(container, "Red Hill")).toBeUndefined();
    expect(document.activeElement?.id).toBe("bottles-heading");
  });

  it("asks for consent again when the photo changes, never saves consent, and warns before leaving", async () => {
    const container = await mount();
    await press(row(container, "Red Hill"), "Move or add a photo");
    await pick(field(container, "Your image"), "one.png");
    const consent = () => field(container, "I created this still image") as HTMLInputElement;
    await act(async () => consent().click());
    expect(consent().checked).toBe(true);
    expect(Object.values({ ...localStorage }).join()).not.toContain('"photoRights":true');
    await pick(field(container, "Your image"), "two.png");
    expect(consent().checked).toBe(false);
    const leave = () => { const event = new Event("terroir:workspace-navigation", { cancelable: true }); act(() => { window.dispatchEvent(event); }); return event.defaultPrevented; };
    expect(leave()).toBe(true);
    await press(container, "Remove photo");
    expect(leave()).toBe(false);
  });
});

describe("finding bottles", () => {
  it("filters by status and names each action after its bottle", async () => {
    const container = await mount();
    expect(find(row(container, "Red Hill"), "Move or add a photo")!.getAttribute("aria-label")).toBe("Move or add a photo, Grower, Red Hill, 2021, 750 ml, Cellar");
    const openChip = [...container.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Filter by bottle status"] button')].find((item) => item.textContent?.startsWith("Open"))!;
    await act(async () => openChip.click());
    expect([...container.querySelectorAll("article h3")].map((item) => item.textContent)).toEqual(["Blue Hill"]);
  });

  it("counts nested places, focuses the results, and a second press shows everything", async () => {
    const container = await mount();
    const place = (name: string) => [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((item) => item.textContent?.startsWith(name))!;
    const rack = [...container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].at(-1)!;
    expect(place("Cellar").textContent).toContain("2 bottles");
    expect(place("Cellar").textContent).toContain("personal cellar");
    expect(rack.textContent).toContain("bin");
    await act(async () => rack.click());
    expect(document.activeElement?.id).toBe("bottles-heading");
    expect(container.textContent).toContain("Showing 1 of 1 bottle in");
    await act(async () => rack.click());
    expect(container.textContent).toContain("Showing 2 of 2 bottles");
  });
});
