import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { TourStudio } from "./tour-studio";

// The real shell and the real panels; only motion is replaced with plain elements.
vi.mock("motion/react", () => {
  const element = (tag: string) =>
    function MotionTestElement(props: Record<string, unknown>) {
      const { children, initial: _i, animate: _a, exit: _e, transition: _t, whileTap: _w, layout: _l, ...dom } = props;
      return createElement(tag, dom, children as ReactNode);
    };
  return {
    motion: { button: element("button"), section: element("section"), span: element("span"), div: element("div") },
    AnimatePresence: ({ children }: { children: ReactNode }) => children,
  };
});

const dialog = () => document.querySelector<HTMLDialogElement>("dialog[open]:last-of-type");
const quantity = () => document.querySelector<HTMLInputElement>('main input[inputmode="numeric"]')!;
const reason = () => document.querySelector<HTMLSelectElement>("main select:not([disabled])");
const buttonByText = (root: ParentNode, text: RegExp) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((item) => text.test(item.textContent?.trim() ?? ""));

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

/** Records what a live region gains, which is what a screen reader announces. */
function watch(region: Element) {
  const added: string[] = [];
  const observer = new MutationObserver((records) => {
    for (const record of records) record.addedNodes.forEach((node) => added.push(node.textContent ?? ""));
  });
  observer.observe(region, { childList: true, subtree: true });
  return {
    stop: async () => {
      await act(async () => { await Promise.resolve(); });
      observer.disconnect();
      return added;
    },
  };
}

/** The tour's one live region for confirmed changes. */
function receiptRegion() {
  const regions = [...document.querySelectorAll("[role='log']")];
  expect(regions).toHaveLength(1);
  return regions[0];
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  vi.spyOn(window, "matchMedia").mockImplementation((media) => ({
    media, matches: false, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => true,
  }));
});
afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("one announcement per confirmed change", () => {
  it("announces a second identical pour from the same bin", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    await click(root.querySelector('button[aria-label^="Switch role"]')!);
    await click(buttonByText(dialog()!, /^Staff/)!);
    const main = root.querySelector("main")!;
    const region = receiptRegion();

    await click(buttonByText(main, /^Pour 150 ml/)!);
    await click(buttonByText(dialog()!, /^Confirm$/)!);
    expect(region.textContent).toContain("150 ml poured in bin");

    const heard = watch(region);
    await click(buttonByText(main, /^Pour 150 ml/)!);
    await click(buttonByText(dialog()!, /^Confirm$/)!);
    const added = await heard.stop();
    expect(added).toHaveLength(1);
    expect(added[0]).toContain("150 ml poured in bin");
    expect(region.querySelectorAll("li")).toHaveLength(2);
  });

  it("announces a second count saved on the same bin, with its new figure", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    await click(root.querySelector('button[aria-label^="Switch role"]')!);
    await click(buttonByText(dialog()!, /^Manager/)!);
    const main = root.querySelector("main")!;
    const region = receiptRegion();

    const start = Number(quantity().value);
    await type(quantity(), String(start + 1));
    await choose(reason()!, "New delivery");
    await click(buttonByText(main, /^Review count/)!);
    await click(buttonByText(dialog()!, /^Confirm$/)!);
    expect(region.textContent).toContain(`Count saved in bin A1. Now ${start + 1} sealed`);

    const heard = watch(region);
    await type(quantity(), String(start + 2));
    await choose(reason()!, "New delivery");
    await click(buttonByText(main, /^Review count/)!);
    await click(buttonByText(dialog()!, /^Confirm$/)!);
    const added = await heard.stop();
    expect(added).toHaveLength(1);
    expect(added[0]).toContain(`Now ${start + 2} sealed`);
  });

  it("keeps the count panel's own live region quiet about a confirmed change", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    await click(root.querySelector('button[aria-label^="Switch role"]')!);
    await click(buttonByText(dialog()!, /^Manager/)!);
    const main = root.querySelector("main")!;
    const panel = main.querySelector("[aria-live]:not([role='log'])")!;

    const start = Number(quantity().value);
    await type(quantity(), String(start + 1));
    await choose(reason()!, "New delivery");
    expect(panel.textContent).toBe("Bin A1: 1 extra. 0 of 15 bins counted.");
    await click(buttonByText(main, /^Review count/)!);
    await click(buttonByText(dialog()!, /^Confirm$/)!);
    // Emptied, not repeated and not left holding a figure the screen no longer shows.
    expect(panel.textContent).toBe("");
  });

  it("keeps the count panel quiet when the counted bin's stock changes from Wine details", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    await click(root.querySelector('button[aria-label^="Switch role"]')!);
    await click(buttonByText(dialog()!, /^Manager/)!);
    const main = root.querySelector("main")!;
    const panel = main.querySelector("[aria-live]:not([role='log'])")!;

    const start = Number(quantity().value);
    await type(quantity(), String(start + 1));
    await choose(reason()!, "New delivery");
    await click(buttonByText(main, /^Review count/)!);
    await click(buttonByText(dialog()!, /^Confirm$/)!);

    const log = watch(receiptRegion());
    const heard = watch(panel);
    await click(buttonByText(main, /^Wine details/)!);
    await click(buttonByText(dialog()!, /^Serve a bottle/)!);
    await click(buttonByText(dialog()!, /^Confirm$/)!);
    expect(await log.stop()).toHaveLength(1);
    expect((await heard.stop()).filter((text) => text !== "")).toEqual([]);
  });

  it("announces the end of a count once the last bin is marked", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    await click(root.querySelector('button[aria-label^="Switch role"]')!);
    await click(buttonByText(dialog()!, /^Manager/)!);
    const main = root.querySelector("main")!;
    const panel = main.querySelector("[aria-live]:not([role='log'])")!;

    for (let guard = 0; guard < 50 && buttonByText(main, /^Count and next/); guard += 1) {
      await click(buttonByText(main, /^Count and next/)!);
    }
    await click(buttonByText(main, /^Finish count/)!);
    expect(main.textContent).toContain("Count complete");
    expect(panel.textContent).toMatch(/^Bin \w+: Counted\. Count complete, (\d+) of \1 bins counted\.$/);
  });

  it("keeps the insights drill-down on its group when a confirmed change reorders the groups", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    const main = root.querySelector("main")!;
    await click(buttonByText(root.querySelector('nav[aria-label="Tour screens"]')!, /^Insights$/)!);
    await click(buttonByText(main, /^Region$/)!);
    await click(buttonByText(main, /^Value$/)!);
    const heading = () => main.querySelector("#tour-insights-drill-title")?.textContent;
    const before = heading();
    const panel = main.querySelector("[aria-live]:not([role='log'])")!;

    const log = watch(receiptRegion());
    const heard = watch(panel);
    await click(buttonByText(main, /^Drink the first to close/)!);
    await click(buttonByText(dialog()!, /^Confirm$/)!);
    expect(await log.stop()).toHaveLength(1);
    expect((await heard.stop()).filter((text) => text !== "")).toEqual([]);
    expect(heading()).toBe(before);
  });
});
