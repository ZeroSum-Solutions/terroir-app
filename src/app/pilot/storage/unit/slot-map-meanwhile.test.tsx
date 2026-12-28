import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_REFUSALS } from "@/domains/pilot/storage/port";
import { requestWorkspaceNavigation } from "@/lib/pilot/navigation-events";
import { cleanup, click, mount } from "@/test/render";
import { alerts, button, field, fill, plainRow, settle, submit } from "../storage-test-helpers";
import { at, comeBack, opening, press, pressNamed, pressSlot, quiet, RED, sheet, status, testRack } from "./slot-map-test-helpers";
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
const gone = () => Response.json({ code: "STORAGE_NOT_FOUND", message: "Gone" }, { status: 404 });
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
    await pressNamed(`Put 1 here: ${RED}`);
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
    await pressNamed(`Take out of the slot: ${RED}`);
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

describe("when another phone moves the bottles", () => {
  it.each([["to another slot", at(1, 3)], ["out of the rack", null]] as const)("stops moving a bottle that went %s, so it doesn't change places from there", async (_, to) => {
    await rack.put(rack.red[0], at(1, 1));
    await rack.put(rack.white[0], at(1, 2));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    await rack.put(rack.red[0], to, at(1, 1));
    await comeBack();
    expect(status()[0]).toMatch(to ? /so it isn’t being moved\. Press its slot to start again\.$/ : /has no slot here any more/);
    rack.server.sent = [];
    await pressSlot("1/2");
    expect([rack.server.sent, sheet()?.querySelector("h2")?.textContent]).toEqual([[], "Row 1, column 2"]);
  });

  it("doesn't start moving a bottle again when it comes back to its first slot", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await rack.put(rack.white[0], at(1, 2));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    await rack.put(rack.red[0], at(1, 3), at(1, 1));
    await comeBack();
    await rack.put(rack.red[0], at(1, 1), at(1, 3));
    await comeBack();
    expect(status()[0]).toContain("so it isn’t being moved");
    rack.server.sent = [];
    await pressSlot("1/2");
    expect([rack.server.sent, sheet()?.querySelector("h2")?.textContent]).toEqual([[], "Row 1, column 2"]);
  });

  it("gives the focus to the words when they take a focused Undo away", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    await pressSlot("1/2");
    await rack.put(rack.red[0], at(1, 3), at(1, 2));
    const read = held(null);
    rack.server.nextRead = [read.promise];
    await comeBack();
    await act(async () => button("Undo").focus());
    await read.arrive();
    expect(document.activeElement?.textContent).toMatch(/^That was saved, and the slots were changed again/);
  });

  it("doesn't offer Undo again when the bottle comes back after it was seen elsewhere", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    await pressSlot("1/2");
    expect(button("Undo").disabled).toBe(false);
    await rack.put(rack.red[0], at(1, 3), at(1, 2));
    await comeBack();
    await rack.put(rack.red[0], at(1, 2), at(1, 3));
    await comeBack();
    expect(status()[0]).toMatch(/^That was saved, and the slots were changed again/);
    expect(() => button("Undo")).toThrow();
  });

  it("doesn't say where a bottle is after sending again, until the slots were read", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    rack.server.next = ["done but lost"];
    await pressSlot("1/2");
    await rack.put(rack.red[0], at(1, 3), at(1, 2));
    rack.server.nextRead = ["lost"];
    await press("Send again");
    expect(status()).toEqual(["Your change was saved. But we couldn’t load the slots again. Check the connection."]);
  });
});

