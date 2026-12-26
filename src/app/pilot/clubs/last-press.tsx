"use client";

import { createContext, useCallback, useContext, useEffect, useRef, type ReactNode } from "react";

import { focusIsFree } from "../safety/free-focus";

type MayGoOn = (to: Element | null | undefined, place?: Element | null) => boolean;
const isSection = (one: EventTarget) => one instanceof Element && one.matches("section");
const isChoice = (one: EventTarget) => one instanceof Element && one.matches("a, button, input, textarea");

const LastPressContext = createContext<MayGoOn>((to, place = null) => focusIsFree(place, to));
/**
 * Whether an answer may move the focus to `to`: nothing has it, or something in `place` does. An answer can come late, when the
 * reader has pressed something in another section of the page meanwhile. Then it calls nobody back.
 */
export const useMayGoOn = () => useContext(LastPressContext);

/** Remembers which section of a page the last press was in, for `useMayGoOn`. */
export function LastPress({ children }: { children: ReactNode }) {
  const section = useRef<Element | null>(null);
  useEffect(() => {
    // On the window, where no press comes that the guard against a double tap stopped. What was pressed may be gone by now.
    const press = (event: MouseEvent) => {
      const path = event.composedPath();
      if (path.some(isChoice)) section.current = (path.find(isSection) as Element | undefined) ?? null;
    };
    window.addEventListener("click", press);
    return () => window.removeEventListener("click", press);
  }, []);
  const mayGoOn = useCallback<MayGoOn>((to, place = null) => {
    const last = section.current, isElsewhere = last !== null && last.isConnected && !!to && !last.contains(to);
    return !isElsewhere && focusIsFree(place, to);
  }, []);
  return <LastPressContext value={mayGoOn}>{children}</LastPressContext>;
}
