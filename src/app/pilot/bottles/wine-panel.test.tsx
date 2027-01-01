import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BOTTLES_PAGE_LIMIT } from "@/domains/pilot/bottles/port";
import { mount } from "@/test/render";

import type { WinePanelProps } from "../shell/wine-panels";
import { announceLinkChange } from "../wines/use-link-changes";
import { actorOf, alerts, ana, bo, button, CELLAR, comeBack, fails, isKept, later, leave, press, pretendBottles, RACK, settle, status, text, TINTO, uuid } from "./bottles-test-helpers";
import { WinePanel } from "./wine-panel";

const [WINE, Y2016, Y2019] = [uuid(30), uuid(31), uuid(32)];
const OF_2016 = { ...TINTO, page: { wineId: WINE, editionId: Y2016 } };
const OF_2019 = { ...TINTO, wine: { ...TINTO.wine, vintageYear: 2019 }, page: { wineId: WINE, editionId: Y2019 } };
const MORE = "Show more bottles", FAILED = "We couldn’t load your bottles of this wine. Check the connection, then try again.";
let server: ReturnType<typeof pretendBottles>;

beforeEach(() => { server = pretendBottles(); });
afterEach(leave);

const wine: WinePanelProps = { wineId: WINE, editionId: null, accountId: ana };
const open = async (props: Partial<WinePanelProps> = {}) => { await mount(<WinePanel {...wine} {...props} />); await settle(); };
const rows = () => [...document.querySelectorAll<HTMLElement>("ul > li")];
const seen = () => rows().map((row) => row.textContent);

describe("the reader's own bottles on a wine page", () => {
  it("shows each one with its state, its place and the way to its history, open ones first", async () => {
    const [sealed, opened] = server.bottles.add(actorOf(ana), { ...OF_2016, count: 2 });
    const [young] = server.bottles.add(actorOf(ana), OF_2019);
    server.bottles.move(sealed, CELLAR);
    server.bottles.put(sealed, RACK);
    await server.run(ana, { kind: "open", bottleId: opened, expectedVersion: 0, preservation: "none" });
    await open();
    expect(document.querySelector("section")?.getAttribute("aria-labelledby")).toBe(document.querySelector("h2")?.id);
    expect(text()).toContain("Your bottlesOnly you can see this.1 open, 2 sealed");
    const words = { [opened]: "2016. Open, 750 of 750 ml left Home", [sealed]: "2016. Sealed, 750 ml Home, Basement: Hall rack, Row 2, column 4", [young]: "2019. Sealed, 750 ml Home" };
    const order = [opened, ...[sealed, young].sort()];
    expect(seen()).toEqual(order.map((id) => words[id]));
    expect(rows().map((row) => row.querySelector("a")?.getAttribute("href"))).toEqual(order.map((id) => `/pilot/bottles?id=${id}`));
    expect([server.reads, button(MORE)]).toEqual([[`/api/pilot/bottles?view=wine&wineId=${WINE}`], undefined]);
  });

  it("tells two bottles apart by the end of their ids, when nothing else does", async () => {
    const twins = server.bottles.add(actorOf(ana), { ...OF_2016, count: 2 }).sort();
    server.bottles.add(actorOf(ana), OF_2019);
    await open();
    expect(seen().sort()).toEqual([...twins.map((id) => `2016. Sealed, 750 ml Home. Bottle ID …${id.slice(-8)}`), "2019. Sealed, 750 ml Home"].sort());
  });

  it("shows only the chosen vintage, and starts over for another one", async () => {
    server.bottles.add(actorOf(ana), OF_2016);
    server.bottles.add(actorOf(ana), { ...OF_2019, count: 2 });
    function Page() {
      const [editionId, setEditionId] = useState(Y2016);
      return <><button type="button" onClick={() => setEditionId(Y2019)}>2019</button><WinePanel {...wine} editionId={editionId} /></>;
    }
    await mount(<Page />);
    await settle();
    expect(seen()).toEqual(["Sealed, 750 ml Home"]);
    const read = later();
    server.next = [read.wait];
    await press("2019");
    expect(text()).toBe("2019");
    await read.go();
    expect(seen()).toHaveLength(2);
  });

  it("takes no room for a visitor, and asks the server nothing", async () => {
    server.signedIn = null;
    await open({ accountId: null });
    expect([text(), server.reads]).toEqual(["", []]);
  });

  it("takes no room while it loads and for somebody who has none, also when others have some", async () => {
    server.bottles.add(actorOf(bo), OF_2016);
    server.bottles.add(actorOf(ana), TINTO);
    await mount(<WinePanel {...wine} />);
    expect(text()).toBe("");
    await settle();
    expect([text(), server.reads.length]).toEqual(["", 1]);
  });

  it.each([["not_ready", 503], ["SETUP_AUTH_REQUIRED", 401], ["SETUP_ACTOR_DISABLED", 403]])("leaves %s to the page itself", async (code, state) => {
    server.bottles.add(actorOf(ana), OF_2016);
    server.next = [0, 1, 2].map(() => fails(code, state));
    await open();
    expect(text()).toBe("");
  });

  it("is read again on a return to the tab, and never shows what was read for somebody else", async () => {
    const [bottle] = server.bottles.add(actorOf(ana), OF_2016);
    await open();
    server.bottles.move(bottle, CELLAR);
    await comeBack();
    expect(seen()).toEqual(["2016. Sealed, 750 ml Home, Basement"]);
    server.signedIn = bo;
    await comeBack();
    expect(text()).toBe("");
    // The server is asked once more when it names somebody else, and not for ever.
    expect(server.reads).toHaveLength(4);
  });

  it("is read again when a wine is linked on the same page, or the link taken back", async () => {
    await open();
    expect(text()).toBe("");
    const [bottle] = server.bottles.add(actorOf(ana), OF_2016);
    await act(async () => announceLinkChange());
    await settle();
    expect([seen(), server.reads.length]).toEqual([["2016. Sealed, 750 ml Home"], 2]);
    server.bottles.retire(bottle);
    await act(async () => announceLinkChange());
    await settle();
    expect([text(), server.reads.length]).toEqual(["", 3]);
  });

  it("asks before a row leads away from something typed elsewhere on the page", async () => {
    server.bottles.add(actorOf(ana), OF_2016);
    await open();
    const guard = (event: Event) => event.preventDefault();
    window.addEventListener("terroir:workspace-navigation", guard);
    expect(await isKept(rows()[0].querySelector("a")!)).toBe(true);
    window.removeEventListener("terroir:workspace-navigation", guard);
    expect(await isKept(rows()[0].querySelector("a")!)).toBe(false);
  });
});

