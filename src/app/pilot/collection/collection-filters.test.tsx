import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { CollectionClient } from "./collection-client";
import { countCollectionStatuses, indexPrimaryPhotos } from "./collection-filters";
import { filterInventory } from "./inventory-export";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const {
      children, initial: _initial, layout: _layout, layoutId: _id,
      layoutDependency: _dependency, animate: _animate, transition: _transition, whileTap: _tap, ...dom
    } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});

const id = (n: number) => `00000000-0000-0000-0000-${n.toString().padStart(12, "0")}`;
const syrah = {
  package_id: id(8), wine_id: id(9), producer_name: "Domaine Étoile", wine_name: "Côte-Rôtie",
  vintage_kind: "year" as const, vintage_year: 2019, volume_ml: 750,
};
const riesling = {
  package_id: id(18), wine_id: id(19), producer_name: "River Slope", wine_name: "Alte Reben",
  vintage_kind: "year" as const, vintage_year: 2022, volume_ml: 750,
};
const champagne = {
  package_id: id(28), wine_id: id(29), producer_name: "Maison Nord", wine_name: "Brut Réserve",
  vintage_kind: "non_vintage" as const, vintage_year: null, volume_ml: 750,
};

const workspace: CollectionWorkspace = {
  actorUserId: id(1),
  scope: { actorId: id(2), tenantId: id(3) },
  tenantName: "Private Cellar",
  locations: [
    { id: id(6), name: "Home cellar", parentId: null, kind: "personal_cellar" },
    { id: id(16), name: "Top rack", parentId: id(6), kind: "bin" },
    { id: id(17), name: "Dining cooler", parentId: id(6), kind: "bin" },
  ],
  bottles: [
    { id: id(5), lotId: id(7), locationId: id(16), stateVersion: 0, status: "sealed", remainingMl: 750, identity: syrah },
    { id: id(15), lotId: id(17), locationId: id(17), stateVersion: 1, status: "open", remainingMl: 350, identity: riesling },
    { id: id(25), lotId: id(27), locationId: id(16), stateVersion: 2, status: "closed", remainingMl: 0, identity: champagne },
  ],
  identities: [syrah, riesling, champagne],
  photos: [
    { id: id(40), bottleId: id(5), semantics: "representative", capturedAt: "2026-10-12T12:00:00Z", recordedAt: "2026-10-12T12:00:00Z" },
    { id: id(41), bottleId: id(5), semantics: "exact_bottle", capturedAt: "2026-10-10T12:00:00Z", recordedAt: "2026-10-10T12:00:00Z" },
    { id: id(42), bottleId: id(5), semantics: "exact_bottle", capturedAt: "2026-10-11T12:00:00Z", recordedAt: "2026-10-11T12:00:00Z" },
    { id: id(43), bottleId: id(15), semantics: "label", capturedAt: "2026-10-09T12:00:00Z", recordedAt: "2026-10-09T12:00:00Z" },
  ],
};

const roots: Root[] = [];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: false, media: "", onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  });
});

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function mount(data: CollectionWorkspace = workspace) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(data)));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(<CollectionClient selector={`?tenantId=${id(3)}`} />));
  return container;
}

