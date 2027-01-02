"use client";

import { useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/** Where a reader was on a page, and how high the page was then. */
type Place = { top: number; height: number };
/** The name of an entry, which nothing can be read from. It stands in the browser's own entry, beside what the router keeps there. */
const KEY = "terroirPlace";
/** The places by those names, for as long as the tab is open. Only a page that the browser loads anew reads them from there. */
const STORE = "terroir:places", MOST = 50;
/** So long the page looks for the place while its rows come in. */
export const SEEK_MS = 5_000;
/** A page that stops growing for so long, and is still too short, shows what it has. */
export const STILL_MS = 300;
const LOOK_MS = 50;
/** What a reader does on a page, with a finger, a mouse or the keyboard. Some aids press without any of those, so a click counts by itself. */
const DEEDS = ["pointerdown", "touchstart", "wheel", "keydown", "click"] as const;

/** A place that the page is on its way to. */
type Goal = Place & {
  address: string; until: number; /** The page of that address is on the screen, and no longer the one before it. */ isHere: boolean;
  /** It has the height it had, whatever is in it. */ isHeld: boolean; /** The reader does something on the page, which is theirs from then on. */ isTaken: boolean;
  own: number; stillSince: number; /** Where the window was last. At first, the place itself. */ at: number;
};

const nameIn = (state: unknown) => (state as Record<string, string | undefined> | null)?.[KEY];
const isPlace = (row: unknown): row is [string, Place] => Array.isArray(row) && typeof row[0] === "string" && Number.isFinite(row[1]?.top) && Number.isFinite(row[1]?.height);
function storedPlaces(): Map<string, Place> {
  try {
    const rows: unknown = JSON.parse(sessionStorage.getItem(STORE) ?? "[]");
    return new Map(Array.isArray(rows) ? rows.filter(isPlace) : []);
  } catch { return new Map(); }
}
/** As the router's own hooks spell it. */
const addressNow = () => `${window.location.pathname}?${new URLSearchParams(window.location.search)}`;

/**
 * Lets Back and Forward return to the place on a long page, and a reload too. The browser goes there at once, but the panels read
 * their rows after they open. By then the page is only as high as the screen, and the reader would stand at its top. So the page
 * keeps the height it had while its own rows come in. If they are late or fewer now, it shows what it has, and goes to the place
 * once it is there, unless the reader has done something meanwhile.
 */
export function KeepPlace() {
  const address = `${usePathname()}?${useSearchParams()}`;
  const shown = useRef(address), arrived = useRef(() => {});
  useEffect(() => { shown.current = address; arrived.current(); }, [address]);

  useEffect(() => {
    const content = document.getElementById("pilot-content");
    if (!content || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement, places = storedPlaces();
    let goal: Goal | null = null, looking: ReturnType<typeof setInterval> | undefined;

    /** How high the parts of the page make it by themselves, whatever height it was given. What sticks to the window is as far down as the reader is, and says nothing. */
    const ownHeight = () => {
      const { top } = content.getBoundingClientRect(), parts = [...content.children].filter((part) => getComputedStyle(part).position !== "sticky");
      return Math.max(0, ...parts.map((part) => part.getBoundingClientRect().bottom - top)) + (parseFloat(getComputedStyle(content).paddingBottom) || 0);
    };
    const note = () => {
      // Before the router has written its entry, and while the window is on its way to a place, there is nothing to remember.
      if (!window.history.state || (goal && !goal.isTaken)) return;
      let name = nameIn(window.history.state);
      // The router and some pages write the entry anew, and then ours is gone from it.
      if (!name) window.history.replaceState({ ...window.history.state, [KEY]: name = crypto.randomUUID() }, "");
      places.delete(name); // So that the newest stand last.
      places.set(name, { top: window.scrollY, height: content.offsetHeight });
    };
    const letGo = () => {
      clearInterval(looking);
      goal = null;
      content.style.minHeight = root.style.overflowAnchor = "";
    };
    const go = ({ top }: Goal) => { if (Math.abs(window.scrollY - top) > 1) window.scrollTo({ top, behavior: "instant" }); };
    const look = () => {
      if (!goal) return;
      const now = performance.now(), own = ownHeight();
      if (own !== goal.own || !goal.isHere) Object.assign(goal, { own, stillSince: now });
      const isStill = now - goal.stillSince >= STILL_MS, more = own - goal.height;
      // What makes a page higher than it was may stand there only for a moment, and when it goes the browser would take the reader along.
      const isOver = now > goal.until || (goal.isHere && more >= -1 && (more <= 1 || isStill || goal.isTaken));
      if (goal.isHeld) {
        if (isOver) return letGo();
        if (!isStill) return;
        goal.isHeld = false;
        content.style.minHeight = "";
      }
      const at = window.scrollY, reach = Math.min(goal.top, root.scrollHeight - window.innerHeight);
      // A browser moves the window only when the page gets too short for it, and then to its end. Anywhere else the reader went, or the page by itself, such as to the newest message.
      if (goal.isTaken || ![goal.at, reach].some((known) => Math.abs(at - known) <= 1)) return letGo();
      goal.at = at;
      if (reach === goal.top) go(goal);
      if (isOver) letGo();
    };
    const goTo = (state: unknown) => {
      letGo();
      const place = places.get(nameIn(state) ?? "");
      if (!place || place.top <= 0) return;
      const now = performance.now(), to = addressNow(), mine: Goal = { ...place, address: to, until: now + SEEK_MS, isHere: shown.current === to, isHeld: true, isTaken: false, own: 0, stillSince: now, at: place.top };
      goal = mine;
      content.style.minHeight = `${place.height}px`;
      // What comes in above the reader's place belongs there, so the browser must not move the reader along with it. This is for the whole document, because a browser holds on to what is beside the page too.
      root.style.overflowAnchor = "none";
      looking = setInterval(look, LOOK_MS);
      // A browser that looked for the place before the page was high enough, or that loads the page anew, doesn't look again.
      requestAnimationFrame(() => { if (goal === mine && !mine.isTaken) go(mine); });
    };
    const travel = ({ state }: PopStateEvent) => goTo(state);
    const take = () => { if (goal) goal.isTaken = true; };
    /** The document goes now, and `places` with it. A reload no longer takes what is written into the entry, so they can't go there. */
    const leave = () => {
      note();
      try { sessionStorage.setItem(STORE, JSON.stringify([...places].slice(-MOST))); } catch { /* Then the page opens at its top, as it did. */ }
    };

    // The router may have drawn the page before it tells of the way back, or draw it later. Any other page is a new one.
    arrived.current = () => { if (goal?.address === shown.current) goal.isHere = true; else letGo(); };
    goTo(window.history.state);
    const grown = new ResizeObserver(note), early = { capture: true, passive: true };
    grown.observe(content);
    window.addEventListener("popstate", travel);
    window.addEventListener("scroll", note, { passive: true });
    for (const deed of DEEDS) window.addEventListener(deed, take, early);
    // Before a link that was pressed leads away.
    window.addEventListener("click", note, early);
    window.addEventListener("pagehide", leave);
    return () => {
      letGo();
      grown.disconnect();
      window.removeEventListener("popstate", travel);
      window.removeEventListener("scroll", note);
      for (const deed of DEEDS) window.removeEventListener(deed, take, early);
      window.removeEventListener("click", note, early);
      window.removeEventListener("pagehide", leave);
    };
  }, []);
  return null;
}
