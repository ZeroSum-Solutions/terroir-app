import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUSINESS,
  VENUE,
  countProposalSummary,
  countResult,
  executedResult,
  proposalView,
} from "@/domains/agents/proposal-view.test-helper";
import { TodayInbox, type CountProposalItem } from "./today-inbox";
import { foldInboxText, matchesInboxSearch } from "./today-inbox-index";

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const scope = { businessId: BUSINESS, venueId: VENUE };

vi.mock("motion/react", () => ({
  motion: {
    button: (props: Record<string, unknown>) => {
      const { children, whileTap: _tap, transition: _transition, ...dom } = props;
      return createElement("button", dom, children as ReactNode);
    },
  },
}));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: true, media: "", onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const baseSummary = proposalView().summary;
const barolo = proposalView({
  id: id(10), status: "pending", createdAt: "2026-12-01T12:00:00Z",
  summary: { ...baseSummary, producerName: "Domaine Étoile", wineName: "Cuvée Réserve", vintageYear: 2019, volumeMl: 750, packageCount: "6", packageKind: "bottle", sourceRef: "INV-204" },
});
const chablis = proposalView({
  id: id(11), status: "executed", result: executedResult(), createdAt: "2026-12-01T11:00:00Z",
  summary: { ...baseSummary, producerName: "Raveneau", wineName: "Chablis", vintageYear: 2021, volumeMl: 750, packageCount: "3", packageKind: "bottle" },
});
const rejected = proposalView({
  id: id(12), status: "rejected", createdAt: "2026-12-01T10:00:00Z",
  summary: { ...baseSummary, producerName: "Selosse", wineName: "Initial", vintageYear: null, vintageKind: "non_vintage", volumeMl: 750, packageCount: "2", packageKind: "bottle" },
});
const undoneCount = countProposalSummary({
  id: id(13), status: "executed", undoState: "undone", result: countResult(), undoResult: countResult(), createdAt: "2026-12-01T09:00:00Z",
}) as CountProposalItem;

const noop = () => undefined;

async function mount(proposals = [barolo, chablis, rejected], countProposals: readonly CountProposalItem[] = [undoneCount]) {
  await act(async () => root.render(
    <TodayInbox
      proposals={proposals}
      countProposals={countProposals}
      scope={scope}
      canDecideReceiving
      canDecideCounts
      onReceiptDecided={noop}
      onReceiptRead={noop}
      onCountDecided={noop}
      onCountRead={noop}
    />,
  ));
}

const pill = (groupLabel: string, labelStart: string) =>
  [...container.querySelectorAll<HTMLButtonElement>(`[aria-label="${groupLabel}"] button`)]
    .find((node) => node.textContent?.startsWith(labelStart));
const searchInput = () => container.querySelector<HTMLInputElement>('input[type="search"]');
const clearSearchButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]');
const clearFiltersButton = () => [...container.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent === "Clear filters");
const cardIds = () => [...container.querySelectorAll("article")].map((el) => el.getAttribute("data-proposal-id") ?? el.getAttribute("data-count-proposal-id"));

async function typeSearch(value: string) {
  await act(async () => {
    const input = searchInput()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("TodayInbox cross-filtered counts, diacritic search, and inline clear", () => {
  it("matches diacritics via ASCII search and updates cross-filtered pill counts with active check icons", async () => {
    expect(matchesInboxSearch({ kind: "receiving", proposal: barolo }, "cuvee etoile")).toBe(true);
    await mount();
    const liveRegion = container.querySelector('[aria-live="polite"]')!;
    expect(liveRegion).not.toBeNull();
    expect(liveRegion.textContent).toBe("");
    expect(liveRegion.closest("details")).toBeNull();

    expect(pill("Filter by proposal kind", "All")!.textContent).toBe("All (4)");
    expect(pill("Filter by proposal kind", "Receiving")!.textContent).toBe("Receiving (3)");
    expect(pill("Filter by proposal kind", "Counts")!.textContent).toBe("Counts (1)");
    expect(pill("Filter by proposal kind", "All")!.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(pill("Filter by proposal kind", "Counts")!.querySelector('svg[aria-hidden="true"]')).toBeNull();

    await act(async () => pill("Filter by proposal kind", "Receiving")!.click());
    expect(pill("Filter by proposal status", "All")!.textContent).toBe("All (3)");
    expect(pill("Filter by proposal status", "Waiting")!.textContent).toBe("Waiting (1)");
    expect(pill("Filter by proposal status", "Undone")!.textContent).toBe("Undone (0)");
    expect(clearFiltersButton()).toBeDefined();

    await typeSearch("cuvee reserve");
    expect(cardIds()).toEqual([id(10)]);
    expect(liveRegion.textContent).toBe("Showing 1 of 4 items");
    expect(pill("Filter by proposal status", "Waiting")!.textContent).toBe("Waiting (1)");
    expect(pill("Filter by proposal status", "Confirmed")!.textContent).toBe("Confirmed (0)");
  });

  it("preserves non-Latin marks while folding Latin diacritics", () => {
    expect(foldInboxText("Cuvée Réserve")).toBe("cuvee reserve");
    expect(foldInboxText("किला")).not.toBe(foldInboxText("काला"));
    expect(foldInboxText("ガ")).not.toBe(foldInboxText("カ"));
  });

  it("clears search via the 44px inline button outside the label and restores focus to the search input", async () => {
    await mount();
    const details = container.querySelector("details")!;
    details.open = true;
    expect(clearSearchButton()).toBeNull();

    await typeSearch("chablis");
    const clear = clearSearchButton()!;
    expect(clear.className).toContain("size-11");
    expect(clear.closest("label")).toBeNull();
    expect(cardIds()).toEqual([id(11)]);

    await act(async () => clear.click());
    expect(searchInput()!.value).toBe("");
    expect(clearSearchButton()).toBeNull();
    expect(cardIds()).toHaveLength(4);
    expect(document.activeElement).toBe(searchInput());
  });

  it("keeps keyboard focus on the inbox when Clear filters collapses a shrunken list below FILTER_MIN_ITEMS", async () => {
    await mount();
    await act(async () => pill("Filter by proposal kind", "Counts")!.click());
    // List shrinks to 2 items while filter stays active, keeping controls mounted until cleared.
    await mount([barolo], [undoneCount]);
    expect(clearFiltersButton()).toBeDefined();

    await act(async () => clearFiltersButton()!.click());
    expect(searchInput()).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('[data-testid="unified-today-inbox"]'));
  });

  it("focuses the filter summary instead of a hidden search input when Clear filters runs with the disclosure collapsed", async () => {
    await mount();
    await typeSearch("no-such-wine");
    const details = container.querySelector("details")!;
    details.open = false;
    expect(container.querySelector('[aria-live="polite"]')!.textContent).toContain("Nothing matches");

    await act(async () => clearFiltersButton()!.click());
    expect(document.activeElement).toBe(container.querySelector("details > summary"));
  });
});