const searchInput = (container: ParentNode) => container.querySelector<HTMLInputElement>('input[type="search"]')!;
const clearSearchButton = (container: ParentNode) => container.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]');
const statusChip = (container: ParentNode, labelStart: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Filter by bottle status"] button')]
    .find((node) => node.textContent?.startsWith(labelStart));
const wineHeadings = (container: ParentNode) => [...container.querySelectorAll("article h3")].map((node) => node.textContent);
const summary = (container: ParentNode) => [...container.querySelectorAll("summary")].find((node) => node.textContent?.includes("Sort or filter"))!;

async function typeSearch(container: ParentNode, value: string) {
  await act(async () => {
    const input = searchInput(container);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("collection quick status filters, inline search clear, and indexing", () => {
  it("filters by status with cross-filtered counts, check indicator, and collapsed summary badge", async () => {
    const container = await mount();
    expect(statusChip(container, "All")!.textContent).toBe("All (3)");
    expect(statusChip(container, "Sealed")!.textContent).toBe("Sealed (1)");
    expect(statusChip(container, "Open")!.textContent).toBe("Open (1)");
    expect(statusChip(container, "Closed")!.textContent).toBe("Closed (1)");
    expect(statusChip(container, "All")!.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(statusChip(container, "Open")!.querySelector('svg[aria-hidden="true"]')).toBeNull();
    expect(summary(container).textContent).not.toContain("active");

    for (const button of container.querySelectorAll('[role="group"][aria-label="Filter by bottle status"] button')) {
      expect(button.className).toContain("min-h-11");
    }

    await act(async () => statusChip(container, "Open")!.click());
    expect(statusChip(container, "Open")!.getAttribute("aria-pressed")).toBe("true");
    expect(statusChip(container, "Open")!.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(wineHeadings(container)).toEqual(["Alte Reben"]);
    expect(summary(container).textContent).not.toContain("active");
    expect([...container.querySelectorAll("details label")].map((node) => node.textContent?.replace(/All places.*/, "").replace(/Wine A.*/, ""))).toEqual(["Place", "Sort bottles"]);

    const sortSelect = [...container.querySelectorAll("details label")]
      .find((node) => node.textContent?.startsWith("Sort bottles"))!
      .querySelector<HTMLSelectElement>("select")!;
    await act(async () => {
      sortSelect.value = "vintage";
      sortSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(summary(container).textContent).toContain("1 active");

    await typeSearch(container, "top rack");
    expect(statusChip(container, "All")!.textContent).toBe("All (2)");
    expect(statusChip(container, "Sealed")!.textContent).toBe("Sealed (1)");
    expect(statusChip(container, "Open")!.textContent).toBe("Open (0)");
    expect(statusChip(container, "Closed")!.textContent).toBe("Closed (1)");
    expect(wineHeadings(container)).toEqual([]);

    await act(async () => statusChip(container, "Sealed")!.click());
    expect(wineHeadings(container)).toEqual(["Côte-Rôtie"]);
  });

  it("clears only the search query via the 44px inline button and returns focus to the input", async () => {
    const container = await mount();
    expect(clearSearchButton(container)).toBeNull();

    await act(async () => statusChip(container, "Open")!.click());
    await typeSearch(container, "alte");
    const clear = clearSearchButton(container)!;
    expect(clear.className).toContain("size-11");
    expect(clear.closest("label")).toBeNull();

    const focusSpy = vi.spyOn(searchInput(container), "focus");
    await act(async () => clear.click());
    expect(searchInput(container).value).toBe("");
    expect(clearSearchButton(container)).toBeNull();
    expect(statusChip(container, "Open")!.getAttribute("aria-pressed")).toBe("true");
    expect(wineHeadings(container)).toEqual(["Alte Reben"]);
    expect(focusSpy).toHaveBeenCalledWith();
  });

  it("indexes each bottle's primary photo by semantics, recordedAt, and id in one pass", () => {
    const indexed = indexPrimaryPhotos(workspace.photos);
    expect(indexed.get(id(5))?.id).toBe(id(42));
    expect(indexed.get(id(15))?.id).toBe(id(43));
    expect(indexed.get(id(25))).toBeUndefined();
  });

  it("keeps status counts and Schwartzian sorting aligned across all sort modes", () => {
    expect(countCollectionStatuses(workspace, "", id(16))).toEqual({ all: 2, sealed: 1, open: 0, closed: 1 });
    expect(filterInventory(workspace, "", "", "", "wine").map((b) => b.id)).toEqual([id(15), id(25), id(5)]);
    expect(filterInventory(workspace, "", "", "", "location").map((b) => b.id)).toEqual([id(15), id(5), id(25)]);
    expect(filterInventory(workspace, "", "", "", "vintage").map((b) => b.id)).toEqual([id(15), id(5), id(25)]);
    expect(filterInventory(workspace, "", "", "", "status").map((b) => b.id)).toEqual([id(25), id(15), id(5)]);
  });
});
