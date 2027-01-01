import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Corners } from "@/domains/pilot/storage/port";
import { cleanup, mount } from "@/test/render";
import { alerts, command, plainRow, settle } from "../storage-test-helpers";
import { at, comeBack, inSheet, opening, press, pressNamed, pressSlot, quiet, RED, sheet, status, testRack, WHITE } from "./slot-map-test-helpers";
import { UnitDetail } from "./unit-detail";

const page = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => "/pilot/storage/unit", useRouter: () => ({}), useSearchParams: () => new URLSearchParams(page.query) }));

/** The grid lies over the left half of a photo that is 1000 pixels wide and 600 high. */
const HALF: Corners = [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 10_000 }, { x: 0, y: 10_000 }];
let rack: Awaited<ReturnType<typeof testRack>>;
let mediaId: string;
let shown: HTMLElement;
const focused = vi.fn();
/** A clock that runs so fast that no press is the second half of a double tap, also not of one in the test before. */
let now = performance.now();
/** The words above the slots get another height. */
let grow = () => {};
/** The browser says whether the photo is on the screen. What is hidden has no height. */
let photoSeen = (_seen: boolean, _height: number) => {};
const scroll = vi.fn();
Element.prototype.scrollIntoView = function (this: Element) { scroll(this.getAttribute("data-opening")); };
/** Another phone changes the unit. */
const change = (more: object = {}, expectedVersion = 1) => command(rack.server, {
  kind: "change_unit", unitId: rack.unitId, expectedVersion, name: "Test rack", look: "rack", placeId: rack.kitchen, takesOut: 0, photo: { mediaId, description: null, corners: HALF },
  rows: [{ ...plainRow, missing: [4] }, rack.rows[1], rack.rows[2]].map((row, index) => ({ ...row, from: { row: index + 1, shift: 0 } })), ...more,
});
async function open(bottle?: string) {
  page.query = `${rack.query}${bottle ? `&bottle=${bottle}` : ""}`;
  shown = await mount(<UnitDetail />);
  await settle();
  scroll.mockClear();
}
beforeEach(async () => {
  rack = await testRack();
  mediaId = await rack.server.world.addPhoto(rack.server.cellar.accountId);
  await rack.put(rack.red[0], at(1, 1));
  await change();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ x: 200, y: 100, width: 1000, height: 600 }));
  const focus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, how) { if (this.matches("[data-opening]")) focused(this.dataset.opening, how?.preventScroll ?? false); focus.call(this, how); });
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private tell: (seen: object[]) => void) {}
    // A link of Next.js has one too.
    observe(target: Element) { if (target.matches("div")) photoSeen = (isIntersecting, height) => this.tell([{ isIntersecting, boundingClientRect: { height } }]); }
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal("ResizeObserver", class { constructor(tell: () => void) { grow = tell; } observe() {} disconnect() {} });
  vi.spyOn(performance, "now").mockImplementation(() => (now += 1_000));
  await open();
  focused.mockClear();
});
afterEach(async () => {
  await cleanup();
  window.dispatchEvent(new Event("terroir:session-changed"));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
/** Presses the photo in the middle of an opening. */
async function pressPhoto(row: number, column: number, of: number, detail = 1) {
  const target = shown.querySelector("img")!.parentElement!;
  await act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail, clientX: 200 + ((column - 0.5) / of) * 500, clientY: 100 + (row - 0.5) * 200 })); });
  await settle();
  await quiet();
}
const look = (spot: string) => shown.querySelector<HTMLElement>(`[data-spot="${spot}"]`)!.dataset.look;
const key = (name: string, target: Element = document.activeElement!, how: KeyboardEventInit = {}) => act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...how })); });
const lit = () => [...shown.querySelectorAll<HTMLElement>("[data-spot][data-lit]")].map(({ dataset }) => dataset.spot);

it("puts a bottle in the slot that was pressed on the photo, and stays with the photo", async () => {
  expect(shown.textContent).toContain("These are the same slots. You can press them here too.");
  expect(shown.querySelector("img")!.alt).toBe("Photo without a description");
  expect(look("1/3")).toBe("empty");
  await pressPhoto(1, 3, 4);
  expect(sheet()!.querySelector("h2")!.textContent).toBe("Row 1, column 3");
  await pressNamed(`Put 1 here: ${WHITE}`);
  expect((await rack.saved()).map(([, slot]) => slot)).toEqual([at(1, 1), at(1, 3)]);
  expect(status()).toEqual([`${WHITE} is now in Row 1, column 3.`]);
  expect(look("1/3")).toBe("full");
  // The keyboard goes on from there, and the page doesn't scroll away from the photo.
  grow();
  expect([document.activeElement, scroll.mock.calls]).toEqual([opening("1/3"), []]);
  expect(focused.mock.calls).toEqual([["1/3", true]]);
  await pressSlot("1/2");
  await press("Close");
  expect(scroll.mock.calls).toEqual([["1/2"]]);
  grow();
  expect(scroll.mock.calls).toEqual([["1/2"], ["1/2"]]);
});

