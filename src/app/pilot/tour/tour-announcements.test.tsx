import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, click, mount } from "@/test/render";
import { TourStudio } from "./tour-studio";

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

const LIVE = "[aria-live], [role=status], [role=alert], [role=log]";

const top = () => [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1)!;
const byText = (root: ParentNode, text: RegExp) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((item) => text.test(item.textContent?.trim() ?? ""));
const main = () => document.querySelector("main")!;
const quantity = () => main().querySelector<HTMLInputElement>('input[inputmode="numeric"]')!;
const logItems = () => [...document.querySelectorAll("[role=log] li")].map((item) => item.textContent);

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
async function pickRole(name: string) {
  await click(document.querySelector('button[aria-label^="Switch role"]')!);
  await click(byText(top(), new RegExp(`^${name}`))!);
}
async function confirm() {
  await click(byText(top(), /^Confirm$/)!);
}
async function visit(name: string) {
  await click(byText(document.querySelector('nav[aria-label="Tour screens"]')!, new RegExp(`^${name}$`))!);
}

/**
 * Watches every live region in the document, which is what a screen reader
 * announces. Anything added to a region or changed inside it is recorded;
 * whole list items leaving the list (the log keeping its newest items) are
 * not announcements and are counted apart.
 */
function watchLiveRegions() {
  const added: string[] = [];
  const stray: string[] = [];
  let removedItems = 0;
  const regionOf = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest(LIVE) ?? null;
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (!regionOf(record.target)) continue;
      if (record.type === "characterData") stray.push(`text changed to "${record.target.textContent}"`);
      else if (record.type === "attributes") stray.push(`attribute ${record.attributeName} changed`);
      else {
        record.addedNodes.forEach((node) => {
          if (node instanceof HTMLLIElement && record.target instanceof HTMLOListElement) added.push(node.textContent ?? "");
          else stray.push(`added ${node.nodeName} "${node.textContent}"`);
        });
        record.removedNodes.forEach((node) => {
          if (node instanceof HTMLLIElement) removedItems += 1;
          else stray.push(`removed ${node.nodeName} "${node.textContent}"`);
        });
      }
    }
  });
  observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  return {
    stop: async () => {
      await act(async () => { await Promise.resolve(); });
      observer.disconnect();
      return { added, stray, removedItems };
    },
  };
}

/** Runs `steps` and expects the live regions to gain exactly one item and change nothing else. */
async function expectOneAnnouncement(steps: () => Promise<void>, text: RegExp) {
  const watch = watchLiveRegions();
  await steps();
  const heard = await watch.stop();
  expect(heard.stray).toEqual([]);
  expect(heard.added).toHaveLength(1);
  expect(heard.added[0]).toMatch(text);
}

