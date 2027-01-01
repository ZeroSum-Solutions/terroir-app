import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { id } from "@/domains/custody/fixtures.test-helper";
import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { startOfLocalDay } from "@/domains/pilot/receiving/history-groups";
import type { ReceiptHistoryPage } from "@/domains/pilot/receiving/history-page";
import { ReceiptHistory } from "../receipt-history";
import { buildReceiptDatePresets, resolveReceiptDatePreset } from "./receipt-presets";

vi.mock("motion/react", () => {
  const element = (tag: string) => function MockMotionElement(props: Record<string, unknown>) {
    const {
      children,
      initial: _initial,
      layout: _layout,
      layoutId: _id,
      layoutDependency: _dependency,
      onLayoutAnimationComplete: _done,
      animate: _animate,
      transition: _transition,
      whileTap: _tap,
      ...dom
    } = props;
    return createElement(tag, dom, children as ReactNode);
  };
  return { motion: { button: element("button"), section: element("section"), span: element("span") } };
});

const scope = { actorUserId: id(90), businessId: id(1), businessName: "Business", venueId: id(2), venueName: "Venue", role: "staff" };
const partition = { actorUserId: id(90), businessId: id(1), venueId: id(2) };
const row = (receipt: number, patch: Partial<ReceiptHistoryRow> = {}): ReceiptHistoryRow => ({
  receiptId: id(receipt),
  businessId: id(1),
  venueId: id(2),
  packageId: id(30),
  sourceRef: `INV-${receipt}`,
  receivedAt: `2026-10-${String((receipt % 28) + 1).padStart(2, "0")}T12:00:00+00:00`,
  correctsReceiptId: null,
  packageCount: 6,
  packageVolumeMl: 750,
  producerName: "Producer",
  wineName: `Wine ${receipt}`,
  vintageKind: "year",
  vintageYear: 2021,
  reversed: false,
  reversedAt: null,
  correctionEventId: null,
  ...patch,
});
const page = (rows: ReceiptHistoryRow[], patch: Partial<ReceiptHistoryPage> = {}): ReceiptHistoryPage => ({
  scope: partition,
  permissions: { canReceive: true, canCorrect: true, canReplace: true },
  rows,
  replacements: [],
  nextCursor: null,
  ...patch,
});
const euros = (receipt: number) => ({ receiptId: id(receipt), cost: { costMinor: "1250", currency: "EUR" as const, basis: "per_package" as const } });

let history: (params: URLSearchParams) => Response | Promise<Response>;
let asked: URLSearchParams[];
const roots: Root[] = [];