it("moves a bottle on the photo, and lights where it is meanwhile", async () => {
  await pressPhoto(1, 1, 4);
  expect(inSheet()).toEqual([RED]);
  await pressNamed(`Move ${RED}`);
  expect(lit()).toEqual(["1/1"]);
  await pressPhoto(3, 1, 1);
  expect((await rack.saved()).map(([, slot]) => slot)).toEqual([at(3, 1, null)]);
  expect([lit(), scroll.mock.calls]).toEqual([[], []]);
});

it("keeps the photo where it is while words come and go above it", async () => {
  const bar = shown.querySelector("#slots-title ~ div")!;
  const over = () => [bar.className.includes("over"), !bar.querySelector('[role="status"] > div')!.className.includes("mt-md"), shown.textContent!.includes("Row 1 is at the top, and column 1 on the left.")];
  await pressSlot("1/1");
  await pressNamed(`Move ${RED}`);
  // From the slots, the words have their own room.
  expect(over()).toEqual([false, false, false]);
  await press("Don’t move it");
  await pressPhoto(1, 1, 4);
  await pressNamed(`Move ${RED}`);
  expect(status()).toEqual([`Moving ${RED}. Press where it goes.`]);
  expect(over()).toEqual([true, true, true]);
  await pressPhoto(1, 2, 4);
  expect(status()).toEqual([`${RED} is now in Row 1, column 2.`]);
  expect(over()).toEqual([true, true, true]);
  // Hidden for an account check, the photo comes back as it was. Scrolled away from, it gives the words their room, so they cover no slot.
  for (const [seen, height] of [[false, 0], [true, 600]] as const) {
    await act(async () => photoSeen(seen, height));
    expect(over()).toEqual([true, true, true]);
  }
  await act(async () => photoSeen(false, 600));
  expect(over()).toEqual([false, false, false]);
});

/** The photo stands 30 pixels lower while `lower` says so. What the page scrolls to make up for it. */
function measured(lower: () => boolean) {
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(() => DOMRect.fromRect({ x: 200, y: lower() ? 130 : 100, width: 1000, height: 600 }));
  return vi.spyOn(window, "scrollBy").mockImplementation(() => {});
}

it("moves the page back under the finger when the words above the slots get another height with the first press", async () => {
  await cleanup();
  await open(rack.red[0]);
  const long = () => shown.textContent!.includes("That slot is lit.");
  const scrollBy = measured(long);
  expect(long()).toBe(true);
  await pressPhoto(1, 1, 4);
  expect([long(), scrollBy.mock.calls]).toEqual([false, [[{ top: -30, behavior: "instant" }]]]);
  await press("Close");
  await pressPhoto(1, 2, 4);
  expect(scrollBy).toHaveBeenCalledTimes(1);
});

it("keeps what is below the photo as high as it was, so that the end of the page stays where it is", async () => {
  // The room is the same button, which cannot be seen or reached, so it is as high at every size of the text.
  const below = () => [...shown.querySelectorAll<HTMLElement>("button")].filter((one) => one.textContent === "Suggest places").map((one) => [one.parentElement!.className.includes("invisible") && one.tabIndex === -1, Boolean(shown.querySelector("img")!.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING)]);
  expect(below()).toEqual([[false, true]]);
  await pressPhoto(1, 1, 4);
  await pressNamed(`Move ${RED}`);
  expect(below()).toEqual([[true, true]]);
  await press("Don’t move it");
  expect(below()).toEqual([[false, true]]);
  await pressSlot("1/1");
  await pressNamed(`Move ${RED}`);
  expect(below()).toEqual([]);
});

it.each([["scrolls the photo off the screen", () => photoSeen(false, 600)], ["presses a slot in the grid", () => opening("1/2").click()]])("makes up for the room that the words get when somebody %s during a move", async (_, leave) => {
  await pressPhoto(1, 1, 4);
  await pressNamed(`Move ${RED}`);
  const over = () => shown.querySelector("#slots-title ~ div")!.className.includes("over");
  const scrollBy = measured(() => !over());
  await act(async () => leave());
  expect([over(), scrollBy.mock.calls]).toEqual([false, [[{ top: 30, behavior: "instant" }]]]);
});

