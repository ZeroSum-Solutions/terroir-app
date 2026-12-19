import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { TourStudio } from "./tour-studio";

// The real shell and the real count panel; only motion is replaced with plain elements.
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

describe("undo after a confirmed count", () => {
  it("puts the stock back and keeps a draft typed after the confirmed count", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    await click(root.querySelector('button[aria-label^="Switch role"]')!);
    await click(buttonByText(dialog()!, /^Manager/)!);
    const main = root.querySelector("main")!;

    // Whatever the first bin holds, count one more than expected for a stated reason.
    const start = Number(quantity().value);
    expect(main.textContent).toContain(`Expected ${start}`);
    await type(quantity(), String(start + 1));
    await choose(reason()!, "New delivery");
    await click(buttonByText(main, /^Review count/)!);
    await click(buttonByText(dialog()!, /^Confirm$/)!);
    expect(quantity().value).toBe(String(start + 1));

    // Before the undo window ends, the person starts a newer count on the same bin.
    await type(quantity(), String(start + 3));
    await click(buttonByText(document.body, /^Undo$/)!);

    // Stock is back where it started, and the newer draft is still in the field.
    expect(main.textContent).toContain(`Expected ${start}`);
    expect(quantity().value).toBe(String(start + 3));
    expect(reason()?.value).toBe("");
  });

  it("restores the counted figure and its reason when nothing was typed after the confirm", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    await click(root.querySelector('button[aria-label^="Switch role"]')!);
    await click(buttonByText(dialog()!, /^Manager/)!);
    const main = root.querySelector("main")!;

    const start = Number(quantity().value);
    await type(quantity(), String(start + 1));
    await choose(reason()!, "New delivery");
    await click(buttonByText(main, /^Review count/)!);
    await click(buttonByText(dialog()!, /^Confirm$/)!);
    await click(buttonByText(document.body, /^Undo$/)!);

    expect(main.textContent).toContain(`Expected ${start}`);
    expect(quantity().value).toBe(String(start + 1));
    expect(reason()?.value).toBe("New delivery");
  });

  it("lets only the Undo receipt speak for a confirm and its undo, not the count panel too", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    await click(root.querySelector('button[aria-label^="Switch role"]')!);
    await click(buttonByText(dialog()!, /^Manager/)!);
    const main = root.querySelector("main")!;
    const panelRegions = main.querySelectorAll("[aria-live]");
    expect(panelRegions).toHaveLength(1);
    const panel = panelRegions[0];
    const receipt = () =>
      [...document.querySelectorAll("[aria-live], [role='status']")]
        .filter((node) => !main.contains(node))
        .map((node) => node.textContent ?? "")
        .join(" ");

    const start = Number(quantity().value);
    await type(quantity(), String(start + 1));
    await choose(reason()!, "New delivery");
    const before = panel.textContent;
    expect(before).toBe("Bin A1: 1 extra. 0 of 15 bins counted.");
    await click(buttonByText(main, /^Review count/)!);
    await click(buttonByText(dialog()!, /^Confirm$/)!);

    expect(receipt()).toContain(`Count saved in bin A1: ${start} → ${start + 1} sealed. Undo puts it back.`);
    // The panel's region says nothing new: its old figures no longer hold, so it is emptied
    // (which is not spoken) rather than left contradicting the screen.
    expect(panel.textContent).toBe("");

    await click(buttonByText(document.body, /^Undo$/)!);
    expect(receipt()).toContain(`Undone. Bin A1 is back to ${start} sealed bottles.`);
    // Undo restores the old figures, and the panel's region still does not speak them a second time.
    expect(panel.textContent).toBe("");
  });
});

describe("a receipt for each confirmed change", () => {
  const outside = (main: Element) => () =>
    [...document.querySelectorAll("[aria-live], [role='status']")]
      .filter((node) => !main.contains(node))
      .map((node) => node.textContent ?? "")
      .join(" ");

  it("speaks a second like pour from the same bin, with the figures that changed", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    await click(root.querySelector('button[aria-label^="Switch role"]')!);
    await click(buttonByText(dialog()!, /^Staff/)!);
    const main = root.querySelector("main")!;
    const receipt = outside(main);
    const pour = () => buttonByText(main, /^Pour 75 ml/)!;

    await click(buttonByText(main, /^75 ml$/) ?? pour());
    await click(pour());
    await click(buttonByText(dialog()!, /^Confirm$/)!);
    const first = receipt();
    expect(first).toContain("75 ml poured in bin");

    await click(pour());
    await click(buttonByText(dialog()!, /^Confirm$/)!);
    const second = receipt();
    expect(second).toContain("75 ml poured in bin");
    expect(second).not.toBe(first);
  });

  it("speaks a recount of the same bin to a new figure", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    await click(root.querySelector('button[aria-label^="Switch role"]')!);
    await click(buttonByText(dialog()!, /^Manager/)!);
    const main = root.querySelector("main")!;
    const receipt = outside(main);

    const start = Number(quantity().value);
    await type(quantity(), String(start + 1));
    await choose(reason()!, "New delivery");
    await click(buttonByText(main, /^Review count/)!);
    await click(buttonByText(dialog()!, /^Confirm$/)!);
    const first = receipt();
    expect(first).toContain(`Count saved in bin A1: ${start} → ${start + 1} sealed.`);

    await type(quantity(), String(start + 2));
    if (reason()?.value === "") await choose(reason()!, "New delivery");
    await click(buttonByText(main, /^Review count/)!);
    await click(buttonByText(dialog()!, /^Confirm$/)!);
    const second = receipt();
    expect(second).toContain(`Count saved in bin A1: ${start + 1} → ${start + 2} sealed.`);
    expect(second).not.toBe(first);
  });
});
