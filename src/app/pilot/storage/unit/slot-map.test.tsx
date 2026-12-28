import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_REFUSALS } from "@/domains/pilot/storage/port";
import { cleanup, mount } from "@/test/render";
import { alerts, button, settle } from "../storage-test-helpers";
import { at, comeBack, inSheet, opening, press, pressNamed, pressSlot, RED, sheet, status, testRack, WHITE } from "./slot-map-test-helpers";
import { UnitDetail } from "./unit-detail";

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

describe("what is in the slots", () => {
  it("says it in words on each opening, and shows it", async () => {
    const { red, white, put } = rack;
    await put(red[0], at(1, 2));
    await put(white[0], at(2, 1, 2));
    await put(red[1], at(3, 1, null));
    await put(white[1], at(3, 1, null));
    await open();
    expect(["1/1", "1/2", "2/1", "3/1"].map((one) => [opening(one).getAttribute("aria-label"), opening(one).textContent, opening(one).dataset.look])).toEqual([
      ["Row 1, column 1: empty", "", "empty"], [`Row 1, column 2: ${RED}`, "", "full"],
      [`Row 2, column 1: 1 of 2 bottles. ${WHITE}`, "1/2", "part"], [`Row 3, column 1: 2 of 3 bottles. ${RED}; ${WHITE}`, "2", "part"],
    ]);
  });
});

describe("moving and taking out", () => {
  it("moves a bottle to the next press, and marks where it is until then", async () => {
    await rack.put(rack.red[0], at(1, 1));
    const shown = await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    expect(sheet()).toBeNull();
    expect(status()).toEqual([`Moving ${RED}. Press where it goes.`]);
    expect(shown.textContent).toContain("In a slot for one bottle, two bottles change places.");
    expect(opening("1/1").dataset.lit).toBe("true");
    await pressSlot("1/4");
    expect(await rack.saved()).toEqual([[rack.red[0], at(1, 4)]]);
    expect(status()).toEqual([`${RED} is now in Row 1, column 4.`]);
    await press("Undo");
    expect(await rack.saved()).toEqual([[rack.red[0], at(1, 1)]]);
    expect(document.activeElement).toBe(opening("1/1"));
  });

  it("puts nothing in the slot under the button when Move is pressed twice", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    rack.server.sent = [];
    const tap = (target: Element, detail: number) => act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })); });
    const start = performance.now() + 10_000;
    const now = vi.spyOn(performance, "now").mockReturnValue(start);
    await tap(document.querySelector(`button[aria-label="Move ${RED}"]`)!, 1);
    now.mockReturnValue(start + 300);
    await tap(opening("1/3"), 2);
    expect([sheet(), rack.server.sent]).toEqual([null, []]);
    now.mockReturnValue(start + 500);
    await tap(opening("1/3"), 1);
    now.mockRestore();
    await settle();
    expect(await rack.saved()).toEqual([[rack.red[0], at(1, 3)]]);
  });

  it("opens nothing beside the slots either when Close is pressed twice, for a moment and only for a finger", async () => {
    page.query = rack.query;
    const shown = await mount(<><UnitDetail /><a href="#collection">Collection</a></>);
    await settle();
    await pressSlot("1/1");
    const link = [...shown.querySelectorAll("a")].find((one) => one.textContent === "Collection")!;
    /** Whether a press goes through. */
    const tap = async (target: Element, detail: number) => {
      const event = new MouseEvent("click", { bubbles: true, cancelable: true, detail });
      await act(async () => { target.dispatchEvent(event); });
      return !event.defaultPrevented;
    };
    // Later than in the test before, whose guard can still be there.
    const start = performance.now() + 20_000;
    const now = vi.spyOn(performance, "now").mockReturnValue(start);
    await tap(button("Close"), 1);
    now.mockReturnValue(start + 300);
    expect([sheet(), await tap(link, 2), await tap(link, 0)]).toEqual([null, false, true]);
    now.mockReturnValue(start + 500);
    expect(await tap(link, 1)).toBe(true);
    now.mockRestore();
  });

  it("keeps the words short when two wines would read the same in them", async () => {
    const [first, second] = ["Upper Hill", "Lower Hill"].map((hill) => `${hill} Cabernet Sauvignon Reserve`);
    const [one] = await rack.server.world.addBottles(rack.server.cellar, rack.kitchen, { ...rack.wine(first), producerName: "Example Family Vineyards" }, 1);
    const [two] = await rack.server.world.addBottles(rack.server.cellar, rack.kitchen, { ...rack.wine(second), producerName: "Example Family Vineyards" }, 1);
    await rack.put(one, at(1, 1));
    await rack.put(two, at(1, 2));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move Example Family Vineyards, ${first} 2019`);
    await pressSlot("1/2");
    expect(status()).toEqual(["The two bottles changed places."]);
  });

  it("lets two bottles change places", async () => {
    await rack.put(rack.red[0], at(3, 1, null));
    await rack.put(rack.white[0], at(1, 1));
    await open();
    await pressSlot("3/1");
    await pressNamed(`Move one: ${RED}`);
    await pressSlot("1/1");
    expect(new Map(await rack.saved())).toEqual(new Map([[rack.red[0], at(1, 1)], [rack.white[0], at(3, 1, null)]]));
    expect(status()).toEqual([`${RED} and ${WHITE} changed places.`]);
  });

  it("puts nothing in a pile that is full, and goes on moving", async () => {
    for (const bottleId of rack.red) await rack.put(bottleId, at(3, 1, null));
    await rack.put(rack.white[0], at(1, 1));
    await open();
    rack.server.sent = [];
    await pressSlot("1/1");
    await pressNamed(`Move ${WHITE}`);
    await pressSlot("3/1");
    expect(status()).toEqual(["Row 3, column 1 is full. Choose another one, or take a bottle out of it first."]);
    await press("Don’t move it");
    expect(rack.server.sent).toEqual([]);
    expect(status()).toEqual([]);
    expect(document.activeElement).toBe(opening("1/1"));
  });

  it("doesn't say that a pile is full any more once another phone took a bottle out of it", async () => {
    for (const bottleId of rack.red) await rack.put(bottleId, at(3, 1, null));
    await rack.put(rack.white[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${WHITE}`);
    await pressSlot("3/1");
    const [[, slot]] = (await rack.saved()).filter(([id]) => id === rack.red[0]);
    await rack.put(rack.red[0], null, slot);
    await comeBack();
    expect(status()).toEqual([`Moving ${WHITE}. Press where it goes.`]);
  });

  it("stops moving when the same opening is pressed again", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    rack.server.sent = [];
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    await pressSlot("1/1");
    expect([status(), sheet(), rack.server.sent]).toEqual([[], null, []]);
  });

  it("takes one out of a pile", async () => {
    for (const bottleId of [rack.red[0], rack.red[1], rack.white[0]]) await rack.put(bottleId, at(3, 1, null));
    await open();
    await pressSlot("3/1");
    expect(inSheet()).toEqual([RED, "2 bottles", WHITE, "1 bottle"]);
    await pressNamed(`Take one out: ${RED}`);
    expect(await rack.saved()).toHaveLength(2);
    expect(status()).toEqual([`${RED} is out of its slot.`]);
  });
});

