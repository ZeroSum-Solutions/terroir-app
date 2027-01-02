import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NEW_COUNT_MAX, STORY_PAGE } from "@/domains/pilot/story/port";
import { cleanup, mount } from "@/test/render";

import { ana, bo, button, heldBack, marks, openPanel as open, press, said, settle, watched, y2015, y2016 } from "./story.test-helper";
import { SEEN_AFTER_MS } from "./use-seen";
import { WatchedWines } from "./watched-wines";

/** How much of a line is on the screen when it is first observed. The browser's first word on it says `isIntersecting` for any part. */
let atFirst = 0;
/** Stands in for the browser's own, which also tells of each line once at the start. `show` puts lines, or a part of them, on the screen for a while, and `then` tells how that ends. */
let watching: { lines: Set<Element>; tell: IntersectionObserverCallback; threshold: number; rootMargin?: string }[] = [];
class Screen {
  private readonly own;
  constructor(tell: IntersectionObserverCallback, { threshold, rootMargin }: { threshold: number; rootMargin?: string }) { this.own = { lines: new Set<Element>(), tell, threshold, rootMargin }; watching = [...watching, this.own]; }
  observe(line: Element) {
    this.own.lines.add(line);
    queueMicrotask(() => { if (this.own.lines.has(line)) this.own.tell([{ target: line, isIntersecting: atFirst > 0, intersectionRatio: atFirst } as unknown as IntersectionObserverEntry], {} as IntersectionObserver); });
  }
  unobserve() {}
  disconnect() { this.own.lines.clear(); }
}
const show = (lines: Element[], forMs = SEEN_AFTER_MS, part = 1, then?: () => void) => act(async () => {
  const tellAll = (isIntersecting: boolean) => watching.forEach(({ lines: known, tell, threshold }) => {
    const changes = lines.filter((line) => known.has(line)).map((target) => ({ target, isIntersecting: isIntersecting && part >= threshold, intersectionRatio: isIntersecting ? part : 0 }) as IntersectionObserverEntry);
    if (changes.length) tell(changes, {} as IntersectionObserver);
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  tellAll(true);
  vi.advanceTimersByTime(forMs);
  if (then) then();
  else tellAll(false);
  vi.advanceTimersByTime(SEEN_AFTER_MS);
  vi.useRealTimers();
});

beforeEach(() => { watching = []; atFirst = 0; vi.stubGlobal("IntersectionObserver", Screen); });
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** The reader goes to another page. */
const leave = async () => { await cleanup(); await settle(); };
/** To another tab and back. */
const goAway = () => act(async () => {
  const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  state.mockRestore();
  document.dispatchEvent(new Event("visibilitychange"));
});

describe("reading what is new", () => {
  it("clears what is new for the next visit, once all of it was on the screen", async () => {
    const server = await watched((s) => { s.statement("1955"); s.post(); });
    await open();
    await show([marks()[0]]);
    await leave();
    expect(server.sent).toEqual([]);
    await open();
    await show(marks());
    // Still new while they are being read, also after the story is read again.
    await press("Only new");
    expect([marks().length, server.sent]).toEqual([2, []]);
    const late = heldBack();
    server.nextSent = [late.held];
    await leave();
    expect(server.sent.map((command) => command.kind)).toEqual(["mark_read"]);
    // The next page doesn't overtake it.
    const before = server.reads.length;
    await open();
    expect(server.reads).toHaveLength(before);
    await late.go();
    expect([marks().length, said()]).toEqual([0, expect.stringContaining("Nothing is new")]);
    await leave();
    expect(server.sent).toHaveLength(1);
  });

  it.each(["visibilitychange", "pagehide"])("clears it on %s, where a browser may close the page, and keeps new what came since", async (event) => {
    const server = await watched((s) => { s.post(); });
    await open();
    await show(marks());
    server.lesson();
    if (event === "visibilitychange") vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => { (event === "pagehide" ? window : document).dispatchEvent(new Event(event)); });
    expect(server.sent.map((command) => command.kind)).toEqual(["mark_read"]);
    expect(vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST")![1]!.keepalive).toBe(true);
    // Nobody pressed anything, so nobody is taken to the title.
    expect(document.activeElement).toBe(document.body);
    // Back from another tab, there is nothing new to ask for, and the entries still tell which ones were.
    expect([marks().length, said(), button("Only new")]).toEqual([1, expect.stringContaining("Nothing is new"), undefined]);
    await leave();
    expect(server.sent).toHaveLength(1);
    await open();
    expect(marks()).toHaveLength(1);
  });

  /** What the page says is covered, for scrolling. */
  function covered(scrollPaddingTop: string, scrollPaddingBottom: string) {
    const root = document.documentElement, styles = window.getComputedStyle.bind(window);
    const edges = { scrollPaddingTop, scrollPaddingBottom };
    vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => (element === root ? edges as CSSStyleDeclaration : styles(element, pseudo)));
    return edges;
  }
  const looking = () => watching.filter(({ lines }) => marks().some((mark) => lines.has(mark))).map(({ rootMargin }) => rootMargin);

  it.each(["resize", "scroll"])("doesn't count what stands behind a bar at the edge of the screen, also after a %s", async (moves) => {
    const edges = covered("auto", "96px");
    const server = await watched((s) => { s.post(); });
    await open();
    const turn = () => act(async () => { window.dispatchEvent(new Event(moves)); });
    expect(looking()).toEqual(["0px 0px -96px 0px"]);
    const [before] = watching.slice(-1);
    await turn();
    expect(watching.at(-1)).toBe(before);
    Object.assign(edges, { scrollPaddingTop: "112.5px", scrollPaddingBottom: "24px" });
    await turn();
    expect(looking()).toEqual(["-112.5px 0px -24px 0px"]);
    await show(marks());
    await leave();
    expect(server.sent.map((command) => command.kind)).toEqual(["mark_read"]);
    expect(watching.filter(({ lines }) => lines.size > 0)).toEqual([]);
  });

  it("looks again before a line counts when the bar came after the story", async () => {
    const edges = covered("auto", "auto");
    const server = await watched((s) => { s.post(); });
    await open();
    edges.scrollPaddingBottom = "96px";
    await show(marks());
    expect(looking()).toEqual(["0px 0px -96px 0px"]);
    await leave();
    expect(server.sent).toEqual([]);
    await open();
    await show(marks());
    await leave();
    expect(server.sent).toHaveLength(1);
  });

  it("doesn't count the time in a hidden tab, and starts again when the reader is back", async () => {
    const server = await watched((s) => { s.post(); });
    let state: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state);
    const turn = (to: DocumentVisibilityState) => { state = to; document.dispatchEvent(new Event("visibilitychange")); };
    for (const times of [0, 1]) {
      await open();
      await show(marks(), SEEN_AFTER_MS - 1, 1, () => turn("hidden"));
      await act(async () => { turn("visible"); });
      if (times) await show(marks());
      await leave();
      expect(server.sent).toHaveLength(times);
    }
  });

  it.each([["with the others", 3], ["under a vintage without a story", 0]])("keeps new what only came to light after everything was seen, %s", async (_, shown) => {
    const server = await watched((s) => { for (let n = 0; n < 3; n += 1) s.post(); });
    const restored = server.story.items[1];
    restored.hidden = true;
    const { choose } = await open();
    await show(marks());
    restored.hidden = false;
    await (shown ? press("Only new") : choose(y2016));
    await settle();
    expect([marks().length, said()]).toEqual([shown, expect.stringContaining("3 new")]);
    await leave();
    expect(server.sent).toEqual([]);
    await open();
    await show(marks());
    await leave();
    expect(server.sent).toHaveLength(1);
  });

  it("keeps new what came to light under a vintage that isn't shown", async () => {
    const server = await watched((s) => { s.statement("1955"); s.review(); });
    const [restored] = server.story.items;
    restored.hidden = true;
    const { choose } = await open();
    await show(marks());
    restored.hidden = false;
    await choose(y2015);
    await settle();
    expect([marks().length, said()]).toEqual([1, expect.stringContaining("2 new")]);
    await leave();
    expect(server.sent).toEqual([]);
  });

  it("doesn't bring back what was cleared in a hidden tab when older entries are read", async () => {
    await watched((s) => { for (let n = 0; n < STORY_PAGE; n += 1) s.post(ana); s.post(); });
    await open();
    await show(marks());
    await goAway();
    await press("Show older entries");
    expect([said(), button("Mark all as read")]).toEqual([expect.stringContaining("Nothing is new"), undefined]);
  });

  it("gives the focus to the title when a button that has it goes with the mark, or goes on the next press", async () => {
    for (const isOn of [false, true]) {
      await watched((s) => { s.post(); });
      await open();
      if (isOn) await press("Only new");
      else button("Only new")!.focus();
      await show(marks());
      await goAway();
      if (isOn) await press("Only new");
      expect([button("Only new"), document.activeElement]).toEqual([undefined, document.querySelector("h2")]);
      await cleanup();
    }
  });

  it("lets the next page wait for a press and for the mark", async () => {
    const server = await watched((s) => { s.post(); });
    await open();
    await show(marks());
    const late = heldBack();
    server.nextSent = [late.held];
    await press("Stop watching");
    await cleanup();
    expect(server.sent.map((command) => command.kind)).toEqual(["unwatch", "mark_read"]);
    await mount(<WatchedWines />);
    await settle();
    await late.go();
    expect(document.querySelector("h2")!.textContent).toBe("You don’t watch any wines");
  });

  it("doesn't let a mark without an answer hold up the next page for long", async () => {
    const server = await watched((s) => { s.post(); });
    await open();
    await show(marks());
    const late = heldBack();
    server.nextSent = [late.held];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await cleanup();
    vi.advanceTimersByTime(2_000);
    vi.useRealTimers();
    await open();
    expect(marks()).toHaveLength(1);
    await late.go();
  });

  it("doesn't take a line that slid past, or that never showed whole, for one that was read", async () => {
    const server = await watched((s) => { s.post(); });
    await open();
    await show(marks(), SEEN_AFTER_MS - 1);
    await show(marks(), SEEN_AFTER_MS, 0.9);
    await leave();
    expect(server.sent).toEqual([]);
  });

  it.each([["a sliver", 0.1, 0], ["the whole line, as a browser may round it", 0.995, 1]])("judges a line that is there from the start by how much of it shows: %s", async (_, part, times) => {
    const server = await watched((s) => { s.post(); });
    atFirst = part;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const opened = open();
    for (let turn = 0; turn < 20; turn += 1) await vi.advanceTimersByTimeAsync(SEEN_AFTER_MS / 4);
    await opened;
    vi.useRealTimers();
    expect(marks()).toHaveLength(1);
    await leave();
    expect(server.sent).toHaveLength(times);
  });

  it("knows what was on the screen before another vintage or an older page was opened", async () => {
    const server = await watched((s) => { s.statement("1955"); for (let n = 0; n < STORY_PAGE; n += 1) s.post(ana); s.review(); });
    const { choose } = await open();
    await show(marks());
    await press("Show older entries");
    await show([marks()[1]]);
    await choose(y2016);
    await settle();
    expect([marks().length, said()]).toEqual([1, expect.stringContaining("2 new")]);
    await leave();
    expect(server.sent).toHaveLength(1);
  });

  it("keeps new what came while the pages were read, and what stands below it", async () => {
    const server = await watched((s) => { s.statement("1950"); for (let n = 0; n < 2 * STORY_PAGE; n += 1) s.post(ana, { date: `19${60 + n}` }); s.post(); });
    await open();
    server.statement("1975");
    await press("Show older entries");
    expect(marks()).toHaveLength(2);
    await show(marks());
    await leave();
    expect(server.sent).toEqual([]);
  });

  it("keeps it new while one stands further down or under another vintage", async () => {
    const server = await watched((s) => { s.statement("1955"); for (let n = 0; n < STORY_PAGE; n += 1) s.post(ana); s.review(); });
    await open();
    await show(marks());
    expect(marks()).toHaveLength(1);
    await leave();
    expect(server.sent).toEqual([]);
    const other = await watched((s) => { s.review(); s.post(); });
    await open(ana, y2015);
    await show(marks());
    expect(marks()).toHaveLength(1);
    await leave();
    expect(other.sent).toEqual([]);
  });

  it("never clears by itself when there are more than it counts", async () => {
    const server = await watched((s) => { for (let n = 0; n < NEW_COUNT_MAX + 1; n += 1) s.post(bo); });
    await open();
    for (let n = 0; n < Math.ceil((NEW_COUNT_MAX + 1) / STORY_PAGE) - 1; n += 1) await press("Show older entries");
    expect(marks()).toHaveLength(NEW_COUNT_MAX + 1);
    await show(marks());
    await leave();
    expect(server.sent).toEqual([]);
  });
});
