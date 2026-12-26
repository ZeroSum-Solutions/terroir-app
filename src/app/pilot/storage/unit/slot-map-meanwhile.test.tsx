import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_REFUSALS } from "@/domains/pilot/storage/port";
import { cleanup, click, mount } from "@/test/render";
import { alerts, button, plainRow, settle, submit } from "../storage-test-helpers";
import { at, comeBack, opening, press, pressNamed, pressSlot, quiet, RED, sheet, status, testRack } from "./slot-map-test-kit";
import { UnitDetail } from "./unit-detail";

/** What happens on another phone, on a slow connection or behind the page while a person works on the slots. */

const page = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/storage/unit", useRouter: () => ({}), useSearchParams: () => new URLSearchParams(page.query) }));

let rack: Awaited<ReturnType<typeof testRack>>;
beforeEach(async () => {
  rack = await testRack();
  page.query = rack.query;
});
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.unstubAllGlobals();
});
async function open() {
  const shown = await mount(<UnitDetail />);
  await settle();
  return shown;
}
/** An answer that comes when the test says so. */
function held<T>(answer: T) {
  let come = () => {};
  const promise = new Promise<T>((done) => { come = () => done(answer); });
  return { promise, arrive: async () => { await act(async () => come()); await settle(); await quiet(); } };
}
const noAccountCheck = () => { rack.server.workspaces = () => { throw new TypeError("Failed to fetch"); }; };

describe("when another phone changes the rows", () => {
  const oneOnTop = () => [{ ...plainRow, from: null }, ...rack.rows.map((row, index) => ({ ...row, from: index + 1 }))];

  it("gives the focus back to the slot of the sheet that it closes", async () => {
    await open();
    await pressSlot("1/2");
    await rack.change(oneOnTop());
    await comeBack();
    expect([sheet(), document.activeElement]).toEqual([null, opening("1/2")]);
  });

  it("takes Undo away, because its slots are others now", async () => {
    await rack.put(rack.red[0], at(1, 2));
    await open();
    await pressSlot("1/2");
    await pressNamed(`Take out ${RED}`);
    expect(button("Undo").disabled).toBe(false);
    await rack.change(oneOnTop());
    await comeBack();
    expect(() => button("Undo")).toThrow();
  });

  it("sends a change again for the rows that the person saw, so nothing lands in another row", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    rack.server.sent = [];
    rack.server.next = ["lost"];
    await pressSlot("1/2");
    await rack.change(oneOnTop());
    await comeBack();
    await press("Send again");
    expect(new Set(rack.server.sent.map((one) => JSON.stringify(one))).size).toBe(1);
    expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_UNIT_STALE.message]);
    expect((await rack.saved()).map(([, slot]) => slot)).toEqual([at(2, 1)]);
  });
});

describe("while a change is on its way", () => {
  it("says so, and nothing else can start", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    const sent = held(null);
    rack.server.sent = [];
    rack.server.next = [sent.promise];
    await pressSlot("1/2");
    expect(status()).toEqual(["Saving…"]);
    await press("Change");
    await pressSlot("1/3");
    expect([document.querySelector("form"), sheet(), rack.server.sent.length]).toEqual([null, null, 1]);
    await sent.arrive();
    expect((await rack.saved()).map(([, slot]) => slot)).toEqual([at(1, 2)]);
    await press("Change");
    expect(document.querySelector("form")).not.toBeNull();
  });

  it("keeps an unclear answer on the screen, whatever else is pressed", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    rack.server.next = ["lost"];
    await pressSlot("1/2");
    await press("Delete");
    expect(alerts()[0]).toContain("we don’t know if this was saved");
    expect(button("Send again").disabled).toBe(false);
  });
});

describe("the words about a change", () => {
  it("don't say that all is saved while a later move is unclear, or after it", async () => {
    await rack.put(rack.red[0], at(1, 1));
    const shown = await open();
    await press("Change");
    await submit();
    await settle();
    expect(shown.textContent).toContain("Your changes are saved.");
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    expect(shown.textContent).toContain("Your changes are saved.");
    rack.server.next = ["lost"];
    await pressSlot("1/2");
    expect(shown.textContent).not.toContain("Your changes are saved.");
    await press("Send again");
    expect(shown.textContent).not.toContain("Your changes are saved.");
  });

  it("can still be sent again after the slots were off the page", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    rack.server.next = ["lost"];
    await pressSlot("1/2");
    rack.server.nextRead = [Response.json({ code: "SETUP_ACTOR_DISABLED", message: "Not now" }, { status: 403 })];
    await comeBack();
    expect(opening("1/2")).toBeNull();
    await press("Try again");
    await press("Send again");
    expect([await rack.saved(), status()]).toEqual([[[rack.red[0], at(1, 2)]], [`${RED} is now in Row 1, column 2.`]]);
    expect(document.activeElement).toBe(opening("1/2"));
  });

  it("move the slot with the focus back into view when they push it off the screen, and leave one alone that was not on it", async () => {
    let grow = () => {};
    vi.stubGlobal("ResizeObserver", class { constructor(tell: () => void) { grow = tell; } observe() {} disconnect() {} });
    await open();
    const bar = document.querySelector<HTMLElement>("#slots-title ~ div")!;
    const slot = opening("2/1");
    const scrolled = vi.spyOn(slot, "scrollIntoView");
    const rect = (top: number, height: number) => ({ top, bottom: top + height }) as DOMRect;
    slot.focus();
    const shows = (barHeight: number, slotTop: number) => {
      vi.spyOn(bar, "offsetHeight", "get").mockReturnValue(barHeight);
      vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(rect(12, barHeight));
      vi.spyOn(slot, "getBoundingClientRect").mockReturnValue(rect(slotTop, 44));
      grow();
      return scrolled.mock.calls.length;
    };
    // The window is 768 high.
    expect([shows(100, 800), shows(200, 1_000), shows(260, 100), shows(260, -60)]).toEqual([1, 1, 2, 2]);
  });
});

describe("when the page is held for an account check", () => {
  it.each(["Close", `Move ${RED}`])("gives the focus back to the slot after %s, although the sheet stood aside before", async (words) => {
    await rack.put(rack.red[0], at(1, 2));
    await open();
    await pressSlot("1/2");
    await comeBack();
    await click(document.querySelector(`button[aria-label="${words}"]`) ?? button(words));
    await settle();
    expect([sheet(), document.activeElement]).toEqual([null, opening("1/2")]);
  });

  it("gives the slot the focus when the answer came behind the check", async () => {
    await rack.put(rack.red[0], at(1, 2));
    await open();
    await pressSlot("1/2");
    const sent = held(null);
    rack.server.next = [sent.promise];
    await click(document.querySelector(`button[aria-label="Take out ${RED}"]`)!);
    noAccountCheck();
    await comeBack();
    await sent.arrive();
    // What is hidden takes no focus in a browser.
    await act(async () => (document.activeElement as HTMLElement).blur());
    rack.server.workspaces = null;
    await comeBack();
    expect(document.activeElement).toBe(opening("1/2"));
  });
});
