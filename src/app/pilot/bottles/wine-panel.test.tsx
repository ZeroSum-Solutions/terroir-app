import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BOTTLES_PAGE_LIMIT } from "@/domains/pilot/bottles/port";
import { announcePilotSessionChange, requestPilotVisibilityCheck } from "@/lib/pilot/navigation-events";
import { mount } from "@/test/render";

import type { WinePanelProps } from "../shell/wine-panels";
import { actorOf, alerts, ana, bo, button, CELLAR, comeBack, fails, isKept, later, leave, press, pretendBottles, RACK, settle, status, text, TINTO, uuid } from "./bottles-test-helpers";
import { WinePanel } from "./wine-panel";

const [WINE, Y2016, Y2019] = [uuid(30), uuid(31), uuid(32)];
const OF_2016 = { ...TINTO, page: { wineId: WINE, editionId: Y2016 } };
const OF_2019 = { ...TINTO, wine: { ...TINTO.wine, vintageYear: 2019 }, page: { wineId: WINE, editionId: Y2019 } };
let server: ReturnType<typeof pretendBottles>;

beforeEach(() => { server = pretendBottles(); });
afterEach(leave);

const wine: WinePanelProps = { wineId: WINE, editionId: null, accountId: ana };
const open = async (props: Partial<WinePanelProps> = {}) => { await mount(<WinePanel {...wine} {...props} />); await settle(); };
const rows = () => [...document.querySelectorAll<HTMLElement>("ul > li")];
const seen = () => rows().filter((row) => row.closest("[hidden]") === null).map((row) => row.textContent);

