"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

import { usePressGuard } from "../safety/settled-press";

/** Where each tab stands, and how high they are together. `before` while the page is hidden for the account to be checked, when nothing stands anywhere. */
function layoutOf(tabs: HTMLElement | null, before: { places: string; height: number } | null): typeof before {
  if (tabs === null) return null;
  if (tabs.closest("[hidden]")) return before;
  const places = Array.from(tabs.children, (tab) => (tab instanceof HTMLElement ? `${tab.offsetLeft} ${tab.offsetTop}` : ""));
  return { places: places.join(), height: tabs.offsetHeight };
}

/**
 * A count that comes or goes can shift the tabs after it, or take one to another line and the list down with it. What has moved
 * takes no tap for a moment: the tabs by `settledPress`, and the list after `listMoved`. A turn of the phone is not meant: the
 * reader did that.
 */
export function useTabsMoved(listMoved: () => void) {
  const tabs = useRef<HTMLElement>(null);
  const stood = useRef<ReturnType<typeof layoutOf>>(null);
  const { moved, settledPress } = usePressGuard();
  // After each draw, because the tabs also go and come back with a refusal.
  useLayoutEffect(() => {
    const before = stood.current, now = layoutOf(tabs.current, before);
    stood.current = now;
    if (before === null || now === null) return;
    if (before.places !== now.places) moved();
    if (before.height !== now.height) listMoved();
  });
  useEffect(() => {
    const turned = () => { stood.current = layoutOf(tabs.current, null); };
    window.addEventListener("resize", turned);
    return () => window.removeEventListener("resize", turned);
  }, []);
  return { tabs, settledPress };
}