beforeEach(() => {
  localStorage.clear();
  asked = [];
  history = () => Response.json(page([row(5)]));
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: false,
    media: "",
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: () => true,
  });
  vi.stubGlobal("fetch", vi.fn(async (address: string) => {
    const url = new URL(address, "http://localhost");
    if (url.pathname.endsWith("/history")) {
      asked.push(url.searchParams);
      return history(url.searchParams);
    }
    return Response.json({});
  }));
});

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const named = (box: HTMLElement, label: string) => [...box.querySelectorAll<HTMLButtonElement>("button")].find((btn) => btn.textContent?.trim() === label);
async function click(box: HTMLElement, label: string) {
  const btn = named(box, label);
  if (!btn) throw new Error(`Missing button: ${label}`);
  await act(async () => btn.click());
  await settle();
}
async function fill(box: HTMLElement, label: string, value: string) {
  const field = [...box.querySelectorAll("label")].find((el) => el.textContent?.startsWith(label))!.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const titles = (box: HTMLElement) => [...box.querySelectorAll("h4")].map((h) => h.textContent);
async function open() {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  await act(async () => root.render(<ReceiptHistory scope={scope} candidate={null} />));
  await click(box, "Past receipts and corrections");
  return { box, root };
}

describe("buildReceiptDatePresets", () => {
  it("builds inclusive local date ranges and omits This month whenever it duplicates another preset", () => {
    const midMonth = buildReceiptDatePresets(new Date(2026, 9, 15, 14, 30));
    expect(midMonth).toEqual([
      { id: "today", label: "Today", first: "2026-10-15", last: "2026-10-15" },
      { id: "7d", label: "Last 7 days", first: "2026-10-09", last: "2026-10-15" },
      { id: "30d", label: "Last 30 days", first: "2026-09-16", last: "2026-10-15" },
      { id: "month", label: "This month", first: "2026-10-01", last: "2026-10-15" },
    ]);

    expect(buildReceiptDatePresets(new Date(2027, 0, 1, 9, 0)).map((p) => p.id)).toEqual(["today", "7d", "30d"]);
    expect(buildReceiptDatePresets(new Date(2026, 9, 7, 9, 0)).map((p) => p.id)).toEqual(["today", "7d", "30d"]);
    expect(buildReceiptDatePresets(new Date(2026, 9, 30, 9, 0)).map((p) => p.id)).toEqual(["today", "7d", "30d"]);
    expect(resolveReceiptDatePreset("month", new Date(2027, 0, 1, 9, 0))).toEqual({
      id: "month",
      label: "This month",
      first: "2027-01-01",
      last: "2027-01-01",
    });
  });
});

describe("past receipts date presets and status filters", () => {
  it("applies and toggles quick date presets while preserving typed search text", async () => {
    const { box } = await open();
    const presets = buildReceiptDatePresets();
    const sevenDays = presets.find((p) => p.id === "7d")!;

    await fill(box, "Wine, producer", "barolo");
    await click(box, "Last 7 days");

    const chip = named(box, "Last 7 days")!;
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(asked.at(-1)!.get("q")).toBe("barolo");
    expect(asked.at(-1)!.get("from")).toBe(startOfLocalDay(sevenDays.first));
    expect(asked.at(-1)!.get("before")).toBe(startOfLocalDay(sevenDays.last, 1));

    // Clicking the active preset again clears the date range while keeping the search text.
    await click(box, "Last 7 days");
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    expect(asked.at(-1)!.get("q")).toBe("barolo");
    expect(asked.at(-1)!.get("from")).toBeNull();
    expect(asked.at(-1)!.get("before")).toBeNull();
  });

  it("hides status chips when all loaded receipts share one plain status", async () => {
    history = () => Response.json(page([row(6), row(5)]));
    const { box } = await open();
    expect(box.querySelector('[aria-label="Filter loaded receipts"]')).toBeNull();
  });

  it("filters loaded receipts by status, jumps to a loaded replacement without refetching, and hides cost chips when costs are revoked", async () => {
    let showCosts = true;
    const reversed = row(5, { reversed: true, reversedAt: "2026-10-12T00:00:00+00:00", correctionEventId: id(70) });
    const replacement = row(6, { correctsReceiptId: id(5) });
    const regular = row(4);

    history = () => Response.json(
      page([replacement, reversed, regular], {
        replacements: [{ receiptId: id(5), replacedBy: id(6) }],
        ...(showCosts ? { costs: [euros(6), euros(5)] } : {}),
      }),
    );

    const { box } = await open();
    const group = box.querySelector('[aria-label="Filter loaded receipts"]')!;
    expect(group).not.toBeNull();
    expect([...group.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual([
      "All (3)",
      "Active (2)",
      "Reversed (1)",
      "Replacements (1)",
      "No cost (1)",
    ]);

    // Filter to Reversed receipts and jump to its already-loaded replacement without an extra fetch.
    const callsBefore = asked.length;
    await click(box, "Reversed (1)");
    expect(titles(box)).toEqual(["Producer Wine 5"]);
    expect(box.textContent).toContain("Showing 1 of 3 loaded receipts (Reversed).");

    await click(box, "Replaced by a later receipt");
    expect(asked.length).toBe(callsBefore);
    expect(titles(box)).toEqual(["Producer Wine 6", "Producer Wine 5", "Producer Wine 4"]);
    expect(document.activeElement?.id).toBe(`receipt-${id(6)}`);

    // Filter to No cost receipts, then revoke cost visibility on next search.
    await click(box, "No cost (1)");
    expect(titles(box)).toEqual(["Producer Wine 4"]);

    showCosts = false;
    await click(box, "Search receipts");
    expect(box.textContent).not.toMatch(/EUR|cost/i);
    expect(titles(box)).toEqual(["Producer Wine 6", "Producer Wine 5", "Producer Wine 4"]);
  });

  it("does not count unread costs as missing cost and focuses the first matching older receipt when paginated", async () => {
    const reversedOlder = row(3, { reversed: true, reversedAt: "2026-10-08T00:00:00+00:00", correctionEventId: id(71) });
    history = (params) => Response.json(
      params.get("cursor")
        ? page([row(4), reversedOlder], { costs: null })
        : page([row(6), row(5, { reversed: true, reversedAt: "2026-10-10T00:00:00+00:00", correctionEventId: id(70) })], { nextCursor: "older", costs: null }),
    );

    const { box } = await open();
    // Unread costs must not trigger a "No cost" chip.
    expect(named(box, "No cost (1)")).toBeUndefined();
    expect(named(box, "No cost (2)")).toBeUndefined();

    await click(box, "Reversed (1)");
    expect(titles(box)).toEqual(["Producer Wine 5"]);

    await click(box, "Show older receipts");
    expect(titles(box)).toEqual(["Producer Wine 5", "Producer Wine 3"]);
    expect(document.activeElement?.id).toBe(`receipt-${id(3)}`);
  });

  it("resets the active status filter when a retried search succeeds", async () => {
    const reversed = row(5, { reversed: true, reversedAt: "2026-10-12T00:00:00+00:00", correctionEventId: id(70) });
    let searchAttempts = 0;
    history = (params) => {
      if (params.get("q") === "barolo") {
        searchAttempts += 1;
        return searchAttempts === 1
          ? Response.json({}, { status: 503 })
          : Response.json(page([row(8), row(7)]));
      }
      return Response.json(page([row(6), reversed]));
    };

    const { box } = await open();
    await click(box, "Reversed (1)");
    expect(titles(box)).toEqual(["Producer Wine 5"]);

    await fill(box, "Wine, producer", "barolo");
    await click(box, "Search receipts");
    expect(box.textContent).toContain("Past receipts can’t load right now.");

    await click(box, "Try again");
    expect(titles(box)).toEqual(["Producer Wine 8", "Producer Wine 7"]);
  });

  it("resolves This month against the current date when clicked after rolling past midnight onto the 1st", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 9, 31, 23, 59));
      const { box } = await open();
      expect(named(box, "This month")).toBeDefined();

      vi.setSystemTime(new Date(2026, 10, 1, 0, 2));
      await click(box, "This month");
      expect(asked.at(-1)!.get("from")).toBe(startOfLocalDay("2026-11-01"));
      expect(asked.at(-1)!.get("before")).toBe(startOfLocalDay("2026-11-01", 1));
    } finally {
      vi.useRealTimers();
    }
  });

  it("focuses the first matching receipt if the user switches status filter while older receipts are loading", async () => {
    const reversedOlder = row(3, { reversed: true, reversedAt: "2026-10-08T00:00:00+00:00", correctionEventId: id(71) });
    const pendingOlder = Promise.withResolvers<Response>();
    history = (params) => (params.get("cursor")
      ? pendingOlder.promise
      : Response.json(page([row(6), row(5, { reversed: true, reversedAt: "2026-10-10T00:00:00+00:00", correctionEventId: id(70) })], { nextCursor: "older" })));

    const { box } = await open();
    // Start loading older receipts under "All", then switch to "Reversed" before the page arrives.
    const olderBtn = named(box, "Show older receipts")!;
    await act(async () => olderBtn.click());
    await click(box, "Reversed (1)");
    expect(titles(box)).toEqual(["Producer Wine 5"]);

    await act(async () => pendingOlder.resolve(Response.json(page([row(4), reversedOlder]))));
    await settle();

    expect(titles(box)).toEqual(["Producer Wine 5", "Producer Wine 3"]);
    expect(document.activeElement?.id).toBe(`receipt-${id(3)}`);

    // Switching back to All must not jump focus to the active row(4) from the earlier pagination.
    const allChip = named(box, "All (4)")!;
    allChip.focus();
    await act(async () => allChip.click());
    await settle();
    expect(document.activeElement).toBe(allChip);
  });
});
