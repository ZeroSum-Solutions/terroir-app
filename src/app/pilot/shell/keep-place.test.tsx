import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeepPlace, SEEK_MS, STILL_MS } from "./keep-place";

const address = { now: "/pilot/wines", query: "" };
vi.mock("next/navigation", () => ({ usePathname: () => address.now, useSearchParams: () => new URLSearchParams(address.query) }));

/** There is no layout here: how high the rows of the page are, the room below them, the window, and where it stands. */
const SCREEN = 500, ROOM = 60;
let rows = 0, at = 0, root: Root, content: HTMLElement, grow = () => {};
const own = () => rows + ROOM;
const high = () => Math.max(own(), parseFloat(content.style.minHeight) || 0);
/** A browser takes the window along when the page gets too short for it, and doesn't bring it back. */
const top = () => at = Math.min(at, Math.max(0, high() - SCREEN));
const scrollTo = vi.fn((to: { top: number }) => { at = to.top; window.dispatchEvent(new Event("scroll")); });
const scroll = (to: number) => { at = to; window.dispatchEvent(new Event("scroll")); };
const draw = async (path: string, itsRows: number) => {
  [address.now, address.query = ""] = path.split("?");
  rows = itsRows;
  await act(async () => root.render(<KeepPlace />));
};
/** Opens a page as the router does: a new entry, which starts without ours. */
const follow = async (path: string, itsRows: number) => {
  window.dispatchEvent(new Event("click"));
  window.history.pushState({ router: path }, "", path);
  await draw(path, itsRows);
  scroll(0);
};
type Entry = { state: unknown; path: string };
const here = (): Entry => ({ state: window.history.state as unknown, path: window.location.pathname + window.location.search });
/** Goes back as a browser does: the entry first. Then the router draws the page, before or after it tells. */
const back = async ({ state, path }: Entry, itsRows: number, isDrawnFirst = true) => {
  window.history.replaceState(state, "", path);
  if (isDrawnFirst) await draw(path, itsRows);
  window.dispatchEvent(new PopStateEvent("popstate", { state }));
  if (!isDrawnFirst) await draw(path, itsRows);
};
const given = () => [content.style.minHeight, document.documentElement.style.overflowAnchor];
const HELD = ["3060px", "none"], FREE = ["", ""];
const wait = (ms: number) => vi.advanceTimersByTime(ms);
/** A page that the browser loads anew. */
const load = async (path: string, itsRows: number) => {
  window.dispatchEvent(new Event("pagehide"));
  await act(async () => root.unmount());
  root = createRoot(document.createElement("div"));
  at = 0;
  await draw(path, itsRows);
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance", "requestAnimationFrame", "cancelAnimationFrame"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { constructor(private heard: () => void) {} observe(of: Element) { if (of === content) grow = this.heard; } disconnect() { grow = () => {}; } });
  vi.stubGlobal("scrollTo", scrollTo);
  vi.stubGlobal("innerHeight", SCREEN);
  Object.defineProperty(window, "scrollY", { configurable: true, get: top });
  Object.defineProperty(document.documentElement, "scrollHeight", { configurable: true, get: () => Math.max(SCREEN, high()) });
  at = 0;
  content = document.body.appendChild(Object.assign(document.createElement("div"), { id: "pilot-content" }));
  content.style.paddingBottom = `${ROOM}px`;
  // What the shell says about the connection stays at the top of the window.
  const notice = content.appendChild(document.createElement("div")), main = content.appendChild(document.createElement("main"));
  notice.style.position = "sticky";
  notice.getBoundingClientRect = () => new DOMRect(0, 0, 390, 32);
  content.getBoundingClientRect = () => new DOMRect(0, -top(), 390, high());
  main.getBoundingClientRect = () => new DOMRect(0, -top(), 390, rows);
  Object.defineProperty(content, "offsetHeight", { get: high });
  window.history.replaceState({ router: "wines" }, "", "/pilot/wines");
  root = createRoot(document.createElement("div"));
  await draw("/pilot/wines", 3_000);
});
afterEach(async () => {
  await act(async () => root.unmount());
  content.remove();
  sessionStorage.clear();
  scrollTo.mockClear();
  Reflect.deleteProperty(document.documentElement, "scrollHeight");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the place on a long page", () => {
  it.each([true, false])("is there again after Back, and the page keeps its height until its own rows are there (drawn first: %s)", async (isDrawnFirst) => {
    scroll(1_400);
    const wines = here();
    expect(wines.state).toMatchObject({ router: "wines" });
    await follow("/pilot/wines/one", 4_000);
    scroll(900);
    await back(wines, 120, isDrawnFirst);
    expect(given()).toEqual(HELD);
    wait(STILL_MS - 50);
    rows = 800;
    wait(STILL_MS - 50);
    expect(given()).toEqual(HELD);
    // The room below the rows counts too.
    rows = 2_990;
    wait(50);
    expect(given()).toEqual(HELD);
    rows = 3_000;
    wait(50);
    expect([given(), top(), vi.getTimerCount()]).toEqual([FREE, 1_400, 0]);
  });

  it("knows a page by its whole address, however it is spelt", async () => {
    window.history.replaceState({ router: "found" }, "", "/pilot/wines?q=Ch%C3%A2teau%20x");
    await draw("/pilot/wines?q=Ch%C3%A2teau%20x", 3_000);
    scroll(1_400);
    const found = here();
    await follow("/pilot/wines/one", 440);
    await back(found, 3_000);
    wait(50);
    expect([given(), top()]).toEqual([FREE, 1_400]);
  });

  it.each([3_000, 4_000])("waits for the page to come, while the one before it is high enough by itself: %i", async (before) => {
    scroll(1_400);
    const { state, path } = here();
    await follow("/pilot/wines/one", before);
    window.history.replaceState(state, "", path);
    window.dispatchEvent(new PopStateEvent("popstate", { state }));
    wait(STILL_MS * 2);
    expect(given()).toEqual(HELD);
  });

  it("is sought by hand where the browser doesn't find it, once, and not where it does", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 2_900);
    wait(250);
    expect(scrollTo.mock.calls).toEqual([[{ top: 1_400, behavior: "instant" }]]);
    rows = 3_000;
    wait(50);
    await follow("/pilot/wines/one", 440);
    await back(wines, 3_000);
    at = 1_400;
    wait(1_000);
    expect(scrollTo).toHaveBeenCalledOnce();
  });

  it("counts anew as soon as the rows are there: the next row that is pressed is where the next Back leads", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 3_000);
    wait(50);
    scroll(700);
    await follow("/pilot/wines/two", 440);
    await back(wines, 3_000);
    wait(50);
    expect(top()).toBe(700);
  });

  it("shows what there is when the page comes back shorter", async () => {
    scroll(2_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 900);
    wait(STILL_MS);
    expect(given()).toEqual(HELD);
    wait(50);
    // The end of the page, where its further rows are asked for.
    expect([given()[0], top()]).toEqual(["", 460]);
  });

  it.each([155, 2])("waits a moment when the page comes back higher, because what is on top may go again and take the reader along: %i", async (more) => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 120);
    rows = 3_000 + more;
    wait(50);
    expect([given(), top()]).toEqual([HELD, 1_400]);
    rows = 3_000;
    wait(50);
    expect([given(), top(), vi.getTimerCount()]).toEqual([FREE, 1_400, 0]);
  });

  it("waits that moment for rows that are late, too", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 120);
    wait(STILL_MS + 50);
    expect(given()).toEqual(["", "none"]);
    rows = 3_155;
    wait(STILL_MS);
    expect([given(), top()]).toEqual([["", "none"], 1_400]);
    wait(50);
    expect([given(), top(), vi.getTimerCount()]).toEqual([FREE, 1_400, 0]);
  });

  it("is the reader's own again soon on a page that stays higher than it was, and at once when they do something", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    const wine = here();
    await back(wines, 3_155);
    wait(STILL_MS);
    expect(given()).toEqual(HELD);
    wait(50);
    expect([given(), top(), vi.getTimerCount()]).toEqual([FREE, 1_400, 0]);
    await back(wine, 440);
    await back(wines, 3_155);
    wait(50);
    expect(given()).toEqual(HELD);
    window.dispatchEvent(new Event("wheel"));
    wait(50);
    expect([given(), vi.getTimerCount()]).toEqual([FREE, 0]);
  });

  it("is there at once when the page is as high as it was, but for the rest of a pixel", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 2_999);
    wait(50);
    expect([given(), top(), vi.getTimerCount()]).toEqual([FREE, 1_400, 0]);
  });

  it("is found by rows that are late, when nobody did anything meanwhile, and only for some seconds", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 120);
    wait(1_000);
    expect(top()).toBe(0);
    // Some are there, and the place isn't yet.
    rows = 1_200;
    wait(1_000);
    expect(top()).toBe(0);
    rows = 3_000;
    wait(50);
    expect([given(), top()]).toEqual([FREE, 1_400]);

    await follow("/pilot/wines/one", 440);
    await back(wines, 120);
    wait(SEEK_MS + 50);
    rows = 3_000;
    wait(1_000);
    expect([given(), top()]).toEqual([FREE, 0]);
  });

  it.each(["pointerdown", "touchstart", "wheel", "keydown", "click"])("is given up for what the reader does meanwhile: %s", async (deed) => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 900);
    wait(STILL_MS + 50);
    window.dispatchEvent(new Event(deed));
    scroll(200);
    rows = 3_000;
    wait(1_000);
    expect([given(), top()]).toEqual([FREE, 200]);
    await follow("/pilot/wines/one", 440);
    await back(wines, 3_000);
    wait(50);
    expect(top()).toBe(200);
  });

  it.each([false, true])("is found by rows that come in parts, whether the browser goes along with the end of the page or not: %s", async (goesAlong) => {
    scroll(2_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 900);
    wait(STILL_MS + 50);
    expect(top()).toBe(460);
    // In between it gets shorter once, as when a note that it is loading goes.
    for (const [part, left] of [[700, 260], [1_500, 260], [2_100, 260]]) {
      rows = part;
      if (goesAlong) scroll(10_000);
      wait(700);
      expect([given()[1], top()]).toEqual(["none", goesAlong ? own() - SCREEN : left]);
    }
    rows = 3_000;
    wait(50);
    expect([given(), top()]).toEqual([FREE, 2_400]);
  });

  it("is given up for a press that moves nothing, such as on a menu", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 900);
    wait(STILL_MS + 50);
    window.dispatchEvent(new Event("click"));
    rows = 3_000;
    wait(1_000);
    expect([given(), top()]).toEqual([FREE, 460]);
  });

  it("is not sought at all once the reader scrolls right after Back", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 3_000);
    window.dispatchEvent(new Event("wheel"));
    scroll(900);
    wait(50);
    expect(top()).toBe(900);
  });

  it("is given up for a page that goes somewhere by itself once its rows come in", async () => {
    scroll(700);
    const chat = here();
    await follow("/pilot/wines/one", 440);
    await back(chat, 120);
    wait(50);
    expect([given(), top()]).toEqual([HELD, 700]);
    rows = 2_500;
    scroll(2_060);
    wait(1_000);
    expect([given(), top()]).toEqual([FREE, 2_060]);
  });

  it("is given up when the page goes somewhere by itself in the moment when it gives up its height", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 900);
    wait(STILL_MS + 50);
    at = 100;
    wait(50);
    rows = 3_000;
    wait(1_000);
    expect([given(), top()]).toEqual([FREE, 100]);
  });

  it("keeps its height a little longer for a reader who scrolls away from it while rows come in", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 120);
    wait(50);
    window.dispatchEvent(new Event("wheel"));
    scroll(1_300);
    wait(50);
    expect([given(), top()]).toEqual([HELD, 1_300]);
    rows = 3_000;
    wait(50);
    expect([given(), top()]).toEqual([FREE, 1_300]);
  });

  it("waits for a browser that is slow to draw", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    let drawAtLast = () => {};
    vi.stubGlobal("requestAnimationFrame", (next: () => void) => { drawAtLast = next; return 1; });
    await back(wines, 120);
    wait(100);
    drawAtLast();
    wait(100);
    expect([given(), top()]).toEqual([HELD, 1_400]);
  });

  it("is given up when the window is moved in a way that nobody hears of", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 900);
    wait(STILL_MS + 100);
    at = 200;
    wait(50);
    rows = 3_000;
    wait(1_000);
    expect([given(), top()]).toEqual([FREE, 200]);
  });

  it("is the reader's own again when they press a row before all rows are there, and the page that opens gets no height from it", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 2_000);
    wait(50);
    window.dispatchEvent(new Event("pointerdown"));
    scroll(1_100);
    await follow("/pilot/wines/two", 440);
    expect(given()).toEqual(FREE);
    await back(wines, 3_000);
    wait(50);
    expect(top()).toBe(1_100);
  });

  it("stays the same while nobody did anything on a page that came back short", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 900);
    wait(STILL_MS + 50);
    grow();
    window.dispatchEvent(new Event("scroll"));
    await load("/pilot/wines", 3_000);
    wait(50);
    expect(top()).toBe(1_400);
  });

  it("gives a page nothing when the reader left it at its top, or never saw it here", async () => {
    grow();
    const wines = here();
    await follow("/pilot/wines/one", 2_000);
    scroll(600);
    for (const one of [wines, { state: { router: "elsewhere" }, path: "/pilot/learn" }, { state: null, path: "/pilot/learn" }]) {
      await back(one, 100);
      expect(given()).toEqual(FREE);
    }
  });

  it("gives nothing to the page before it either, when the reader goes back twice at once", async () => {
    grow();
    const first = here();
    // A link to the page that it stands on: another entry with the same address.
    await follow("/pilot/wines", 3_000);
    scroll(1_400);
    const second = here();
    await follow("/pilot/wines/two", 440);
    await back(second, 100);
    expect(given()).toEqual(HELD);
    at = 0;
    await back(first, 3_000);
    expect(given()).toEqual(FREE);
    wait(1_000);
    expect(top()).toBe(0);
  });

  it("follows a page that grows while the reader stands still", async () => {
    scroll(1_400);
    rows = 5_000;
    grow();
    const wines = here();
    window.history.pushState({ router: "one" }, "", "/pilot/wines/one");
    await draw("/pilot/wines/one", 440);
    await back(wines, 120);
    expect(given()[0]).toBe("5060px");
  });

  it("outlives an entry that a page wrote anew before a link was pressed", async () => {
    scroll(1_400);
    window.history.replaceState({ router: "wines again" }, "");
    window.dispatchEvent(new Event("click"));
    const wines = here();
    expect(wines.state).toMatchObject({ router: "wines again" });
    await follow("/pilot/wines/one", 440);
    await back(wines, 3_000);
    wait(50);
    expect(top()).toBe(1_400);
  });

  it("outlives a reload, also of an entry that was written anew", async () => {
    scroll(1_400);
    const before = here();
    await follow("/pilot/wines/two", 3_000);
    scroll(1_200);
    window.history.replaceState({ router: "two again" }, "");
    await load("/pilot/wines/two", 100);
    expect([given(), window.history.state]).toEqual([HELD, expect.objectContaining({ router: "two again" })]);
    wait(50);
    expect(top()).toBe(1_200);
    rows = 3_000;
    wait(50);
    expect(given()).toEqual(FREE);
    // The entries before it too.
    await back(before, 3_000);
    wait(50);
    expect(top()).toBe(1_400);
  });

  it("outlives a reload for the fifty pages that were seen last", async () => {
    scroll(1_400);
    let entries = [here()];
    for (let page = 1; page <= 50; page += 1) {
      await follow(`/pilot/wines/${page}`, 3_000);
      scroll(page);
      entries = [...entries, here()];
    }
    // The first one is seen again, so the second is the oldest now.
    await back(entries[0], 3_000);
    wait(50);
    scroll(1_300);
    await load("/pilot/wines", 3_000);
    for (const [page, expected] of [[0, HELD], [1, FREE], [2, HELD], [50, HELD]] as const) {
      await back(entries[page], 100);
      expect(given(), String(page)).toEqual(expected);
    }
  });

  it("leaves nothing behind when the pages around it go", async () => {
    scroll(1_400);
    const wines = here();
    await follow("/pilot/wines/one", 440);
    await back(wines, 100);
    await act(async () => root.unmount());
    expect(given()).toEqual(FREE);
    root = createRoot(document.createElement("div"));
  });

  it.each(["not JSON", "{}", "null", "[3,null]", '[["a"],["b",{"top":"1","height":2}]]', '[["a",{"top":1}],["b",null]]'])("starts without places when the tab holds %s", async (stored) => {
    await act(async () => root.unmount());
    sessionStorage.setItem("terroir:places", stored);
    root = createRoot(document.createElement("div"));
    await draw("/pilot/wines", 100);
    for (const terroirPlace of ["a", "b"]) {
      await back({ state: { terroirPlace }, path: "/pilot/wines" }, 100);
      expect(given()).toEqual(FREE);
    }
  });
});
