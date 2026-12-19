import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { ROLE_ORDER, ROLES } from "./role-picker";
import { TourStudio } from "./tour-studio";

// The real panels render here; only motion is replaced with plain elements.
vi.mock("motion/react", () => {
  const element = (tag: string) =>
    function MotionTestElement(props: Record<string, unknown>) {
      const {
        children, initial: _initial, layout: _layout, layoutDependency: _dependency, layoutId: _layoutId,
        animate: _animate, exit: _exit, transition: _transition, whileTap: _tap,
        onLayoutAnimationComplete: _done, ...dom
      } = props;
      return createElement(tag, dom, children as ReactNode);
    };
  return {
    motion: { button: element("button"), section: element("section"), span: element("span"), div: element("div") },
    AnimatePresence: ({ children }: { children: ReactNode }) => children,
    frame: { postRender: (callback: () => void) => callback() },
  };
});

const dialog = () => [...document.querySelectorAll<HTMLDialogElement>("dialog")].at(-1) ?? null;
const navButtons = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLButtonElement>('nav[aria-label="Tour screens"] button')];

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

async function switchRole(name: string) {
  await click(document.querySelector('button[aria-label^="Switch role"]')!);
  await click([...dialog()!.querySelectorAll("button")].find((item) => item.textContent?.startsWith(name))!);
}

describe("sample cellar tour with its real panels", () => {
  it("renders every screen of every role with exactly one page heading", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    for (const role of ROLE_ORDER) {
      await switchRole(ROLES[role].name);
      expect(dialog()).toBeNull();
      const labels = navButtons(root).map((item) => item.textContent?.trim());
      expect(labels).toHaveLength(ROLES[role].screens.length);
      for (const label of labels) {
        await click(navButtons(root).find((item) => item.textContent?.trim() === label)!);
        const main = root.querySelector("main")!;
        expect(main.textContent?.length, `${role} ${label}`).toBeGreaterThan(0);
        expect(document.querySelectorAll("h1"), `${role} ${label}`).toHaveLength(1);
      }
    }
  });

  it("opens Ask Terroir as a dialog and closes it again", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await click(document.querySelector('button[aria-label="Ask Terroir"]')!);
    const sheet = dialog()!;
    expect(sheet.hasAttribute("open")).toBe(true);
    expect(sheet.querySelector("h2")?.textContent).toBe("Ask Terroir");
    expect(sheet.querySelector('input, textarea')).not.toBeNull();
    await click(sheet.querySelector('button[aria-label="Close"]')!);
    expect(dialog()).toBeNull();
  });

  it("opens a wine from the cellar ledger and returns to the page", async () => {
    const root = await mount(<TourStudio currentYear={2026} />);
    const wineButton = [...root.querySelectorAll<HTMLButtonElement>("main button")].find((item) =>
      /\d{4}/.test(item.textContent ?? ""),
    );
    expect(wineButton).toBeDefined();
    await click(wineButton!);
    const sheet = dialog()!;
    expect(sheet.querySelector("h2")?.textContent).toBe("Wine details");
    expect(document.querySelectorAll("h1")).toHaveLength(1);
    await click(sheet.querySelector('button[aria-label="Close"]')!);
    expect(dialog()).toBeNull();
  });
});
