import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { ROLE_ORDER, ROLES } from "./role-picker";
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

/** Everything a screen reader can treat as a live region. */
const LIVE = "[aria-live], [role=status], [role=alert], [role=log]";

const dialogs = () => [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")];
const top = () => dialogs().at(-1)!;
const byText = (root: ParentNode, text: RegExp) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((item) => text.test(item.textContent?.trim() ?? ""));

/** The tour has one live region, and it is the change log. */
function expectOneLiveRegion(where: string) {
  const regions = [...document.querySelectorAll(LIVE)];
  expect(regions.length, where).toBe(1);
  expect(regions[0].getAttribute("role"), where).toBe("log");
  expect(regions[0].getAttribute("aria-live"), where).toBe("polite");
  expect(regions[0].getAttribute("aria-relevant"), where).toBe("additions");
  // The list keeps its list semantics inside the log.
  expect(regions[0].querySelector(":scope > ol"), where).not.toBeNull();
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pickRole(name: string) {
  await click(document.querySelector('button[aria-label^="Switch role"]')!);
  await click(byText(top(), new RegExp(`^${name}`))!);
}

/** Opens the Ask sheet, asks for a bin and opens the wine sheet from the answer, then its change sheet. */
async function stackSheets(where: string) {
  await click(document.querySelector('button[aria-label="Ask Terroir"]')!);
  expectOneLiveRegion(`${where}, ask sheet`);
  const form = top().querySelector<HTMLFormElement>('form[role="search"]')!;
  await type(form.querySelector("input")!, "Where is bin A1?");
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expectOneLiveRegion(`${where}, ask answer`);
  await click(byText(top(), /^Details/)!);
  expect(dialogs()).toHaveLength(2);
  expectOneLiveRegion(`${where}, wine sheet`);
  await click(top().querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]:not([disabled])')!);
  expect(dialogs()).toHaveLength(3);
  expectOneLiveRegion(`${where}, change sheet`);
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

describe("the tour's one live region", () => {
  for (const role of ROLE_ORDER) {
    it(`is the only live region in every ${role} view, with a sheet open`, async () => {
      await mount(<TourStudio currentYear={2026} />);
      await pickRole(ROLES[role].name);
      for (const screen of ROLES[role].screens) {
        const label = screen[0].toUpperCase() + screen.slice(1);
        await click(byText(document.querySelector('nav[aria-label="Tour screens"]')!, new RegExp(`^${label}$`))!);
        const where = `${role} ${screen}`;
        expectOneLiveRegion(where);

        await click(document.querySelector('button[aria-label^="Switch role"]')!);
        expectOneLiveRegion(`${where}, role sheet`);
        await click(byText(top(), /^Reset demo$/)!);
        expectOneLiveRegion(`${where}, reset sheet`);
        await click(top().querySelector('button[aria-label="Close"]')!);
        expect(dialogs()).toHaveLength(0);

        await stackSheets(where);
        await click(top().querySelector('button[aria-label="Close"]')!);
        expect(dialogs()).toHaveLength(0);
        expectOneLiveRegion(`${where}, sheets closed`);
      }
    });
  }

  it("stays the only live region while the count field shows an error and a stale draft", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await pickRole("Manager");
    const input = document.querySelector<HTMLInputElement>('main input[inputmode="numeric"]')!;
    await type(input, "");
    expect(document.querySelector("main")!.textContent).toContain("Enter a whole number from 0 to 9,999.");
    expectOneLiveRegion("count error");
    await type(input, "7");
    await click(byText(document, /^Wine details/)!);
    await click(top().querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]:not([disabled])')!);
    await click(byText(top(), /^Confirm$/)!);
    expect(document.querySelector("main")!.textContent).toContain("since you typed. Check your count.");
    expectOneLiveRegion("stale draft");
  });
});
