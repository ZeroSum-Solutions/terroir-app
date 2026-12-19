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
  log: ReturnType<typeof vi.fn<(text: string) => void>>;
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
      record={calls.log}
    />
  );
}

function makeCalls(): Calls {
  const latest = { entries: {} as CountEntries };
  return {
    propose: vi.fn(), openWine: vi.fn(), go: vi.fn(), log: vi.fn(), latest,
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
    const a1 = wines.find((wine) => wine.id === "A1")!;
    const b1 = wines.find((wine) => wine.id === "B1")!;
    const { container } = await render({
      A1: { expected: a1.bottles, value: a1.bottles, reason: "", submitted: true },
      B1: { expected: b1.bottles, value: b1.bottles, reason: "", submitted: true },
    });
    expect(container.textContent).toContain("2 of 15 bins counted");
    expect(container.textContent).toContain("Bin A1");
    expect(container.textContent).toContain(`Expected ${a1.bottles}`);
    expect(byLabel(container, `Bin A1, ${a1.name} ${a1.vintage}, counted`)).toBeTruthy();
    const bar = container.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute("aria-valuenow")).toBe("2");
    expect(bar.getAttribute("aria-valuemax")).toBe("15");
    expect(container.textContent).toContain("13%");
  });

  it("requires a reason before a variance is proposed, then proposes the counted value", async () => {
    const { container, calls } = await render();
    await click(byLabel(container, "Add one bottle"));
    expect(quantity(container).value).toBe("6");
    expect(container.textContent).toContain("1 extra");
    expect(calls.latest.entries.A1).toMatchObject({ expected: 5, value: 6, submitted: false });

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
    expect(calls.latest.entries.A1.reason).toBe("New delivery");
    await click(byText(container, "Review count"));
    expect(calls.propose).toHaveBeenCalledWith("A1", "count", 6);
  });

  it("records a matching count without a proposal and moves to the next bin", async () => {
    const { container, calls } = await render();
    await click(byText(container, "Count and next"));
    expect(calls.propose).not.toHaveBeenCalled();
    expect(calls.latest.entries.A1).toMatchObject({ value: 5, submitted: true });
    expect(container.textContent).toContain("1 of 15 bins counted");
    expect(container.textContent).toContain("Bin A2");
  });

  it("adjusts with the arrow keys, rejects text that is not a count and submits with Enter", async () => {
    const { container, calls } = await render();
    const input = quantity(container);
    await key(input, "ArrowDown");
    await key(input, "ArrowDown");
    expect(input.value).toBe("3");
    expect(container.textContent).toContain("2 short");

    await type(input, "");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(container.textContent).toContain("Enter a whole number from 0 to 9,999.");
    await type(input, "4");
    await choose(container.querySelector("select")!, "Breakage");
    await key(quantity(container), "Enter");
    expect(calls.propose).toHaveBeenCalledWith("A1", "count", 4);
  });

  it("steps an emptied field from 0, not from the stored count", async () => {
    const wines = sampleCellar(YEAR);
    const a1 = wines.find((wine) => wine.id === "A1")!;
    const { container } = await render({ A1: { expected: a1.bottles, value: 8, reason: "", submitted: false } });
    const input = quantity(container);
    expect(input.value).toBe("8");

    await type(input, "");
    expect(byLabel(container, "Remove one bottle").disabled).toBe(true);
    await key(input, "ArrowUp");
    expect(quantity(container).value).toBe("1");

    await type(quantity(container), "");
    await click(byLabel(container, "Add one bottle"));
    expect(quantity(container).value).toBe("1");
  });

  it("has no live region of its own and describes the field by visible text", async () => {
    const { container } = await render();
    const a1 = sampleCellar(YEAR).find((wine) => wine.id === "A1")!;
    expect(container.querySelectorAll("[aria-live], [role=status], [role=alert], [role=log]")).toHaveLength(0);
    const described = (quantity(container).getAttribute("aria-describedby") ?? "").split(" ").map((ref) => document.getElementById(ref));
    expect(described.map((node) => node?.textContent).join(" ")).toContain(`Bin A1, ${a1.name} ${a1.vintage}.`);

    await type(quantity(container), "");
    expect(container.querySelectorAll("[aria-live], [role=status], [role=alert], [role=log]")).toHaveLength(0);
    const error = document.getElementById(quantity(container).getAttribute("aria-describedby")!.split(" ").find((ref) => ref.endsWith("-quantity-error"))!);
    expect(error?.textContent).toBe("Enter a whole number from 0 to 9,999.");
  });

  it("keeps a typed draft and its reason when the bin's stock changes, and says so", async () => {
    const wines = sampleCellar(YEAR);
    const a1 = wines.find((wine) => wine.id === "A1")!;
    // The bin's sealed stock moved through another path after the draft was typed.
    const moved = wines.map((wine) => (wine.id === "A1" ? { ...wine, bottles: wine.bottles - 1 } : wine));
    const view = await render(
      { A1: { expected: a1.bottles, value: a1.bottles + 2, reason: "New delivery", submitted: false } },
      moved,
    );
    const text = view.container.textContent ?? "";
    expect(text).toContain(`Stock changed to ${a1.bottles - 1} since you typed. Check your count.`);
    expect(quantity(view.container).value).toBe(String(a1.bottles + 2));
    expect(view.container.querySelector("select")!.value).toBe("New delivery");
    expect(view.calls.latest.entries.A1).toMatchObject({ value: a1.bottles + 2, reason: "New delivery" });
    // Typing again clears the notice: the draft now agrees with the stock it was typed against.
    await click(byLabel(view.container, "Add one bottle"));
    expect(view.container.textContent).not.toContain("since you typed");
  });

  it("shows a finished count as read-only text and starts a new one without logging", async () => {
    const wines = sampleCellar(YEAR);
    const all = Object.fromEntries(
      wines.map((wine) => [wine.id, { expected: wine.bottles, value: wine.bottles, reason: "", submitted: true }]),
    );
    const { container, calls } = await render(all);
    expect(container.textContent).toContain("Count complete");
    expect(container.querySelectorAll("input, select, textarea")).toHaveLength(0);
    expect(byLabel(container, "Add one bottle")).toBeNull();
    const rows = container.querySelectorAll("[data-counted-row]");
    expect(rows).toHaveLength(wines.length);
    expect(rows[0].textContent).toContain(`Counted ${wines[0].bottles}`);

    await click(byText(container, "Start a new count"));
    expect(container.textContent).toContain("0 of 15 bins counted");
    expect(calls.latest.entries).toEqual({});
    expect(quantity(container).value).toBe(String(wines[0].bottles));
    expect(container.textContent).toContain("Bin A1");
    expect(calls.log).not.toHaveBeenCalled();
    expect(calls.propose).not.toHaveBeenCalled();
  });

  it("moves focus to the finished heading, not to Start a new count", async () => {
    const wines = sampleCellar(YEAR);
    const rest = Object.fromEntries(
      wines.filter((wine) => wine.id !== "A1").map((wine) => [wine.id, { expected: wine.bottles, value: wine.bottles, reason: "", submitted: true }]),
    );
    const { container, calls } = await render(rest);
    quantity(container).focus();
    await key(quantity(container), "Enter");
    const heading = container.querySelector("h1")!;
    expect(container.textContent).toContain("Count complete");
    expect(heading.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(heading);
    // A second Enter does not start a new count.
    await key(heading, "Enter");
    expect(container.textContent).toContain("Count complete");
    expect(calls.log).toHaveBeenCalledTimes(1);
  });

  it("moves focus to the finished heading after the Finish count button too", async () => {
    const wines = sampleCellar(YEAR);
    const rest = Object.fromEntries(
      wines.filter((wine) => wine.id !== "A1").map((wine) => [wine.id, { expected: wine.bottles, value: wine.bottles, reason: "", submitted: true }]),
    );
    const { container } = await render(rest);
    await click(byText(container, "Finish count"));
    expect(document.activeElement).toBe(container.querySelector("h1"));
    expect(document.activeElement).not.toBe(byText(container, "Start a new count"));
  });

  it("moves focus to the first bin's input on Start a new count", async () => {
    const wines = sampleCellar(YEAR);
    const all = Object.fromEntries(
      wines.map((wine) => [wine.id, { expected: wine.bottles, value: wine.bottles, reason: "", submitted: true }]),
    );
    const { container } = await render(all);
    await click(byText(container, "Start a new count"));
    expect(document.activeElement).toBe(quantity(container));
    expect(container.querySelector("h1")!.hasAttribute("tabindex")).toBe(false);
  });

  it("keeps a finished count finished when stock moves, and notes the change on the bin's row", async () => {
    const wines = sampleCellar(YEAR);
    const all = Object.fromEntries(
      wines.map((wine) => [wine.id, { expected: wine.bottles, value: wine.bottles, reason: "", submitted: true }]),
    );
    const moved = wines.map((wine) => (wine.id === "A1" ? { ...wine, bottles: wine.bottles - 1 } : wine));
    const { container } = await render(all, moved);
    expect(container.textContent).toContain("Count complete");
    expect(container.textContent).not.toContain("14 of 15");
    expect(container.querySelectorAll("input, select, textarea")).toHaveLength(0);
    const stale = container.querySelectorAll("[data-stale-line]");
    expect(stale).toHaveLength(1);
    expect(stale[0].textContent).toBe(`Stock changed to ${wines[0].bottles - 1} since counted.`);
    expect(container.querySelector('[data-counted-row="A1"]')!.textContent).toContain(`Counted ${wines[0].bottles}`);
    expect(container.querySelectorAll("[aria-live], [role=status], [role=alert], [role=log]")).toHaveLength(0);
  });

  it("logs a finished count once, only when the last bin is counted", async () => {
    const wines = sampleCellar(YEAR);
    const rest = Object.fromEntries(
      wines.filter((wine) => wine.id !== "A1").map((wine) => [wine.id, { expected: wine.bottles, value: wine.bottles, reason: "", submitted: true }]),
    );
    const { container, calls } = await render(rest);
    await click(byText(container, "Finish count"));
    expect(calls.log).toHaveBeenCalledTimes(1);
    expect(calls.log).toHaveBeenCalledWith("Count complete: 15 bins counted.");
  });

  it("does not log a bin that is counted before the last", async () => {
    const { container, calls } = await render();
    await click(byText(container, "Count and next"));
    expect(calls.log).not.toHaveBeenCalled();
  });

  it("opens wine details and jumps between bins", async () => {
    const { container, calls } = await render();
    await click(byText(container, "Wine details"));
    expect(calls.openWine).toHaveBeenCalledWith("A1");
    const c2 = sampleCellar(YEAR).find((wine) => wine.id === "C2")!;
    await click(byLabel(container, `Bin C2, ${c2.name} ${c2.vintage}`));
    expect(container.textContent).toContain(`Expected ${c2.bottles}`);
    expect(byLabel(container, `Bin C2, ${c2.name} ${c2.vintage}`).getAttribute("aria-current")).toBe("true");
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
