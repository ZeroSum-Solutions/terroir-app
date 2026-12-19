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
/** The visible progress line above the count, and the progress bar's spoken value. */
const progress = () => main().querySelector('strong[id$="-progress"]')!.textContent;
const progressValue = () => main().querySelector('[role="progressbar"]')!.getAttribute("aria-valuetext");
const openDialogs = () => document.querySelectorAll("dialog[open]").length;

/** Moves focus to a control inside the open review sheet, the way a keyboard or screen reader user reaches it. */
function focusInSheet(control: HTMLElement) {
  const sheet = top();
  control.focus();
  expect(sheet.contains(document.activeElement)).toBe(true);
  expect(document.activeElement).toBe(control);
}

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
  expect(progress()).toBe("0 of 15 bins counted");
  for (let bin = 0; bin < 14; bin += 1) await click(byText(main(), /^Count and next/)!);
  expect(progress()).toBe("14 of 15 bins counted");
  await type(quantity(), "6");
  await choose(main().querySelector<HTMLSelectElement>("select:not([disabled])")!, "New delivery");
  const opener = byText(main(), /^Review count/)!;
  opener.focus();
  await click(opener);
  expect(openDialogs()).toBe(1);
  // Opening the review sheet records no count: the last bin is still outstanding.
  expect(progress()).toBe("14 of 15 bins counted");
  expect(progressValue()).toBe("14 of 15 bins counted");
  return opener;
}

/** A dismissed review leaves the count where it was and the opener ready to review again. */
function expectReviewStillOpen(opener: HTMLButtonElement) {
  expect(openDialogs()).toBe(0);
  expect(main().textContent).not.toContain("Count complete");
  expect(progress()).toBe("14 of 15 bins counted");
  expect(progressValue()).toBe("14 of 15 bins counted");
  expect(opener.isConnected).toBe(true);
  expect(opener.textContent?.trim()).toBe("Review count");
}

describe("finishing the count through a variance", () => {
  it("moves focus to the finished heading when Confirm completes the count", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await reviewLastBin();
    const confirm = byText(top(), /^Confirm$/)!;
    focusInSheet(confirm);
    await click(confirm);
    expect(openDialogs()).toBe(0);
    expect(main().textContent).toContain("Count complete");
    expect(progress()).toBe("Count complete");
    expect(progressValue()).toBe("15 of 15 bins counted");
    const heading = main().querySelector("h1")!;
    expect(heading.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(heading);
  });

  it("returns focus to Review count when the review is dismissed with Not now", async () => {
    await mount(<TourStudio currentYear={2026} />);
    const opener = await reviewLastBin();
    // Focus starts inside the sheet, so only the product's restore can put it back on the opener.
    const notNow = byText(top(), /^Not now$/)!;
    focusInSheet(notNow);
    await click(notNow);
    expectReviewStillOpen(opener);
    expect(document.activeElement).toBe(opener);
  });

  it("returns focus to Review count when the review is dismissed with Escape", async () => {
    await mount(<TourStudio currentYear={2026} />);
    const opener = await reviewLastBin();
    const sheet = top();
    focusInSheet(byText(sheet, /^Not now$/)!);
    // Escape on a modal dialog fires its cancel event; the sheet handles it.
    await act(async () => { sheet.dispatchEvent(new Event("cancel", { cancelable: true })); });
    expectReviewStillOpen(opener);
    expect(document.activeElement).toBe(opener);
  });

  it("returns focus to Review count when the review is closed with the Close button", async () => {
    await mount(<TourStudio currentYear={2026} />);
    const opener = await reviewLastBin();
    const closeButton = top().querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
    focusInSheet(closeButton);
    await click(closeButton);
    expectReviewStillOpen(opener);
    expect(document.activeElement).toBe(opener);
  });
});