async function expectSilence(steps: () => Promise<void>) {
  const watch = watchLiveRegions();
  await steps();
  expect(await watch.stop()).toEqual({ added: [], stray: [], removedItems: 0 });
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

async function saveCount(value: number) {
  await type(quantity(), String(value));
  await choose(main().querySelector<HTMLSelectElement>("select:not([disabled])")!, "New delivery");
  await click(byText(main(), /^Review count/)!);
  await confirm();
}

describe("one announcement per confirmed change", () => {
  it("announces each pour, including two identical pours in a row, and an opened bottle", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await pickRole("Staff");
    for (let turn = 0; turn < 2; turn += 1) {
      await expectOneAnnouncement(async () => {
        await click(byText(main(), /^Pour 150 ml/)!);
        await confirm();
      }, /^150 ml poured in bin/);
    }
    await expectOneAnnouncement(async () => {
      await click(byText(main(), /^Open a bottle/)!);
      await confirm();
    }, /^Bottle opened in bin .*750 ml left in the open bottle and \d+ sealed/);
    expect(logItems()).toHaveLength(3);
  });

  it("announces a bottle served from Wine details", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await pickRole("Manager");
    await expectOneAnnouncement(async () => {
      await click(byText(main(), /^Wine details/)!);
      await click(byText(top(), /^Serve a bottle/)!);
      await confirm();
    }, /^Bottle logged in bin A1\. Now 4 sealed bottles\.$/);
  });

  it("announces a bottle drunk from the cellar", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await expectOneAnnouncement(async () => {
      await click(byText(main(), /^Drink one/)!);
      await confirm();
    }, /^Bottle logged in bin/);
  });

  it("announces a saved count with its new figure, then each count after it", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await pickRole("Manager");
    await expectOneAnnouncement(() => saveCount(6), /^Count saved in bin A1\. Now 6 sealed bottles\.$/);
    // Move on, then come back and save the same bin again.
    await click(main().querySelector('button[aria-label^="Bin A1"]')!);
    await expectOneAnnouncement(() => saveCount(7), /^Count saved in bin A1\. Now 7 sealed bottles\.$/);
  });

  it("announces a finished count once, and says nothing for the bins counted before it", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await pickRole("Manager");
    await expectOneAnnouncement(() => saveCount(6), /^Count saved in bin A1/);
    await expectSilence(async () => {
      await click(byText(main(), /^Next bin/)!);
      for (let bin = 0; bin < 13; bin += 1) await click(byText(main(), /^Count and next/)!);
    });
    await expectOneAnnouncement(async () => {
      await click(byText(main(), /^Finish count/)!);
    }, /^Count complete: 15 bins counted\.$/);
    expect(main().textContent).toContain("Count complete");
  });

  it("puts a count that finishes the count in one item", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await pickRole("Manager");
    await click(byText(main(), /^Skip/)!);
    await expectSilence(async () => {
      for (let bin = 0; bin < 14; bin += 1) await click(byText(main(), /^Count and next/)!);
    });
    expect(main().textContent).toContain("Bin A1");
    await expectOneAnnouncement(
      () => saveCount(6),
      /^Count saved in bin A1\. Now 6 sealed bottles\. Count complete: 15 bins counted\.$/,
    );
  });

  it("announces a reset once", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await click(byText(main(), /^Drink one/)!);
    await confirm();
    await expectOneAnnouncement(async () => {
      await click(document.querySelector('button[aria-label^="Switch role"]')!);
      await click(byText(top(), /^Reset demo$/)!);
      await click(byText(top(), /^Reset demo$/)!);
    }, /^Sample cellar reset\.$/);
    expect(logItems()).toEqual(["Sample cellar reset."]);
  });

  it("announces a change that reorders the Insights groups, and no panel announces it again", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await visit("Insights");
    await click(byText(main(), /^Grape$/)!);
    // Group labels only: a row's amounts change with every drink, its label does not.
    const labels = () => [...main().querySelectorAll<HTMLButtonElement>('button[aria-controls="tour-insights-drill"]')]
      .map((row) => row.firstElementChild!.firstElementChild!.textContent ?? "");
    const shown = () => main().querySelector("#tour-insights-drill-title")!.textContent;
    const before = labels();
    const group = shown();
    expect(new Set(before).size).toBe(before.length);
    // Drink the first bottle to close until the labels reorder (four drinks in the Grape lens at the time of writing).
    let drinks = 0;
    while (drinks < 12 && labels().join("|") === before.join("|")) {
      const logged = logItems().length;
      await expectOneAnnouncement(async () => {
        await click(byText(main(), /^Drink the first to close/)!);
        await confirm();
      }, /^Bottle logged in bin/);
      drinks += 1;
      expect(logItems().length).toBe(Math.min(5, logged + 1));
      expect(shown()).toBe(group);
    }
    const after = labels();
    expect(drinks).toBeGreaterThan(2);
    expect(after).not.toEqual(before);
    expect([...after].sort()).toEqual([...before].sort());
    expect(shown()).toBe(group);
  });

  it("makes a finished count read-only, starts a new count without a log item and logs the next finish once", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await pickRole("Manager");
    await visit("Count");
    for (let bin = 0; bin < 14; bin += 1) await click(byText(main(), /^Count and next/)!);
    await expectOneAnnouncement(async () => {
      await click(byText(main(), /^Finish count/)!);
    }, /^Count complete: 15 bins counted\.$/);
    expect(main().querySelectorAll("input")).toHaveLength(0);
    expect(main().textContent).toContain("Count complete");
    const logged = logItems();
    await expectSilence(async () => { await click(byText(main(), /^Start a new count$/)!); });
    expect(logItems()).toEqual(logged);
    expect(main().textContent).toContain("0 of 15 bins counted");
    expect(quantity().value).toBe("5");
    for (let bin = 0; bin < 14; bin += 1) await click(byText(main(), /^Count and next/)!);
    await expectOneAnnouncement(async () => {
      await click(byText(main(), /^Finish count/)!);
    }, /^Count complete: 15 bins counted\.$/);
  });

  it("keeps a finished count finished when a bottle is opened in a counted bin, until reset", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await pickRole("Owner");
    await visit("Count");
    for (let bin = 0; bin < 14; bin += 1) await click(byText(main(), /^Count and next/)!);
    await click(byText(main(), /^Finish count/)!);
    expect(logItems()).toEqual(["Count complete: 15 bins counted."]);
    expect(main().querySelectorAll("[data-stale-line]")).toHaveLength(0);

    await visit("Service");
    await expectOneAnnouncement(async () => {
      await click(byText(main(), /^Open a bottle/)!);
      await confirm();
    }, /^Bottle opened in bin/);
    await visit("Count");
    expect(main().textContent).toContain("Count complete");
    expect(main().textContent).not.toContain("14 of 15");
    expect(main().querySelectorAll("input")).toHaveLength(0);
    expect(logItems()).toHaveLength(2);
    expect(logItems().filter((text) => text?.includes("Count complete"))).toHaveLength(1);
    const stale = main().querySelectorAll("[data-stale-line]");
    expect(stale).toHaveLength(1);
    expect(stale[0].textContent).toMatch(/^Stock changed to \d+ since counted\.$/);
    expect(stale[0].closest(LIVE)).toBeNull();

    await click(document.querySelector('button[aria-label^="Switch role"]')!);
    await click(byText(top(), /^Reset demo$/)!);
    await click(byText(top(), /^Reset demo$/)!);
    await pickRole("Owner");
    await visit("Count");
    expect(main().querySelectorAll("[data-stale-line]")).toHaveLength(0);
    expect(main().textContent).toContain("0 of 15 bins counted");
  });

  it("says nothing for selection, navigation, drill-down or sheets", async () => {
    await mount(<TourStudio currentYear={2026} />);
    await expectSilence(async () => {
      await visit("Atlas");
      await click(main().querySelector<HTMLButtonElement>('button[aria-pressed="false"]')!);
      await visit("Insights");
      await click(byText(main(), /^Region$/)!);
      await click(main().querySelectorAll<HTMLButtonElement>('button[aria-controls="tour-insights-drill"]')[1]);
      await click(document.querySelector('button[aria-label="Ask Terroir"]')!);
      await click(top().querySelector('button[aria-label="Close"]')!);
      await pickRole("Owner");
      await visit("Count");
      await type(quantity(), "9");
      await visit("Service");
      await click(byText(main(), /^Pour 150 ml|^Open a bottle/)!);
      await click(byText(top(), /^Not now$/)!);
    });
  });
});