describe("bottles that can't be loaded", () => {
  it("are told, because silence would mean none, and come with another try", async () => {
    server.bottles.add(actorOf(ana), OF_2016);
    server.next = ["lost"];
    await open();
    expect(alerts()).toEqual([FAILED]);
    const read = later();
    server.next = [read.wait];
    await press("Try again");
    expect([status(), alerts(), document.activeElement]).toEqual(["Loading your bottles…", [], document.querySelector("h2")]);
    await read.go();
    expect([seen().length, status(), document.activeElement]).toEqual([1, "", document.querySelector("h2")]);
  });

  it.each([["wine", null], ["vintage", Y2016]])("and turn out to be none of the %s: whoever asked hears that", async (word, editionId) => {
    server.next = ["lost"];
    await open({ editionId });
    await press("Try again");
    expect([status(), alerts(), document.activeElement]).toEqual([`None of your bottles is linked to this ${word}.`, [], document.querySelector("h2")]);
  });

  it("are never said to be none while that isn't known", async () => {
    await open();
    server.next = ["lost"];
    await comeBack();
    expect([status(), alerts()]).toEqual(["", [FAILED]]);
    const read = later();
    server.next = [read.wait.then(() => { throw new TypeError("Failed to fetch"); })];
    await press("Try again");
    expect([status(), alerts()]).toEqual(["Loading your bottles…", []]);
    await read.go();
    expect([status(), alerts()]).toEqual(["", [FAILED]]);
    server.bottles.add(actorOf(ana), OF_2016);
    await press("Try again");
    expect([seen().length, status(), alerts()]).toEqual([1, "", []]);
  });

  it("are not called more bottles when none are here", async () => {
    server.next = [fails("BOTTLES_REQUEST_INVALID", 400)];
    await open();
    expect(alerts()).toEqual([FAILED]);
  });

  it("are read again when the connection returns", async () => {
    server.bottles.add(actorOf(ana), OF_2016);
    server.next = ["lost"];
    await open();
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect([seen().length, alerts(), server.reads.length]).toEqual([1, [], 2]);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect(server.reads).toHaveLength(2);
  });

  it("leave the focus here when a return to the tab takes the button away", async () => {
    server.next = ["lost"];
    await open();
    button("Try again")!.focus();
    const read = later();
    server.next = [read.wait];
    await comeBack();
    expect([status(), document.activeElement]).toEqual(["Loading your bottles…", document.querySelector("section")]);
    await read.go();
    expect([status(), document.activeElement]).toEqual(["None of your bottles is linked to this wine.", document.querySelector("section")]);
  });

  it("leave those that were there on a return to the tab", async () => {
    server.bottles.add(actorOf(ana), OF_2016);
    await open();
    server.next = ["lost"];
    await comeBack();
    expect([seen().length, alerts()]).toEqual([1, [FAILED]]);
    await press("Try again");
    expect([seen().length, alerts()]).toEqual([1, []]);
  });
});