describe("bottles one behind the other", () => {
  it("says which one is in front", async () => {
    await rack.put(rack.red[0], at(2, 1, 1));
    await rack.put(rack.white[0], at(2, 1, 2));
    await open();
    await pressSlot("2/1");
    expect(inSheet()).toEqual([RED, "Front", WHITE, "Back"]);
  });

  it("asks where a bottle goes that is being moved there, also within the same opening", async () => {
    await rack.put(rack.red[0], at(2, 1, 1));
    await open();
    await pressSlot("2/1");
    await pressNamed(`Move ${RED}, front`);
    await pressSlot("2/1");
    expect(sheet()!.textContent).toContain(`Moving ${RED} from Row 2, column 1, front. Where does it go?`);
    expect(inSheet()).toEqual(["Front", RED, "It is here now.", "Back", "Empty"]);
    await pressNamed("Put it here: Back");
    expect(await rack.saved()).toEqual([[rack.red[0], at(2, 1, 2)]]);
  });

  it("lets the one in front and the one at the back change places", async () => {
    await rack.put(rack.red[0], at(2, 1, 1));
    await rack.put(rack.white[0], at(2, 1, 2));
    await open();
    await pressSlot("2/1");
    await pressNamed(`Move ${WHITE}, back`);
    await pressSlot("2/1");
    await pressNamed("Change places: Front");
    expect(new Map(await rack.saved())).toEqual(new Map([[rack.red[0], at(2, 1, 2)], [rack.white[0], at(2, 1, 1)]]));
    expect(sheet()).toBeNull();
  });

  it("goes on moving when the person closes the sheet without choosing", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    await pressSlot("2/2");
    await press("Close");
    expect(status()).toEqual([`Moving ${RED}. Press where it goes.`]);
  });
});

describe("when it isn't saved", () => {
  it("keeps what went wrong with a move beside the slots, in place of the words about moving", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    await rack.put(rack.red[0], at(1, 4), at(1, 1));
    await pressSlot("1/2");
    expect(alerts()).toEqual([STORAGE_REFUSALS.STORAGE_BOTTLE_MOVED.message]);
    expect(status()).toEqual([]);
    // Until the person has answered it, the button leads there.
    await act(async () => button("Change").focus());
    await press("Change");
    expect([document.activeElement, document.querySelector("form")]).toEqual([document.querySelector('[role="alert"]'), null]);
    await press("See what is saved");
    expect(status()).toEqual([]);
    expect(opening("1/4").dataset.look).toBe("full");
  });
});