describe("when another phone was quicker with a bottle", () => {
  it("doesn't say that it is in a slot any more, and offers no Undo", async () => {
    await open();
    await pressSlot("1/2");
    await pressNamed(`Put 1 here: ${RED}`);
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
    await pressNamed(`Put 1 here: ${RED}`);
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
    expect(button("Put 1 here").disabled).toBe(true);
    const asked = field("Which slot");
    await fill({ "Which slot": "2" });
    // The person is still in it.
    expect(field("Which slot")).toBe(asked);
    await pressNamed(`Put 1 here: ${RED}`);
    expect((await rack.saved()).map(([, slot]) => slot)).toEqual(expect.arrayContaining([at(2, 1, 1), at(2, 1, 2)]));
  });

  it("keeps the question when the other slot is filled", async () => {
    await open();
    await pressSlot("2/1");
    const asked = field("Which slot");
    await act(async () => asked.focus());
    await rack.put(rack.white[0], at(2, 1, 2));
    await comeBack();
    expect([field("Which slot") === asked, field("Which slot").value]).toEqual([true, "1"]);
  });

  it.each([["goes to the reason", ""], ["stays in the search while something is typed", "red"]])("the focus %s when there turns out to be no bottle", async (_, typed) => {
    for (const [index, bottleId] of [...rack.red, ...rack.white].entries()) await rack.put(bottleId, index < 3 ? at(3, 1, null) : at(1, index - 2));
    await open();
    const answer = vi.mocked(fetch).getMockImplementation()!;
    const read = held(null);
    vi.mocked(fetch).mockImplementation((...asked) => (String(asked[0]).includes("view=loose") ? read.promise.then(() => answer(...asked)) : answer(...asked)));
    await pressSlot("1/4");
    const search = sheet()!.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => search.focus());
    if (typed) await fill({ "Search the bottles without a slot in Test kitchen": typed });
    await read.arrive();
    if (typed) expect(document.activeElement === search).toBe(true);
    else expect(document.activeElement?.textContent).toMatch(/^There is no bottle to put here\./);
  });

  it("puts one in the last free slot, although more were asked for before", async () => {
    await rack.put(rack.red[0], at(3, 1, null));
    await open();
    await pressSlot("3/1");
    await fill({ "How many": "2" });
    await rack.put(rack.red[1], at(3, 1, null));
    await comeBack();
    expect(() => field("How many")).toThrow();
    await pressNamed(`Put 1 here: ${RED}`);
    expect(await rack.saved()).toHaveLength(3);
  });

  it("says that there is no bottle left where the person asked again", async () => {
    await open();
    rack.server.nextRead = ["lost"];
    await pressSlot("1/1");
    for (const [index, bottleId] of [...rack.red, ...rack.white].entries()) await rack.put(bottleId, index < 3 ? at(3, 1, null) : at(2, index - 2));
    await act(async () => button("Try again").focus());
    await press("Try again");
    expect(document.activeElement?.textContent).toMatch(/^There is no bottle to put here\./);
  });

  it("keeps the focus in the sheet while the person waits for the second answer", async () => {
    await open();
    rack.server.nextRead = ["lost"];
    await pressSlot("1/1");
    const answer = vi.mocked(fetch).getMockImplementation()!;
    const read = held(null);
    vi.mocked(fetch).mockImplementation((...asked) => (String(asked[0]).includes("view=loose") ? read.promise.then(() => answer(...asked)) : answer(...asked)));
    await act(async () => button("Try again").focus());
    await press("Try again");
    expect(document.activeElement?.textContent).toBe("Looking…");
    await read.arrive();
    expect(document.activeElement?.textContent).toMatch(/^5 bottles of 2 wines/);
  });

  it("leaves the focus on a link that the person went on to before a change was refused", async () => {
    await open();
    await pressSlot("1/1");
    const sent = held(Response.json({ code: "STORAGE_BOTTLE_MOVED", message: "Moved" }, { status: 409 }));
    rack.server.next = [sent.promise];
    await pressNamed(`Put 1 here: ${RED}`);
    const link = sheet()!.querySelector<HTMLElement>("a[href]")!;
    await act(async () => link.focus());
    await sent.arrive();
    expect(sheet()!.querySelector('[role="alert"]')!.textContent).toBe(STORAGE_REFUSALS.STORAGE_BOTTLE_MOVED.message);
    expect(document.activeElement === link).toBe(true);
  });

});