describe("many bottles", () => {
  it("are three at first, and the rest when asked, from the first new row on", async () => {
    server.bottles.add(actorOf(ana), { ...OF_2016, count: 5 });
    await open();
    expect([seen().length, text().includes("5 sealed")]).toEqual([3, true]);
    await press(MORE);
    expect([seen().length, document.activeElement, button(MORE), server.reads.length]).toEqual([5, rows()[3], undefined, 1]);
    expect(rows()[3].getAttribute("tabindex")).toBe("-1");
  });

  it("are read further when asked, and one that changed is there once", async () => {
    const ids = server.bottles.add(actorOf(ana), { ...OF_2016, count: BOTTLES_PAGE_LIMIT + 5 }).sort();
    await open();
    await press(MORE);
    expect(seen()).toHaveLength(BOTTLES_PAGE_LIMIT);
    // All of them, not only those on screen.
    expect(text()).toContain(`${BOTTLES_PAGE_LIMIT + 5} sealed`);
    const before = rows();
    // Opened, poured out and finished on another device, so it moves from the first page to the last.
    await server.run(ana, { kind: "open", bottleId: ids[0], expectedVersion: 0, preservation: "none" });
    await server.run(ana, { kind: "pour", bottleId: ids[0], expectedVersion: 1, remainingMl: 750, amountMl: 750 });
    await server.run(ana, { kind: "close", bottleId: ids[0], expectedVersion: 2 });
    await press(MORE);
    expect(seen()).toHaveLength(BOTTLES_PAGE_LIMIT + 5);
    expect(seen().filter((words) => words?.includes("Finished"))).toHaveLength(1);
    expect(text()).toContain("104 sealed, 1 finished");
    expect([document.activeElement, button(MORE)]).toEqual([rows().find((row) => !before.includes(row)), undefined]);
  });

  it("keep the button and its focus while a return to the tab reads them again", async () => {
    server.bottles.add(actorOf(ana), { ...OF_2016, count: BOTTLES_PAGE_LIMIT + 1 });
    await open();
    await press(MORE);
    button(MORE)!.focus();
    const read = later();
    server.next = [read.wait];
    await comeBack();
    expect([document.activeElement, button(MORE)?.disabled, button(MORE)?.getAttribute("aria-disabled")]).toEqual([button(MORE), false, "true"]);
    await press(MORE);
    expect(server.reads).toHaveLength(2);
    await read.go();
    expect([document.activeElement, button(MORE)?.getAttribute("aria-disabled")]).toEqual([button(MORE), null]);
  });

  it("leave somebody alone who is elsewhere when the connection returns", async () => {
    server.bottles.add(actorOf(ana), { ...OF_2016, count: BOTTLES_PAGE_LIMIT + 1 });
    await mount(<><input aria-label="A note" /><WinePanel {...wine} /></>);
    await settle();
    await press(MORE);
    server.next = ["lost"];
    await press(MORE);
    const note = document.querySelector("input")!;
    note.focus();
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect([seen().length, document.activeElement]).toEqual([BOTTLES_PAGE_LIMIT + 1, note]);
  });

  it("can be read from the start when there is no going on", async () => {
    server.bottles.add(actorOf(ana), { ...OF_2016, count: BOTTLES_PAGE_LIMIT + 1 });
    await open();
    await press(MORE);
    server.next = [fails("BOTTLES_REQUEST_INVALID", 400)];
    await press(MORE);
    expect([seen().length, alerts(), button(MORE)]).toEqual([BOTTLES_PAGE_LIMIT, ["We couldn’t load more of your bottles. Try again to load them from the start."], undefined]);
    await press("Try again");
    expect([seen().length, alerts(), button(MORE) !== undefined, server.reads.at(-1)]).toEqual([BOTTLES_PAGE_LIMIT, [], true, `/api/pilot/bottles?view=wine&wineId=${WINE}`]);
  });

  it("stay when the next ones don't come", async () => {
    server.bottles.add(actorOf(ana), { ...OF_2016, count: BOTTLES_PAGE_LIMIT + 1 });
    await open();
    await press(MORE);
    server.next = ["lost"];
    await press(MORE);
    expect([seen().length, button(MORE), document.activeElement]).toEqual([BOTTLES_PAGE_LIMIT, undefined, button("Try again")]);
    server.next = ["lost"];
    await press("Try again");
    expect(document.activeElement).toBe(button("Try again"));
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect([seen().length, document.activeElement]).toEqual([BOTTLES_PAGE_LIMIT + 1, rows()[BOTTLES_PAGE_LIMIT]]);
  });
});
