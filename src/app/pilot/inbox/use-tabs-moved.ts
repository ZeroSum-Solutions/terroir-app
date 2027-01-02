"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, type MouseEvent, type RefObject } from "react";

import { DOUBLE_TAP_MS } from "../safety/settled-press";

type Layout = { places: Map<Element, string>; height: number };

/** Where each tab in there stands, and how high it all is. `before` while the page is hidden for the account to be checked, when nothing stands anywhere. */
function layoutOf(tabs: HTMLElement | null, before: Layout | null): Layout | null {
  if (tabs === null) return null;
  if (tabs.closest("[hidden]")) return before;
  return { places: new Map(Array.from(tabs.querySelectorAll("a"), (tab) => [tab, `${tab.offsetLeft} ${tab.offsetTop}`])), height: tabs.offsetHeight };
}

/**
 * A count that comes or goes can shift the tabs after it, or take one to another line and the list down with it, and so can the
 * producers that the reader runs. What has moved takes no tap for a moment: the tabs by what this answers, and the list after
 * `listMoved`. Tabs that come and leave the others where they stand hold back a tap on themselves alone. A turn of the phone is
 * not meant: the reader did that.
 */
export function useTabsMoved(tabs: RefObject<HTMLElement | null>, listMoved: () => void) {
  const stood = useRef<Layout | null>(null);
  const movedAt = useRef(new WeakMap<Element, number>());
  // After each draw, because the tabs also go and come back with a refusal.
  useLayoutEffect(() => {
    const before = stood.current, now = layoutOf(tabs.current, before);
    stood.current = now;
    if (before === null || now === null) return;
    const hasShifted = [...now.places].some(([tab, place]) => (before.places.get(tab) ?? place) !== place);
    for (const tab of now.places.keys()) if (hasShifted || !before.places.has(tab)) movedAt.current.set(tab, performance.now());
    if (before.height !== now.height) listMoved();
  });
  useEffect(() => {
    const turned = () => { stood.current = layoutOf(tabs.current, null); };
    window.addEventListener("resize", turned);
    return () => window.removeEventListener("resize", turned);
  }, [tabs]);
  return useCallback((event: MouseEvent) => {
    const tab = event.target instanceof Element ? event.target.closest("a") : null;
    // `detail` is 0 for a press that came from the keyboard or a screen reader.
    if (event.detail === 0 || tab === null || performance.now() - (movedAt.current.get(tab) ?? -Infinity) > DOUBLE_TAP_MS) return;
    event.preventDefault();
    event.stopPropagation();
  }, []);
}