it("scrolls nothing for somebody who works in the grid", async () => {
  await cleanup();
  await open(rack.red[0]);
  const scrollBy = measured(() => shown.textContent!.includes("That slot is lit."));
  await act(async () => photoSeen(false, 600));
  await pressSlot("1/2");
  expect([shown.textContent!.includes("That slot is lit."), scrollBy.mock.calls]).toEqual([false, []]);
});

it("stays with the photo for a key that goes to no slot", async () => {
  await pressPhoto(1, 1, 4);
  await pressNamed(`Move ${RED}`);
  const over = () => shown.querySelector("#slots-title ~ div")!.className.includes("over");
  for (const [name, how] of [["Control", { ctrlKey: true }], ["Alt", { altKey: true }], ["Shift", { shiftKey: true }], ["Tab", { altKey: true }], ["Home", { ctrlKey: true }], ["ArrowRight", { metaKey: true }], ["+", { ctrlKey: true }], ["PrintScreen", {}]] as const) await key(name, document.activeElement!, how);
  expect(over()).toBe(true);
  await key("Tab", document.activeElement!, { shiftKey: true });
  expect(over()).toBe(false);
});

it("keeps the help while the slots are read again after a move", async () => {
  await pressPhoto(1, 1, 4);
  await pressNamed(`Move ${RED}`);
  rack.server.nextRead = [new Promise(() => {})];
  await pressPhoto(1, 2, 4);
  expect(["Loading the slots…", "Row 1 is at the top, and column 1 on the left."].map((words) => shown.textContent!.includes(words))).toEqual([true, true]);
});

describe("stays with the photo after", () => {
  const stays = () => {
    grow();
    expect([shown.querySelector("#slots-title ~ div")!.className.includes("over"), scroll.mock.calls]).toEqual([true, []]);
  };

  it("a move that is called off", async () => {
    await pressPhoto(1, 1, 4);
    await pressNamed(`Move ${RED}`);
    await press("Don’t move it");
    expect(document.activeElement).toBe(opening("1/1"));
    stays();
  });

  it("a move that came too late", async () => {
    await pressPhoto(1, 1, 4);
    await pressNamed(`Move ${RED}`);
    await command(rack.server, { kind: "arrange", unitId: rack.unitId, expectedVersion: 2, moves: [{ bottleId: rack.red[0], from: { unitId: rack.unitId, ...at(1, 1) }, to: at(1, 3) }] });
    await pressPhoto(1, 2, 4);
    await press("See what is saved");
    expect([alerts(), look("1/3")]).toEqual([[], "full"]);
    stays();
  });

  it("the suggested places", async () => {
    // Looking for places stops when the clock says that it takes long, so the clock only jumps with a press.
    vi.mocked(performance.now).mockImplementation(() => now);
    const later = () => { now += 1_000; };
    await pressPhoto(1, 3, 4);
    later();
    await press("Close");
    later();
    await press("Suggest places");
    await vi.waitFor(() => expect(sheet()!.textContent).toContain("Put 4 bottles there"));
    later();
    await press("Put 4 bottles there");
    expect([(await rack.saved()).length, sheet()]).toEqual([5, null]);
    stays();
  });
});

it("goes to the slots with somebody who goes on with the keyboard, but not for what is typed in the sheet", async () => {
  await pressPhoto(1, 3, 4);
  await key("r", sheet()!.querySelector('input[type="search"]')!);
  await key("Escape", sheet()!.querySelector("h2")!);
  await press("Close");
  expect(scroll.mock.calls).toEqual([]);
  await key("ArrowLeft");
  expect([document.activeElement, scroll.mock.calls]).toEqual([opening("1/2"), [["1/2"]]]);
  await pressPhoto(1, 1, 4);
  await pressNamed(`Move ${RED}`);
  await key("Tab");
  await press("Don’t move it");
  expect([document.activeElement, scroll.mock.calls]).toEqual([opening("1/1"), [["1/2"], ["1/1"]]]);
});

it.each([["stays with the photo", HALF, true], ["goes to the slots, without slots on the photo,", null, false]])("%s when other rows close the sheet", async (_, corners, stays) => {
  await pressPhoto(1, 3, 4);
  await change({ photo: { mediaId, description: null, corners }, rows: [plainRow, rack.rows[1], rack.rows[2]].map((row, index) => ({ ...row, from: { row: index + 1, shift: 0 } })) }, 2);
  focused.mockClear();
  await comeBack();
  expect(status()).toEqual(["The rows were changed meanwhile, so that slot was closed. Press it again."]);
  expect(focused.mock.calls).toEqual([["1/3", stays]]);
});