describe("the reader's own bottles on a wine page", () => {
  it("shows each one with its state, its place and the way to its history, open ones first", async () => {
    const [sealed, opened] = server.bottles.add(actorOf(ana), { ...OF_2016, count: 2 });
    const [young] = server.bottles.add(actorOf(ana), OF_2019);
    server.bottles.move(sealed, CELLAR);
    server.bottles.put(sealed, RACK);
    await server.run(ana, { kind: "open", bottleId: opened, expectedVersion: 0, preservation: "none" });
    await open();
    expect(document.querySelector("section")?.getAttribute("aria-labelledby")).toBe(document.querySelector("h2")?.id);
    expect(text()).toContain("Your bottlesOnly you can see this.2 sealed, 1 open");
    const words = { [opened]: "2016. Open, 750 of 750 ml left Home", [sealed]: "2016. Sealed, 750 ml Home, Basement: Hall rack, Row 2, column 4", [young]: "2019. Sealed, 750 ml Home" };
    const order = [opened, ...[sealed, young].sort()];
    expect(seen()).toEqual(order.map((id) => words[id]));
    expect(rows().map((row) => row.querySelector("a")?.getAttribute("href"))).toEqual(order.map((id) => `/pilot/bottles?id=${id}`));
    expect(server.reads).toEqual([`/api/pilot/bottles?view=wine&wineId=${WINE}`]);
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

  it("says when it can't be loaded, because silence would mean none, and tries again", async () => {
    server.bottles.add(actorOf(ana), OF_2016);
    server.next = ["lost"];
    await open();
    expect(alerts()).toEqual(["We couldn’t load your bottles of this wine. Check the connection, then try again."]);
    const read = later();
    server.next = [read.wait];
    await press("Try again");
    expect([status(), alerts(), document.activeElement]).toEqual(["Loading your bottles…", [], document.querySelector("h2")]);
    await read.go();
    expect([seen().length, status(), document.activeElement]).toEqual([1, "", document.querySelector("h2")]);
  });

  it("says when it can't be loaded on a return, also to somebody who had none", async () => {
    await open();
    server.bottles.add(actorOf(ana), OF_2016);
    server.next = ["lost"];
    await comeBack();
    expect([text().includes("Your bottles"), alerts().length]).toEqual([true, 1]);
    const read = later();
    server.next = [read.wait];
    await press("Try again");
    expect([status(), document.activeElement]).toEqual(["Loading your bottles…", document.querySelector("h2")]);
    await read.go();
    expect(seen()).toHaveLength(1);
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

describe("another person on the same device", () => {
  beforeEach(() => { server.bottles.add(actorOf(ana), OF_2016); });

  it.each([["a return to the tab", requestPilotVisibilityCheck], ["a new session", announcePilotSessionChange]])("hides the bottles at once on %s, and shows them again for the same person only", async (_, happens) => {
    await open();
    await act(async () => { happens(); expect(seen()).toEqual([]); });
    await settle();
    expect(seen()).toHaveLength(1);
    server.signedIn = bo;
    await act(async () => { happens(); });
    await settle();
    expect(text()).toBe("");
    // The server is asked again once, and not for ever.
    expect(server.reads).toHaveLength(4);
  });

  it("keeps them hidden while the server can't say who it is", async () => {
    await open();
    server.next = ["lost"];
    await comeBack();
    expect([seen(), status(), alerts()]).toEqual([[], "", ["We couldn’t load your bottles of this wine. Check the connection, then try again."]]);
    const read = later();
    server.next = [read.wait];
    await press("Try again");
    expect([seen(), status(), alerts(), document.activeElement]).toEqual([[], "Checking your account…", [], document.querySelector("h2")]);
    await read.go();
    expect([seen().length, status()]).toEqual([1, ""]);
  });

  it("gives the focus back to the row that had it, and leaves the page where the reader scrolled it", async () => {
    await open();
    const [scrolled, link] = [vi.spyOn(window, "scrollTo"), rows()[0].querySelector("a")!];
    const focused = vi.spyOn(link, "focus");
    for (const tries of [1, 2]) {
      await act(async () => link.focus());
      window.scrollY = 400;
      const read = later();
      server.next = [read.wait];
      // The second time it is asked again before the first answer.
      for (let asked = 0; asked < tries; asked += 1) await act(async () => { requestPilotVisibilityCheck(); link.blur(); });
      window.scrollY = 2600;
      await read.go();
      expect([seen().length, document.activeElement, scrolled.mock.calls, focused.mock.lastCall]).toEqual([1, link, [], [{ preventScroll: true }]]);
    }
    // Not when they went on elsewhere.
    await act(async () => link.focus());
    await act(async () => { requestPilotVisibilityCheck(); document.querySelector("h2")!.focus(); });
    await settle();
    expect([seen().length, document.activeElement]).toEqual([1, document.querySelector("h2")]);
    window.scrollY = 0;
  });
});

describe("the room of the hidden rows", () => {
  it("is kept until the answer, so the page doesn't move, but not beside a failure", async () => {
    server.bottles.add(actorOf(ana), OF_2016);
    await open();
    const room = document.querySelector("ul")!.parentElement!.parentElement!;
    vi.spyOn(room, "offsetHeight", "get").mockReturnValue(640);
    for (const answer of [null, "lost"] as const) {
      const read = later();
      server.next = [read.wait.then(() => { if (answer) throw new TypeError("Failed to fetch"); return null; })];
      await act(async () => { requestPilotVisibilityCheck(); expect(room.style.minHeight).toBe("640px"); });
      expect([room.style.minHeight, status()]).toEqual(["640px", "Checking your account…"]);
      await read.go();
      expect([room.style.minHeight, alerts().length]).toEqual(["", answer ? 1 : 0]);
    }
  });
});

describe("a large collection", () => {
  it("reads further when asked, goes on at the first new row, and shows a bottle that changed once", async () => {
    const ids = server.bottles.add(actorOf(ana), { ...OF_2016, count: BOTTLES_PAGE_LIMIT + 5 }).sort();
    await open();
    expect(seen()).toHaveLength(BOTTLES_PAGE_LIMIT);
    // All of them, not only those on screen.
    expect(text()).toContain(`${BOTTLES_PAGE_LIMIT + 5} sealed`);
    const before = rows();
    // Opened, poured out and finished on another device, so it moves from the first page to the last.
    await server.run(ana, { kind: "open", bottleId: ids[0], expectedVersion: 0, preservation: "none" });
    await server.run(ana, { kind: "pour", bottleId: ids[0], expectedVersion: 1, remainingMl: 750, amountMl: 750 });
    await server.run(ana, { kind: "close", bottleId: ids[0], expectedVersion: 2 });
    await press("Show more bottles");
    expect(seen()).toHaveLength(BOTTLES_PAGE_LIMIT + 5);
    expect(seen().filter((words) => words?.includes("Finished"))).toHaveLength(1);
    expect(text()).toContain("104 sealed, 1 finished");
    expect(document.activeElement).toBe(rows().find((row) => !before.includes(row)));
    expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
    expect(button("Show more bottles")).toBeUndefined();
  });

  it("keeps the rows that are there when the next ones don't come", async () => {
    server.bottles.add(actorOf(ana), { ...OF_2016, count: BOTTLES_PAGE_LIMIT + 1 });
    await open();
    server.next = ["lost"];
    await press("Show more bottles");
    expect([seen().length, button("Show more bottles"), document.activeElement]).toEqual([BOTTLES_PAGE_LIMIT, undefined, button("Try again")]);
    await press("Try again");
    expect([seen().length, document.activeElement]).toEqual([BOTTLES_PAGE_LIMIT + 1, rows()[BOTTLES_PAGE_LIMIT]]);
  });
});
