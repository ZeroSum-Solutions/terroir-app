import { act, createElement, useEffect, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { CountPanel } from "./count-panel";
import { sampleCellar } from "./sample-cellar";
import type { CountEntries, StockAction, TourWine } from "./types";

vi.mock("motion/react", () => {
  const element = (tag: string) =>
    function MotionTestElement(props: Record<string, unknown>) {
      const { children, initial: _i, animate: _a, transition: _t, whileTap: _w, layout: _l, ...dom } = props;
      return createElement(tag, dom, children as ReactNode);
    };
  return { motion: { button: element("button"), div: element("div"), span: element("span") } };
});

const YEAR = 2026;

type Calls = {
  propose: ReturnType<typeof vi.fn<(id: string, action: StockAction, amount: number) => void>>;
  openWine: ReturnType<typeof vi.fn<(id: string) => void>>;
  go: ReturnType<typeof vi.fn<(screen: string) => void>>;
  latest: { entries: CountEntries };
  record: (entries: CountEntries) => void;
};

function Harness({ wines, initial, calls }: { wines: TourWine[]; initial: CountEntries; calls: Calls }) {
  const [entries, setEntries] = useState<CountEntries>(initial);
  useEffect(() => calls.record(entries), [calls, entries]);
  const panel = { wines, role: "manager" as const, currentYear: YEAR };
  return (
    <CountPanel
      {...panel}
      openWine={calls.openWine}
      go={calls.go}
      ask={() => {}}
      propose={calls.propose}
      entries={entries}
      setEntries={setEntries}
    />
  );
}

function makeCalls(): Calls {
  const latest = { entries: {} as CountEntries };
  return {
    propose: vi.fn(), openWine: vi.fn(), go: vi.fn(), latest,
    record: (entries) => { latest.entries = entries; },
  };
}

async function render(initial: CountEntries = {}, wines = sampleCellar(YEAR)) {
  const calls = makeCalls();
  const container = await mount(<Harness wines={wines} initial={initial} calls={calls} />);
  return { container, calls };
}

const byLabel = (container: ParentNode, label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const byText = (container: ParentNode, text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.includes(text))!;
const quantity = (container: ParentNode) => container.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function choose(select: HTMLSelectElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function key(target: HTMLElement, name: string) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  vi.spyOn(window, "matchMedia").mockImplementation((media) => ({
    media, matches: false, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  }));
});
afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
});

describe("CountPanel", () => {
  it("shows progress from submitted entries and the first bin's expected stock", async () => {
    const wines = sampleCellar(YEAR);
    const a01 = wines.find((wine) => wine.id === "A01")!;
    const b01 = wines.find((wine) => wine.id === "B01")!;
    const { container } = await render({
      A01: { expected: a01.bottles, value: a01.bottles, reason: "", submitted: true },
      B01: { expected: b01.bottles, value: b01.bottles, reason: "", submitted: true },
    });
    expect(container.textContent).toContain("2 of 18 bins counted");
    expect(container.textContent).toContain("Bin A01");
    expect(container.textContent).toContain(`Expected ${a01.bottles}`);
    expect(byLabel(container, `Bin A01, ${a01.name} ${a01.vintage}, counted`)).toBeTruthy();
  });

  it("requires a reason before a variance is proposed, then proposes the counted value", async () => {
    const { container, calls } = await render();
    await click(byLabel(container, "Add one bottle"));
    expect(quantity(container).value).toBe("5");
    expect(container.textContent).toContain("1 extra");
    expect(calls.latest.entries.A01).toMatchObject({ expected: 4, value: 5, submitted: false });

    const review = byText(container, "Review count");
    expect(review.disabled).toBe(true);
    const select = container.querySelector("select")!;
    expect(select.required).toBe(true);
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "Select a reason", "Breakage", "Unrecorded sale", "New delivery", "Moved between bins", "Counting error", "Unknown",
    ]);
    await click(review);
    expect(calls.propose).not.toHaveBeenCalled();

    await choose(select, "New delivery");
    expect(calls.latest.entries.A01.reason).toBe("New delivery");
    await click(byText(container, "Review count"));
    expect(calls.propose).toHaveBeenCalledWith("A01", "count", 5);
  });

  it("records a matching count without a proposal and moves to the next bin", async () => {
    const { container, calls } = await render();
    await click(byText(container, "Count and next"));
    expect(calls.propose).not.toHaveBeenCalled();
    expect(calls.latest.entries.A01).toMatchObject({ value: 4, submitted: true });
    expect(container.textContent).toContain("1 of 18 bins counted");
    expect(container.textContent).toContain("Bin A02");
  });

  it("adjusts with the arrow keys, rejects text that is not a count and submits with Enter", async () => {
    const { container, calls } = await render();
    const input = quantity(container);
    await key(input, "ArrowDown");
    await key(input, "ArrowDown");
    expect(input.value).toBe("2");
    expect(container.textContent).toContain("2 short");

    await type(input, "");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(container.textContent).toContain("Enter a whole number from 0 to 9,999.");
    await type(input, "3");
    await choose(container.querySelector("select")!, "Breakage");
    await key(quantity(container), "Enter");
    expect(calls.propose).toHaveBeenCalledWith("A01", "count", 3);
  });

  it("steps an emptied field from 0, not from the stored count", async () => {
    const wines = sampleCellar(YEAR);
    const a01 = wines.find((wine) => wine.id === "A01")!;
    const { container } = await render({ A01: { expected: a01.bottles, value: 6, reason: "", submitted: false } });
    const input = quantity(container);
    expect(input.value).toBe("6");

    await type(input, "");
    expect(byLabel(container, "Remove one bottle").disabled).toBe(true);
    await key(input, "ArrowUp");
    expect(quantity(container).value).toBe("1");

    await type(quantity(container), "");
    await click(byLabel(container, "Add one bottle"));
    expect(quantity(container).value).toBe("1");
  });

  it("announces each count event once", async () => {
    const { container } = await render();
    const a01 = sampleCellar(YEAR).find((wine) => wine.id === "A01")!;
    expect(container.querySelectorAll("[aria-live]")).toHaveLength(0);
    const input = quantity(container);
    const described = (input.getAttribute("aria-describedby") ?? "").split(" ").map((ref) => document.getElementById(ref));
    expect(described.every((node) => node?.getAttribute("role") !== "status")).toBe(true);
    expect(described.map((node) => node?.textContent).join(" ")).toContain(`Bin A01, ${a01.name} ${a01.vintage}.`);
  });

  it("opens wine details and jumps between bins", async () => {
    const { container, calls } = await render();
    await click(byText(container, "Wine details"));
    expect(calls.openWine).toHaveBeenCalledWith("A01");
    const c02 = sampleCellar(YEAR).find((wine) => wine.id === "C02")!;
    await click(byLabel(container, `Bin C02, ${c02.name} ${c02.vintage}`));
    expect(container.textContent).toContain(`Expected ${c02.bottles}`);
    expect(byLabel(container, `Bin C02, ${c02.name} ${c02.vintage}`).getAttribute("aria-current")).toBe("true");
  });

  it("offers the cellar once every bin is counted", async () => {
    const wines = sampleCellar(YEAR);
    const all = Object.fromEntries(
      wines.map((wine) => [wine.id, { expected: wine.bottles, value: wine.bottles, reason: "", submitted: true }]),
    );
    const { container, calls } = await render(all);
    expect(container.textContent).toContain("Count complete");
    await click(byText(container, "View cellar"));
    expect(calls.go).toHaveBeenCalledWith("cellar");
  });
});
