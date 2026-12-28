import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_REFUSALS } from "@/domains/pilot/storage/port";
import { cleanup, click, mount } from "@/test/render";
import { alerts, button, field, fill, plainRow, settle, submit } from "../storage-test-helpers";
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
const CHANGED_AFTER = "That was saved, and the slots were changed again after it. This is how they are now.";
const CHANGED = "The rows were changed meanwhile, so that slot was closed. Press it again.";

describe("when another phone changes the rows", () => {
  it.each([["the row", () => rack.rows.slice(0, 2).map((row, index) => ({ ...row, from: index + 1 })), "3/1"], ["the opening", () => rack.rows.map((row, index) => ({ ...row, columns: index === 0 ? 3 : row.columns, from: index + 1 })), "1/4"]])("closes a sheet when %s is gone", async (_, rows, gone) => {
    await open();
    await pressSlot(gone);
    await rack.change(rows());
    await comeBack();
    expect([sheet(), status(), opening(gone)]).toEqual([null, [CHANGED], null]);
    expect((document.activeElement as HTMLElement).dataset.opening).toMatch(/^\d\/\d$/);
    await pressSlot("1/2");
    await pressNamed(`Put one here: ${RED}`);
    expect((await rack.saved()).map(([, slot]) => slot)).toEqual([at(1, 2)]);
  });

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

describe("when another phone moves the bottle", () => {
  it("lights it where it is now, and ends the move when it has no slot any more", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    await rack.put(rack.red[0], at(1, 4), at(1, 1));
    await comeBack();
    expect(["1/1", "1/4"].map((one) => opening(one).dataset.lit)).toEqual([undefined, "true"]);
    await rack.put(rack.red[0], null, at(1, 4));
    await comeBack();
    expect(status()).toEqual([`${RED} has no slot here any more, so there is nothing to move.`]);
    await pressSlot("1/1");
    expect(sheet()!.textContent).toContain("Put a bottle here");
  });

  it("doesn't say that it is in a slot any more, and offers no Undo", async () => {
    await open();
    await pressSlot("1/2");
    await pressNamed(`Put one here: ${RED}`);
    const [[bottleId]] = await rack.saved();
    await rack.put(bottleId, at(1, 4), at(1, 2));
    await comeBack();
    expect(status()).toEqual([CHANGED_AFTER]);
    expect(() => button("Undo")).toThrow();
  });

  it("says so too when the answer was lost, and the bottle was taken out before it was sent again", async () => {
    await open();
    await pressSlot("1/1");
    rack.server.next = ["done but lost"];
    await pressNamed(`Put one here: ${RED}`);
    const [[bottleId]] = await rack.saved();
    await rack.put(bottleId, null, at(1, 1));
    await press("Send again");
    expect([await rack.saved(), status()]).toEqual([[], [CHANGED_AFTER]]);
    expect(() => button("Undo")).toThrow();
  });

  it("puts nothing in another slot than the one that was chosen", async () => {
    await open();
    await pressSlot("2/1");
    await fill({ "Which slot": "1" });
    await rack.put(rack.white[0], at(2, 1, 1));
    await comeBack();
    expect([field("Which slot").value, status()]).toEqual(["", expect.arrayContaining(["The slot you chose has a bottle in it now. Choose another one."])]);
    expect(button("Put one here").disabled).toBe(true);
    await fill({ "Which slot": "2" });
    await pressNamed(`Put one here: ${RED}`);
    expect((await rack.saved()).map(([, slot]) => slot)).toEqual(expect.arrayContaining([at(2, 1, 1), at(2, 1, 2)]));
  });

  it("puts one in the last free slot, although more were asked for before", async () => {
    await rack.put(rack.red[0], at(3, 1, null));
    await open();
    await pressSlot("3/1");
    await fill({ "How many": "2" });
    await rack.put(rack.red[1], at(3, 1, null));
    await comeBack();
    expect(() => field("How many")).toThrow();
    await pressNamed(`Put one here: ${RED}`);
    expect(await rack.saved()).toHaveLength(3);
  });

  it("says that there is no bottle left where the person asked again", async () => {
    await open();
    rack.server.nextRead = ["lost"];
    await pressSlot("1/1");
    for (const [index, bottleId] of [...rack.red, ...rack.white].entries()) await rack.put(bottleId, index < 3 ? at(3, 1, null) : at(2, index - 2));
    await act(async () => button("Try again").focus());
    await press("Try again");
    expect(document.activeElement?.textContent).toContain("There is no bottle to put here.");
  });

  it("starts a new request for the same press, so it never says what isn't so", async () => {
    await open();
    await pressSlot("3/1");
    rack.server.next = ["done but lost"];
    await pressNamed(`Put one here: ${RED}`);
    await press("See what is saved");
    const [[bottleId]] = await rack.saved();
    await rack.put(bottleId, null, at(3, 1, null));
    await comeBack();
    await pressSlot("3/1");
    await pressNamed(`Put one here: ${RED}`);
    expect(await rack.saved()).toHaveLength(1);
    expect(opening("3/1").dataset.look).toBe("part");
  });
});

describe("until the page has read what is saved", () => {
  it("can't be used after See what is saved, and says why", async () => {
    await open();
    await pressSlot("3/1");
    rack.server.next = ["done but lost"];
    await pressNamed(`Put one here: ${RED}`);
    const read = held(null);
    rack.server.nextRead = [read.promise];
    await press("See what is saved");
    expect(status()).toEqual(["Loading what is saved…"]);
    await pressSlot("3/1");
    expect(sheet()).toBeNull();
    for (const one of ["Change", "Delete"]) expect(button(one).getAttribute("aria-disabled")).toBe("true");
    await read.arrive();
    expect(opening("3/1").dataset.look).toBe("part");
    await pressSlot("3/1");
    expect(sheet()).not.toBeNull();
  });

  it("says that a change is saved, and that the slots are on their way", async () => {
    await open();
    await pressSlot("1/3");
    const read = held(null);
    rack.server.nextRead = [read.promise];
    await pressNamed(`Put one here: ${RED}`);
    const bar = () => document.querySelector("#slots-title ~ div [role='status']")!.textContent;
    expect(bar()).toBe(`${RED} is now in Row 1, column 3.Loading the slots…Undo`);
    await read.arrive();
    expect(bar()).toBe(`${RED} is now in Row 1, column 3.Undo`);
  });

  it("says beside the slots that a change is saved although they can't be loaded, and asks again there", async () => {
    await open();
    await pressSlot("1/3");
    rack.server.nextRead = ["lost"];
    await pressNamed(`Put one here: ${RED}`);
    expect(status()).toEqual([`${RED} is now in Row 1, column 3. But we couldn’t load the slots again. Check the connection.`]);
    expect(alerts()).toEqual([]);
    await pressSlot("1/1");
    expect(sheet()).toBeNull();
    await act(async () => button("Try again").focus());
    await press("Try again");
    expect(document.activeElement).toBe(opening("1/3"));
    expect(status()).toEqual([`${RED} is now in Row 1, column 3.`]);
    await pressSlot("1/1");
    expect(sheet()).not.toBeNull();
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

  it("opens the sheet again when the browser closes it, so the answer is seen", async () => {
    await open();
    await pressSlot("1/1");
    const sent = held("lost" as const);
    rack.server.next = [sent.promise];
    await pressNamed(`Put one here: ${RED}`);
    expect(sheet()!.textContent).toContain("Saving…");
    await act(async () => { sheet()!.close(); });
    await settle();
    expect(sheet()!.open).toBe(true);
    await sent.arrive();
    expect(alerts()[0]).toContain("we don’t know if this was saved");
    await press("See what is saved");
    await pressSlot("1/1");
    await act(async () => { sheet()!.close(); });
    await settle();
    expect(sheet()).toBeNull();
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
  it("puts an open sheet aside, so Try again can be pressed, and brings it back with what was typed", async () => {
    await open();
    await pressSlot("1/1");
    await fill({ "Search the bottles without a slot in Test kitchen": "red" });
    await act(async () => field("Search the bottles without a slot in Test kitchen").focus());
    noAccountCheck();
    await comeBack();
    expect(sheet()!.open).toBe(false);
    rack.server.workspaces = null;
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    await click(button("Try again"));
    await settle();
    // A long list stays where it was.
    expect(focus.mock.calls.every(([options]) => options?.preventScroll)).toBe(true);
    focus.mockRestore();
    expect(sheet()!.open).toBe(true);
    expect(field("Search the bottles without a slot in Test kitchen").value).toBe("red");
    expect(document.activeElement).toBe(field("Search the bottles without a slot in Test kitchen"));
  });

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

  it("asks who is here when the bottles for a slot say that nobody is", async () => {
    await open();
    rack.server.signedIn = null;
    await pressSlot("1/1");
    expect(document.body.textContent).toContain("You’re signed out");
  });

  it("asks who is here when the session has ended, with or without a code in the answer", async () => {
    await open();
    await pressSlot("1/1");
    rack.server.next = [Response.json({ message: "Sign in again to continue." }, { status: 401 })];
    rack.server.signedIn = null;
    await click(document.querySelector(`button[aria-label="Put one here: ${RED}"]`)!);
    await settle();
    expect(document.body.textContent).toContain("You’re signed out");
  });
});