it("stays with the photo when the slot that was pressed there is gone", async () => {
  await pressPhoto(1, 3, 4);
  await press("Close");
  expect(document.activeElement).toBe(opening("1/3"));
  await change({ rows: [{ ...plainRow, missing: [3, 4] }, rack.rows[1], rack.rows[2]].map((row, index) => ({ ...row, from: { row: index + 1, shift: 0 } })) }, 2);
  await comeBack();
  expect([opening("1/3"), document.activeElement, scroll.mock.calls]).toEqual([null, opening("1/2"), []]);
});

it("lets go of the bottle that was looked for", async () => {
  await cleanup();
  await open(rack.red[0]);
  expect(lit()).toEqual(["1/1"]);
  await pressPhoto(1, 2, 4);
  await press("Close");
  expect([lit(), shown.textContent!.includes("That slot is lit.")]).toEqual([[], false]);
});

it("sends nothing else while nobody knows whether a move was saved", async () => {
  await pressPhoto(1, 1, 4);
  await pressNamed(`Move ${RED}`);
  rack.server.next = ["done but lost"];
  await pressPhoto(1, 2, 4);
  const [sent, said] = [rack.server.sent.length, alerts()];
  expect(said).toHaveLength(1);
  opening("1/1").focus();
  await pressPhoto(1, 3, 4);
  expect([rack.server.sent.length, alerts(), sheet()]).toEqual([sent, said, null]);
  // As with a press in the grid, the reason takes the focus.
  expect(document.activeElement?.textContent).toBe(said[0]);
  // Words in a bar without a height have no margin, which would move the photo.
  expect([shown.querySelector("#slots-title ~ div > [role='status'] ~ div") !== null, shown.querySelector("#slots-title ~ div > .mt-md")]).toEqual([true, null]);
});

it("does nothing for another press while the first move is being sent", async () => {
  await pressPhoto(1, 1, 4);
  await pressNamed(`Move ${RED}`);
  let arrive = () => {};
  rack.server.next = [new Promise((resolve) => { arrive = () => resolve("done but lost"); })];
  await pressPhoto(1, 2, 4);
  await pressPhoto(1, 3, 4);
  expect([status(), sheet()]).toEqual([["Saving…"], null]);
  await act(async () => arrive());
  await settle();
  // What is sent again, and said, is still that move.
  await press("Send again");
  expect(status()).toEqual([`${RED} is now in Row 1, column 2.`]);
  expect((await rack.saved()).map(([, slot]) => slot)).toEqual([at(1, 2)]);
});

it("shows no slots without the photo, asks for it again when the person says so, and shows another one", async () => {
  await change({ photo: { mediaId, description: "The door is open", corners: HALF } }, 2);
  await comeBack();
  const lose = () => act(async () => { shown.querySelector("img")!.dispatchEvent(new Event("error")); });
  // A screen reader hears each of these when it takes the place of the other.
  const words = () => shown.querySelector('[aria-live="polite"]')!.textContent;
  const LOST = "This photo can’t be shown right now. The door is open";
  expect([shown.querySelector("img")!.alt, words()]).toEqual(["The door is open", "These are the same slots. You can press them here too."]);
  await lose();
  expect([shown.querySelector("img"), shown.querySelector("[data-spot]"), words()]).toEqual([null, null, LOST]);
  const again = [...shown.querySelectorAll("button")].find((one) => one.textContent === "Try again")!;
  again.focus();
  await press("Try again");
  expect([shown.querySelectorAll("[data-spot]").length, words()]).toEqual([6, "These are the same slots. You can press them here too."]);
  // The button is gone, but the person is still there.
  const around = shown.querySelector("img")!.parentElement!.parentElement;
  expect(document.activeElement).toBe(around);
  await lose();
  expect([words(), document.activeElement]).toEqual([LOST, around]);
  mediaId = await rack.server.world.addPhoto(rack.server.cellar.accountId);
  await change({}, 3);
  await comeBack();
  expect(shown.querySelectorAll("[data-spot]").length).toBe(6);
});

it("does nothing for a press without a place, as a screen reader can send it", async () => {
  await pressPhoto(1, 1, 4, 0);
  expect(sheet()).toBeNull();
});

it("does nothing beside the slots, where one is missing, and while the slots can show something else than what is saved", async () => {
  await pressPhoto(1, 4, 4);
  await pressPhoto(1, 6, 4);
  expect(sheet()).toBeNull();
  await pressPhoto(1, 3, 4);
  rack.server.nextRead = ["lost"];
  await pressNamed(`Put 1 here: ${WHITE}`);
  await pressPhoto(1, 1, 4);
  expect(sheet()).toBeNull();
  await press("Try again");
  await pressPhoto(1, 1, 4);
  expect(sheet()).not.toBeNull();
});