describe("until the page has read what is saved", () => {
  it("says that a change is saved, and that the slots are on their way", async () => {
    await open();
    await pressSlot("1/3");
    const read = held(null);
    rack.server.nextRead = [read.promise];
    await pressNamed(`Put 1 here: ${RED}`);
    const bar = () => document.querySelector("#slots-title ~ div [role='status']")!.textContent;
    expect(bar()).toBe(`${RED} is now in Row 1, column 3.Loading the slots…Undo`);
    await read.arrive();
    expect(bar()).toBe(`${RED} is now in Row 1, column 3.Undo`);
  });

  it("says beside the slots that a change is saved although they can't be loaded, and asks again there", async () => {
    await open();
    await pressSlot("1/3");
    rack.server.nextRead = ["lost"];
    await pressNamed(`Put 1 here: ${RED}`);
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

  it("keeps an unclear change when the person looks at what is saved, because it can still arrive", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    rack.server.sent = [];
    rack.server.next = ["lost"];
    await pressSlot("1/2");
    await press("See what is saved");
    await pressSlot("1/3");
    expect([sheet(), rack.server.sent.length, alerts()[0]]).toEqual([null, 1, expect.stringContaining("we don’t know if this was saved")]);
    await press("Send again");
    expect(new Set(rack.server.sent.map(({ operationKey }) => operationKey)).size).toBe(1);
    expect([await rack.saved(), alerts()]).toEqual([[[rack.red[0], at(1, 2)]], []]);
  });

  it("says it when what is saved can't be loaded beside an unclear change, and takes a press on a slot to the words", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    rack.server.next = ["lost"];
    await pressSlot("1/2");
    await act(async () => opening("1/3").focus());
    await pressSlot("1/3");
    expect([document.activeElement?.getAttribute("role"), document.activeElement?.textContent]).toEqual(["alert", expect.stringContaining("we don’t know if this was saved")]);
    rack.server.nextRead = ["lost"];
    await press("See what is saved");
    expect(status()).toEqual(["We couldn’t load the slots again. Check the connection."]);
    await pressSlot("1/3");
    expect([document.activeElement?.getAttribute("role"), document.activeElement?.textContent]).toEqual(["alert", expect.stringContaining("we don’t know if this was saved")]);
    await press("Try again");
    expect([status(), alerts()[0]]).toEqual([[], expect.stringContaining("we don’t know if this was saved")]);
  });

  it("holds the page and keeps the answer, also when the rack was deleted meanwhile", async () => {
    await rack.put(rack.red[0], at(1, 1));
    const shown = await mount(<><UnitDetail /><a href="#collection">Collection</a></>);
    await settle();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    const sent = held(Response.json({}, { status: 503 }));
    rack.server.next = [sent.promise];
    await pressSlot("1/2");
    rack.server.nextRead = [gone()];
    await comeBack();
    expect([opening("1/2"), status()]).toEqual([null, ["Saving…"]]);
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    await sent.arrive();
    expect(alerts()[0]).toContain("we don’t know if this was saved");
    await press("Send again");
    expect(shown.textContent).toContain(`Your last change was saved. ${STORAGE_REFUSALS.STORAGE_NOT_FOUND.message}`);
  });

  it("says that a change was saved when the rack went before the answer came", async () => {
    await rack.put(rack.red[0], at(1, 1));
    const shown = await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    const sent = held(null);
    rack.server.next = [sent.promise];
    await pressSlot("1/2");
    rack.server.nextRead = [gone(), gone()];
    await comeBack();
    await sent.arrive();
    expect(shown.textContent).toContain(`Your last change was saved. ${STORAGE_REFUSALS.STORAGE_NOT_FOUND.message}`);
    expect((document.activeElement as HTMLElement).dataset.why).toBeDefined();
  });

  it("says that a change was saved when the rack went between the answer and the next read", async () => {
    await rack.put(rack.red[0], at(1, 1));
    const shown = await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    rack.server.nextRead = [gone()];
    await pressSlot("1/2");
    expect(shown.textContent).toContain(`Your last change was saved. ${STORAGE_REFUSALS.STORAGE_NOT_FOUND.message}`);
  });

  it("can still send an unclear change again when the rack is gone and the next read never comes", async () => {
    await rack.put(rack.red[0], at(1, 1));
    const shown = await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    rack.server.next = ["lost"];
    await pressSlot("1/2");
    rack.server.nextRead = [gone()];
    await comeBack();
    rack.server.nextRead = ["lost"];
    await comeBack();
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(false); });
    await press("Send again");
    expect(shown.textContent).toContain("Your last change was saved.");
    expect(await rack.saved()).toEqual([[rack.red[0], at(1, 2)]]);
  });

  it("gives the focus to the words of a missing rack when the answer came behind the check", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    const sent = held(Response.json({}, { status: 503 }));
    rack.server.next = [sent.promise];
    await pressSlot("1/2");
    rack.server.nextRead = [gone()];
    await comeBack();
    noAccountCheck();
    await comeBack();
    // What is hidden takes no focus in a browser.
    const focus = HTMLElement.prototype.focus;
    const seen = vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, how) { if (!this.closest("[hidden]")) focus.call(this, how); });
    await sent.arrive();
    expect(document.activeElement).toBe(document.body);
    rack.server.workspaces = null;
    rack.server.nextRead = [gone()];
    await comeBack();
    expect((document.activeElement as HTMLElement).dataset.why).toBeDefined();
    seen.mockRestore();
  });

  it("holds the page while an answer is unclear, and says why, but not where it can't be sent again", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    rack.server.next = ["lost"];
    await pressSlot("1/2");
    await act(async () => { expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(false); });
    expect(alerts()[1]).toBe("We don’t know yet if your last change was saved. Press Send again before you leave.");
    rack.server.nextRead = [Response.json({ code: "SETUP_ACTOR_DISABLED", message: "Not now" }, { status: 403 })];
    await comeBack();
    expect(requestWorkspaceNavigation("/pilot/discovery")).toBe(true);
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
    await pressNamed(`Put 1 here: ${RED}`);
    expect(sheet()!.textContent).toContain("Saving…");
    await act(async () => { sheet()!.close(); });
    await settle();
    expect(sheet()!.open).toBe(true);
    await sent.arrive();
    expect(alerts()[0]).toContain("we don’t know if this was saved");
    await press("Send again");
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
    await click(button("Try again"));
    await settle();
    expect(sheet()!.open).toBe(true);
    expect(field("Search the bottles without a slot in Test kitchen").value).toBe("red");
    expect(document.activeElement).toBe(sheet()!.querySelector("h2"));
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
    await click(document.querySelector(`button[aria-label="Take out of the slot: ${RED}"]`)!);
    noAccountCheck();
    await comeBack();
    await sent.arrive();
    // What is hidden takes no focus in a browser.
    await act(async () => (document.activeElement as HTMLElement).blur());
    rack.server.workspaces = null;
    await comeBack();
    expect(document.activeElement).toBe(opening("1/2"));
  });

  it("starts the sheet on its title again, so a second Enter on Try again takes nothing out", async () => {
    await rack.put(rack.red[0], at(1, 2));
    await open();
    await pressSlot("1/2");
    document.querySelector<HTMLElement>(`button[aria-label="Take out of the slot: ${RED}"]`)!.focus();
    await comeBack();
    expect(document.activeElement).toBe(sheet()!.querySelector("h2"));
  });

  it("lets nothing be done in the sheet until the slot was read again, and says there when it can't be", async () => {
    await rack.put(rack.red[0], at(1, 2));
    await open();
    await pressSlot("1/2");
    const read = held(Response.json({}, { status: 503 }));
    rack.server.nextRead = [read.promise];
    await comeBack();
    const off = () => sheet()!.querySelector("fieldset")!.disabled;
    expect([off(), sheet()!.textContent]).toEqual([true, expect.stringContaining("Loading what is saved…")]);
    await read.arrive();
    expect([off(), sheet()!.querySelector('[role="alert"]')!.textContent]).toEqual([true, "We couldn’t load this slot again. Check the connection."]);
    const again = [...sheet()!.querySelectorAll("button")].find((one) => one.textContent === "Try again")!;
    await click(again);
    await settle();
    expect([off(), sheet()!.querySelector('[role="alert"]'), document.activeElement]).toEqual([false, null, sheet()!.querySelector("h2")]);
  });

  it("puts no bottle in from a list that is from before the check, also when that can't be read again", async () => {
    await open();
    await pressSlot("1/2");
    const server = rack.server;
    const answer = vi.mocked(fetch).getMockImplementation()!;
    let fail = true;
    vi.mocked(fetch).mockImplementation((...asked) => (fail && String(asked[0]).includes("view=loose") ? Promise.resolve(Response.json({}, { status: 503 })) : answer(...asked)));
    const put = () => document.querySelector<HTMLButtonElement>(`button[aria-label="Put 1 here: ${RED}"]`)!;
    expect(put().disabled).toBe(false);
    await comeBack();
    expect(put().disabled).toBe(true);
    // Why it is off stands above the list.
    expect(sheet()!.querySelector('[role="alert"]')!.compareDocumentPosition(put()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fail = false;
    await click([...sheet()!.querySelectorAll("button")].find((one) => one.textContent === "Try again")!);
    await settle();
    expect(put().disabled).toBe(false);
    expect(server.sent).toEqual([]);
  });

  it("doesn't say that there is no bottle from a list that is from before the check", async () => {
    for (const [index, bottleId] of [...rack.red, ...rack.white].entries()) await rack.put(bottleId, index < 3 ? at(3, 1, null) : at(1, index - 2));
    await open();
    await pressSlot("1/4");
    const none = "There is no bottle to put here.";
    expect(sheet()!.textContent).toContain(none);
    const answer = vi.mocked(fetch).getMockImplementation()!;
    const read = held(Response.json({}, { status: 503 }));
    vi.mocked(fetch).mockImplementation((...asked) => (String(asked[0]).includes("view=loose") ? read.promise as Promise<Response> : answer(...asked)));
    await comeBack();
    expect(sheet()!.textContent).toContain("Loading what is saved…");
    expect(sheet()!.textContent).not.toContain(none);
    await read.arrive();
    expect(sheet()!.textContent).not.toMatch(/There is no bottle|matches that/);
    expect([sheet()!.querySelectorAll("input, select").length, sheet()!.querySelectorAll('[role="alert"]').length]).toEqual([0, 1]);
  });

  it("takes the focus to a refusal that came behind the check once the page is shown", async () => {
    await rack.put(rack.red[0], at(1, 1));
    await open();
    await pressSlot("1/1");
    await pressNamed(`Move ${RED}`);
    const sent = held(Response.json({ code: "STORAGE_BOTTLE_MOVED", message: "Moved" }, { status: 409 }));
    rack.server.next = [sent.promise];
    await pressSlot("1/2");
    noAccountCheck();
    await comeBack();
    await sent.arrive();
    expect((document.activeElement as HTMLElement).dataset.why).toBeUndefined();
    rack.server.workspaces = null;
    await comeBack();
    expect(document.activeElement?.textContent).toBe(STORAGE_REFUSALS.STORAGE_BOTTLE_MOVED.message);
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
    await click(document.querySelector(`button[aria-label="Put 1 here: ${RED}"]`)!);
    await settle();
    expect(document.body.textContent).toContain("You’re signed out");
  });
});
