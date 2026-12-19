import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { TourStudio } from "./tour-studio";

// The real panels render here; only motion is replaced with plain elements.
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

const top = () => [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1)!;
const byText = (root: ParentNode, text: RegExp) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((item) => text.test(item.textContent?.trim() ?? ""));
const main = () => document.querySelector("main")!;
const quantity = () => main().querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;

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

/** Counts 14 bins that match stock, then opens the review sheet for a differing figure on the last bin. */
async function reviewLastBin() {
  await click(document.querySelector('button[aria-label^="Switch role"]')!);
  await click(byText(top(), /^Manager/)!);
  await click(byText(main(), /^Skip/)!);
  for (let bin = 0; bin < 14; bin += 1) await click(byText(main(), /^Count and next/)!);
  await type(quantity(), "6");
  await choose(main().querySelector<HTMLSelectElement>("select:not([disabled])")!, "New delivery");
  const opener = byText(main(), /^Review count/)!;
  opener.focus();
  await click(opener);
  return opener;
}

describe("finishing the count through a variance", () => {
  it("moves focus to the finished heading when Confirm completes the count", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await reviewLastBin();
    await click(byText(top(), /^Confirm$/)!);
    expect(main().textContent).toContain("Count complete");
    const heading = main().querySelector("h1")!;
    expect(heading.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(heading);
  });

  it("returns focus to Review count when the review is dismissed with Not now", async () => {
    await mount(<TourStudio currentYear={2026} />);
    const opener = await reviewLastBin();
    await click(byText(top(), /^Not now$/)!);
    expect(main().textContent).not.toContain("Count complete");
    expect(document.activeElement).toBe(opener);
  });
});
